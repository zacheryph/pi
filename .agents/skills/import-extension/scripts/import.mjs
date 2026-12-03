#!/usr/bin/env node
// Import a third-party Pi extension into extensions/<pi-name>/, or a host
// plugin (a bb or Paseo plugin) into <bb-name>/ or <paseo-name>/ at the
// repository root.
//
// 1. Commits upstream's tree exactly as it is at one commit, and refuses to
//    commit unless the imported directory's Git tree hash equals upstream's.
//    With --dry-run it stages that copy, checks the tree hash, and then
//    unstages and removes it again: nothing is committed or left behind.
// 2. Applies the mechanical part of the integration commit and leaves it
//    uncommitted for review: removes upstream CI and lockfiles, copies a
//    license from above the imported directory when it has none, marks the
//    package private, writes import provenance into CHANGELOG.md, and registers
//    the extension in the root package.json, or the host plugin in
//    scripts/host-plugins.mjs.
//
//   node .agents/skills/import-extension/scripts/import.mjs <pi-name | bb-name | paseo-name> \
//     --source <git url or local repository> [--ref <commit, tag or branch>] \
//     [--subdir <directory>] [--after <pi-name>] [--allow-license] \
//     [--trailer "<Key: value>"]... [--no-install] [--dry-run]
//
// Run from the repository root with nothing staged. Every check runs before
// anything is written.

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const skillDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = resolve(skillDir, "../../..");

/** Licenses that allow copying and modifying without further review. */
const PERMISSIVE = new Set(["MIT", "ISC", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "0BSD"]);
/** Top-level upstream files the integration removes. A host plugin keeps its own toolchain. */
const TOOLCHAIN = ["tsconfig.json", "vitest.config.ts"];
const REMOVED = [
  "UPSTREAM.md",
  "UPSTREAM-ISSUES.md",
  "tsconfig.json",
  "vitest.config.ts",
  ".github",
  "package-lock.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
];
/** Top-level upstream files worth a look before the integration commit. */
const REVIEW = [
  "AGENTS.md",
  "CLAUDE.md",
  ".agents",
  ".claude",
  ".pi",
  ".husky",
  ".changeset",
  ".npmignore",
  ".vscode",
];
const LICENSE_FILE = /^(licen[cs]e|copying)(\.[a-z]+)?$/i;
const HOST_NAMES = { bb: "bb", paseo: "Paseo" };

function fail(message) {
  console.error(`import: ${message}`);
  process.exit(1);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    source: { type: "string" },
    ref: { type: "string", default: "HEAD" },
    subdir: { type: "string" },
    after: { type: "string" },
    "allow-license": { type: "boolean", default: false },
    trailer: { type: "string", multiple: true, default: [] },
    "no-install": { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
  },
});

const [name] = positionals;
if (!name || positionals.length > 1)
  fail(
    "give exactly one name, e.g. pi-notes for an extension, bb-notes for a bb plugin or paseo-notes for a Paseo plugin",
  );
const kind = /^(pi|bb|paseo)-[a-z0-9]+(-[a-z0-9]+)*$/.exec(name)?.[1];
if (!kind)
  fail(`"${name}" must look like pi-<topic>, bb-<topic> or paseo-<topic> (lowercase, hyphenated)`);
/**
 * The app a host plugin is for, or undefined for a Pi extension. A host plugin
 * is its own package and toolchain at the repository root, not a workspace.
 * @type {"bb" | "paseo" | undefined}
 */
const host = kind === "pi" ? undefined : /** @type {"bb" | "paseo"} */ (kind);
if (host && values.after) fail(`--after orders pi.extensions; a ${host} plugin is not in it`);
const source = values.source?.trim();
if (!source) fail("--source is required (a git URL or a local repository path)");
const subdir = values.subdir?.replace(/^\/+|\/+$/g, "") || undefined;
for (const trailer of values.trailer)
  if (!/^[A-Za-z-]+: \S/.test(trailer)) fail(`--trailer "${trailer}" must look like "Key: value"`);
const dryRun = values["dry-run"];

/** @param {string[]} args @param {string} [cwd] */
const git = (args, cwd = root) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const gitBytes = (args, cwd) =>
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 30 });

// ---- Checks on this repository ----

const dir = host ? name : `extensions/${name}`;
if (existsSync(join(root, dir))) fail(`${dir} already exists`);
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
if (manifest.workspaces.includes(dir)) fail(`${dir} is already a workspace`);
const pluginList = join(root, "scripts/host-plugins.mjs");
if (host && !existsSync(pluginList)) fail("scripts/host-plugins.mjs is missing");
if (host && readFileSync(pluginList, "utf8").includes(`dir: "${dir}"`))
  fail(`${dir} is already in scripts/host-plugins.mjs`);
if (
  values.after &&
  !manifest.pi.extensions.some((entry) => entry.startsWith(`./extensions/${values.after}/`))
)
  fail(`--after ${values.after} is not in pi.extensions`);
try {
  git(["diff", "--cached", "--quiet"]);
} catch {
  fail("something is staged; commit or unstage it so the import commit holds only the import");
}
const formatter = join(root, "node_modules/oxfmt/bin/oxfmt");
if (!existsSync(formatter)) fail("run npm install --ignore-scripts before importing");

// ---- Read upstream ----

const scratch = mkdtempSync(join(tmpdir(), "pi-import-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
const upstream = join(scratch, "upstream.git");
try {
  execFileSync("git", ["clone", "--bare", "--quiet", source, upstream], { stdio: "pipe" });
} catch (error) {
  fail(`could not clone ${source}: ${String(error.stderr ?? error).trim()}`);
}
const up = (args) => git(args, upstream);

let sha;
try {
  sha = up(["rev-parse", "--verify", `${values.ref}^{commit}`]);
} catch {
  fail(`${values.ref} is not a commit in ${source}`);
}
const [date, subject] = up(["log", "-1", "--format=%cs%x00%s", sha]).split("\0");
let tag;
try {
  up(["rev-parse", "--verify", "--quiet", `refs/tags/${values.ref}`]);
  tag = values.ref;
} catch {}
let tree;
try {
  tree = up(["rev-parse", "--verify", subdir ? `${sha}:${subdir}` : `${sha}^{tree}`]);
} catch {
  fail(`${subdir} does not exist at ${sha}`);
}
if (up(["cat-file", "-t", tree]) !== "tree") fail(`${subdir} is a file, not a directory`);

/** @param {string} line one `git ls-tree -z` entry */
function treeEntry(line) {
  const [meta, path] = line.split("\t");
  const [mode, type, oid] = meta.split(" ");
  return { mode, type, oid, path };
}
/** @type {Array<{ mode: string, type: string, oid: string, path: string }>} */
const files = up(["ls-tree", "-r", "-z", tree]).split("\0").filter(Boolean).map(treeEntry);
const submodules = files.filter((file) => file.type === "commit").map((file) => file.path);
if (submodules.length)
  fail(`upstream has submodules, which cannot be copied: ${submodules.join(", ")}`);

/** The directories above the imported one, nearest first, ending with the root (""). */
const ancestors = subdir
  ? subdir.split("/").map((_, i, parts) => parts.slice(0, parts.length - 1 - i).join("/"))
  : [];
/**
 * The nearest file directly in one of the ancestors that `matches`, with its
 * upstream path.
 * @param {(fileName: string) => boolean} matches
 */
function nearestAbove(matches) {
  for (const path of ancestors) {
    const found = up(["ls-tree", "-z", `${sha}:${path}`])
      .split("\0")
      .filter(Boolean)
      .map(treeEntry)
      .find((entry) => entry.type === "blob" && matches(entry.path));
    if (found)
      return { ...found, name: found.path, from: path ? `${path}/${found.path}` : found.path };
  }
  return undefined;
}

const top = (path) => files.find((file) => file.path === path);
// An extension or bb plugin is a package. A Paseo plugin may be any source
// subtree; its provenance then comes from the package that encloses it.
const ownPackage = top("package.json");
const enclosingPackage =
  !ownPackage && host === "paseo" ? nearestAbove((file) => file === "package.json") : undefined;
if (!ownPackage && host !== "paseo") fail(`no package.json at ${subdir ?? "the repository root"}`);
const packageFile = ownPackage ?? enclosingPackage;
/** @type {Record<string, any>} */
const pkg = packageFile
  ? JSON.parse(gitBytes(["cat-file", "blob", packageFile.oid], upstream).toString("utf8"))
  : {};
const entries = host ? [] : pkg.pi?.extensions;
if (host === "bb") {
  if (typeof pkg.bb !== "object" || pkg.bb === null)
    fail("upstream package.json has no bb manifest, so this is not a bb plugin package");
} else if (!host && (!Array.isArray(entries) || entries.length === 0))
  fail("upstream package.json has no pi.extensions, so this is not a Pi extension package");

// The directory's own license file, or the nearest one above it. One from above
// is not part of the imported tree, so the integration copies it in.
const ownLicense = files.find((file) => !file.path.includes("/") && LICENSE_FILE.test(file.path));
const copiedLicense = ownLicense ? undefined : nearestAbove((file) => LICENSE_FILE.test(file));
if (!ownLicense && !copiedLicense) fail("upstream has no license file; it cannot be copied");
const license = typeof pkg.license === "string" ? pkg.license : undefined;
if (!values["allow-license"] && !(license && PERMISSIVE.has(license))) {
  fail(
    `package.json license is ${license ?? "missing"}. Read the license file; if it allows copying and modifying, rerun with --allow-license`,
  );
}

const removed = REMOVED.filter(
  (path) =>
    !(host && TOOLCHAIN.includes(path)) &&
    files.some((file) => file.path === path || file.path.startsWith(`${path}/`)),
);
// A plugin with no package.json of its own is inert until its integration gives it one.
const registration = host
  ? `{ dir: "${dir}", host: "${host}", reaches: []${ownPackage ? "" : ", inert: true"} }`
  : `${entries.map((entry) => `./${dir}/${entry.replace(/^\.\//, "")}`).join(", ")}`;

// ---- 1. Verbatim import commit ----

for (const file of files) {
  const target = join(root, dir, file.path);
  mkdirSync(dirname(target), { recursive: true });
  const blob = gitBytes(["cat-file", "blob", file.oid], upstream);
  if (file.mode === "120000") symlinkSync(blob.toString("utf8"), target);
  else {
    writeFileSync(target, blob);
    chmodSync(target, file.mode === "100755" ? 0o755 : 0o644);
  }
}
git(["add", "-f", "--", dir]);
const imported = git(["write-tree", `--prefix=${dir}/`]);
const unstage = () => {
  git(["rm", "-r", "-q", "--cached", "--", dir]);
  rmSync(join(root, dir), { recursive: true, force: true });
};
if (imported !== tree) {
  unstage();
  fail(
    `the staged copy's tree ${imported} differs from upstream's ${tree}; nothing was committed. A .gitattributes filter in this repository can cause this.`,
  );
}

const short = sha.slice(0, 7);
if (dryRun) {
  unstage();
  const would = [
    ...(removed.length ? [`remove upstream ${removed.join(", ")}`] : []),
    ...(copiedLicense
      ? [`copy ${copiedLicense.name} from upstream ${copiedLicense.from} (outside the tree)`]
      : []),
    ...(ownPackage ? ["mark package.json private"] : []),
    `write ${dir}/CHANGELOG.md`,
    host
      ? `register ${registration} in scripts/host-plugins.mjs`
      : `register ${registration} in package.json`,
  ];
  console.log(`
Dry run: staged ${dir}/ as upstream ${subdir ? `${subdir}/ ` : ""}at ${sha}${tag ? ` (${tag})` : ""}.
Its tree ${imported} equals upstream's (${files.length} files, ${license ?? "license unknown"}).
Unstaged and removed it again; nothing was committed.

A real run would commit it, then leave these integration changes uncommitted:
${would.map((line) => `  - ${line}`).join("\n")}
`);
  process.exit(0);
}

const web = webUrl(source);
const label = web ? new URL(web).pathname.replace(/^\//, "") : source;
const pkgLabel = packageFile
  ? `${ownPackage ? "" : "part of "}${pkg.name ?? name}${pkg.version ? ` ${pkg.version}` : ""}, `
  : "";
const message = [
  `chore(${name}): import ${label}@${short} verbatim`,
  "",
  `Unmodified copy of ${web ?? source}${subdir ? ` (${subdir}/)` : ""} at commit ${sha}`,
  `(${pkgLabel}${license ?? "see LICENSE"}). Tree ${tree} equals upstream's.`,
  "Not yet registered in the bundle.",
  ...(values.trailer.length ? ["", ...values.trailer] : []),
].join("\n");
execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-q", "-F", "-"], {
  cwd: root,
  input: message,
  stdio: ["pipe", "inherit", "inherit"],
});
const importCommit = git(["rev-parse", "--short", "HEAD"]);

// ---- 2. Mechanical integration changes (left uncommitted) ----

const changes = [];
for (const path of removed) rmSync(join(root, dir, path), { recursive: true, force: true });
if (removed.length) changes.push(`Removed upstream ${removed.map((p) => `\`${p}\``).join(", ")}.`);

if (copiedLicense) {
  writeFileSync(
    join(root, dir, copiedLicense.name),
    gitBytes(["cat-file", "blob", copiedLicense.oid], upstream),
  );
  changes.push(
    `\`${copiedLicense.name}\`: copied from upstream \`${copiedLicense.from}\`, outside the imported tree.`,
  );
}

const pkgPath = join(root, dir, "package.json");
/** @type {Record<string, any> | undefined} */
let local;
if (ownPackage) {
  local = JSON.parse(readFileSync(pkgPath, "utf8"));
  local.private = true;
  delete local.publishConfig;
  // A host plugin keeps its scripts: precommit runs its own typecheck and test.
  if (!host) delete local.scripts;
  if (Array.isArray(local.files)) {
    local.files = local.files.filter((path) => !REMOVED.includes(path));
    if (!local.files.includes("CHANGELOG.md")) local.files.push("CHANGELOG.md");
  }
  writeFileSync(pkgPath, `${JSON.stringify(local, null, 2)}\n`);
  changes.push(
    host
      ? "`package.json`: private, no `publishConfig`, `CHANGELOG.md` in `files`."
      : "`package.json`: private, no development scripts or `publishConfig`, `CHANGELOG.md` in `files`.",
  );
}

const today = new Date().toISOString().slice(0, 10);
const hadChangelog = Boolean(top("CHANGELOG.md"));
const sourceChangelog =
  hadChangelog && web ? `${web}/blob/${sha}/${subdir ? `${subdir}/` : ""}CHANGELOG.md` : undefined;
const packageDir = enclosingPackage ? dirname(enclosingPackage.from) : undefined;
const enclosing = enclosingPackage
  ? `\`${pkg.name ?? "package.json"}\` (\`${packageDir === "." ? "the repository root" : packageDir}\`)`
  : undefined;
const loads = !host
  ? `Plain source, not a submodule. The bundle loads ${entries.map((entry) => `\`${entry}\``).join(", ")}; do not install the
published \`${pkg.name ?? name}\` package as well.`
  : ownPackage
    ? `Plain source, not a submodule. ${HOST_NAMES[host]} installs it as a plugin from \`${dir}/\`; do not
install the upstream \`${pkg.name ?? name}\` plugin as well.`
    : `Plain source, not a submodule. ${HOST_NAMES[host]} installs it as a plugin from \`${dir}/\`. Upstream
it is a directory${enclosing ? ` of ${enclosing}` : ""}, not a package of its own.`;
const licenseRow = copiedLicense
  ? `${license ?? `see ${copiedLicense.name}`}; notice copied from upstream \`${copiedLicense.from}\` at the same commit, outside the verified tree`
  : `${license ?? "see LICENSE"}; original notice retained in \`${ownLicense.path}\``;
const versionRow = packageFile
  ? `\`${pkg.name ?? name}\` ${pkg.version ?? "unversioned"}${enclosing ? `, the package enclosing the directory` : ""}`
  : "unversioned";

writeFileSync(
  join(root, dir, "CHANGELOG.md"),
  `# Changelog

Changes recorded automatically from Git history, newest first.

## Initial import

Imported from [\`${label}\`](${web ?? source})${ownPackage && pkg.description ? `: ${pkg.description.replace(/\.$/, "")}.` : "."}

| | |
| --- | --- |
| Source | ${web ?? source} |
| Directory | ${subdir ? `\`${subdir}\`` : "repository root"} |
| Commit | \`${sha}\` (${tag ? `tag \`${tag}\`, ` : ""}${date}, "${subject.replaceAll("|", "\\|")}") |
| Tree | \`${tree}\`, equal to the import commit's |
| Version | ${versionRow} |
| License | ${licenseRow} |
| Imported | ${today}, commit \`${importCommit}\` |

${loads}
${
  hadChangelog
    ? sourceChangelog
      ? `\nEarlier upstream history is in the [pinned source changelog](${sourceChangelog}).\n`
      : "\nThe upstream changelog was replaced at import; earlier history stays in the source repository.\n"
    : ""
}
`,
);

if (host) {
  const list = readFileSync(pluginList, "utf8");
  const end = list.lastIndexOf("]);");
  if (end < 0) fail("could not find the end of HOST_PLUGINS in scripts/host-plugins.mjs");
  writeFileSync(pluginList, `${list.slice(0, end)}  ${registration},\n${list.slice(end)}`);
} else {
  manifest.workspaces.push(dir);
  const at = values.after
    ? manifest.pi.extensions.findLastIndex((entry) =>
        entry.startsWith(`./extensions/${values.after}/`),
      ) + 1
    : manifest.pi.extensions.length;
  manifest.pi.extensions.splice(at, 0, ...entries.map((e) => `./${dir}/${e.replace(/^\.\//, "")}`));
  writeFileSync(join(root, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

// A host plugin installs its own dependencies, once the integration has
// replaced any monorepo versions npm cannot resolve.
if (!host && !values["no-install"]) {
  execFileSync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], {
    cwd: root,
    stdio: "inherit",
  });
}
execFileSync(
  process.execPath,
  [
    formatter,
    "--write",
    host ? "scripts/host-plugins.mjs" : "package.json",
    ...(ownPackage ? [`${dir}/package.json`] : []),
    `${dir}/CHANGELOG.md`,
  ],
  { cwd: root, stdio: "ignore" },
);

// ---- Report what is left ----

const notes = [];
const review = REVIEW.filter((path) => existsSync(join(root, dir, path)));
if (review.length) notes.push(`Review upstream ${review.join(", ")}: keep or remove each.`);
if (!host)
  notes.push(
    "Review removed upstream scripts/configs in the import commit; migrate necessary test setup to the shared root tooling.",
  );
else if (ownPackage)
  notes.push(
    `Make its own toolchain work standalone like bb-plugin/: \`npm run typecheck\` and \`npm test\`, which precommit runs${host === "bb" ? ", and a `build` script (`bb plugin build .`)" : ""}.`,
  );
else
  notes.push(
    `Give it a package.json: private, ${HOST_NAMES[host]}'s plugin manifest, and its own \`typecheck\` and \`test\` scripts, which precommit runs.`,
    `It was cut out of ${enclosing ?? "a larger tree"}: copy in or replace what it imports from outside \`${subdir}/\`, and declare the dependencies it needs.`,
  );
const monorepo = Object.entries({
  ...local?.dependencies,
  ...local?.devDependencies,
  ...local?.peerDependencies,
})
  .filter(([, version]) => /^(catalog|workspace):/.test(String(version)))
  .map(([dep]) => dep);
if (monorepo.length) notes.push(`Replace catalog:/workspace: versions for ${monorepo.join(", ")}.`);
if (host && !ownPackage)
  notes.push(
    `Write ${dir}/package.json with its own typecheck and test scripts, then drop inert: true from its entry in scripts/host-plugins.mjs.`,
  );
if (host)
  notes.push(
    `Install its dependencies (npm install --ignore-scripts in ${dir}/) and commit its package-lock.json; set the reaches list in scripts/host-plugins.mjs if it imports repository packages.`,
  );
else {
  if (local?.devDependencies)
    notes.push(
      "Drop devDependencies the root already provides (oxfmt, oxlint, typescript, Pi packages).",
    );
  if (local?.dependencies)
    notes.push(
      `Move the dependencies it needs at runtime (${Object.keys(local.dependencies).join(", ")}) to the root package.json; drop build-only ones.`,
    );
}
const built = entries.filter((entry) => !/\.[cm]?ts$/.test(entry));
if (built.length)
  notes.push(
    `pi.extensions points at ${built.join(", ")}. The bundle has no build step: point the root entry at the TypeScript source.`,
  );

console.log(`
Committed ${importCommit}: ${dir}/ is upstream ${short} verbatim (tree ${tree}).

Integration changes, not committed:
${[...changes, `Wrote initial import provenance in ${dir}/CHANGELOG.md.`, host ? `Registered ${dir} in scripts/host-plugins.mjs with host "${host}".` : `Registered ${registration} in package.json${values["no-install"] ? "" : " and updated package-lock.json"}.`].map((line) => `  - ${line}`).join("\n")}

Still to do before committing the integration:
${[
  ...notes,
  ...(host
    ? [
        "Add a row to the root README and a line under License; give its README an At a glance section (AGENTS.md#readmes) and drop upstream install, badge and release sections.",
        "Describe integration changes in the PR.",
        "Run: npm run precommit",
      ]
    : [
        "Use the root TypeScript project and Vitest projects; fix type errors and adapt tests to the shared conventions.",
        "Assert its tools and commands in scripts/verify-bundle.mjs.",
        "Add a row to the root README's extension table and a line under License; give its README an At a glance section (AGENTS.md#readmes) and drop upstream install, badge and release sections.",
        "Describe integration changes in the PR; the weekly workflow records subsequent commits in CHANGELOG.md.",
        `Run: npm run check && npm run test:workspace -- ${dir} && npm run verify:bundle`,
      ]),
]
  .map((line) => `  - ${line}`)
  .join("\n")}
`);

/** A browsable https URL for a GitHub-style source, or undefined for a local path. */
function webUrl(value) {
  const ssh = /^git@([^:]+):(.+?)(\.git)?$/.exec(value);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  if (/^https?:\/\//.test(value)) return value.replace(/\.git$/, "").replace(/\/$/, "");
  return undefined;
}
