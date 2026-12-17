import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { constants } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { HOST_PLUGINS, packagedPlugins } from "./host-plugins.mjs";
import { isDocumentation, selectExtensions } from "./select-test-extensions.mjs";
import { testCommands } from "./test-workspaces.mjs";
import { readWorkspaces, repositoryRoot } from "./workspaces.mjs";

const usage = "Usage: npm run precommit -- [--base <ref>] [--all] [--dry-run]";

/** A host plugin's own files and the packages it builds against through file: dependencies. */
const pluginInputs = (plugin) => [
  `${plugin.dir}/`,
  ...plugin.reaches.map((name) => `packages/${name}/`),
];

/** @returns {{ base?: string, all: boolean, dryRun: boolean }} */
export function parseArgs(argv) {
  const options = { all: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--all") options.all = true;
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--base" && argv[i + 1] && !argv[i + 1].startsWith("-"))
      options.base = argv[++i];
    else if (arg.startsWith("--base=") && arg.length > "--base=".length)
      options.base = arg.slice("--base=".length);
    else throw new Error(usage);
  }
  return options;
}

/**
 * The checks CI would run for these changed paths, as commands to run from the
 * repository root: `check` and the script tests always, the subjects of the
 * branch's commits since `base` when there is one, then the selected
 * workspaces' tests, `verify:bundle` whenever any workspace is selected, and
 * each host plugin's own type check and tests when it or a package it reaches changed
 * (none for an inert one, which has no package yet).
 *
 * @param {{ workspaces: ReturnType<typeof readWorkspaces>, changed: string[], all?: boolean, base?: string, root?: string, plugins?: readonly import("./host-plugins.mjs").HostPlugin[] }} input
 * @returns {Array<{ label: string, cwd: string, command: { npm: string[] } | { node: string[] }, plugin?: string }>}
 */
export function precommitPlan({
  workspaces,
  changed,
  all = false,
  base,
  root = repositoryRoot,
  plugins = HOST_PLUGINS,
}) {
  const steps = [
    { label: "npm run check", cwd: root, command: { npm: ["run", "check"] } },
    {
      label: "script tests",
      cwd: root,
      command: { node: ["--test", ...scriptTests(root)] },
    },
  ];
  if (base)
    steps.push({
      label: "commit subjects",
      cwd: root,
      command: { node: [join("scripts", "commit-subject.mjs"), "--base", base] },
    });
  const selectedPaths = new Set(
    selectExtensions(
      workspaces.map((ws) => ws.path),
      changed,
      all,
    ),
  );
  const selected = workspaces.filter((ws) => selectedPaths.has(ws.path));
  if (selected.length) {
    // testCommands gives one command per node:test workspace, run in its own
    // directory, and one Vitest command for the rest, run from the root.
    const vitestNames = selected.filter((ws) => ws.runner === "vitest").map((ws) => ws.name);
    for (const { cwd, args } of testCommands(selected, [], root)) {
      const own = selected.find((ws) => ws.runner === "node" && join(root, ws.path) === cwd);
      const label = `tests: ${own ? own.name : vitestNames.join(", ")}`;
      steps.push({ label, cwd, command: { node: args } });
    }
    steps.push({
      label: "npm run verify:bundle",
      cwd: root,
      command: { npm: ["run", "verify:bundle"] },
    });
  }
  for (const plugin of packagedPlugins(plugins)) {
    const inputs = pluginInputs(plugin);
    const touched = changed.some(
      (path) => !isDocumentation(path) && inputs.some((prefix) => path.startsWith(prefix)),
    );
    if (!all && !touched) continue;
    const cwd = join(root, plugin.dir);
    steps.push(
      {
        label: `${plugin.dir}: npm run typecheck`,
        cwd,
        command: { npm: ["run", "typecheck"] },
        plugin: plugin.dir,
      },
      { label: `${plugin.dir}: npm test`, cwd, command: { npm: ["test"] }, plugin: plugin.dir },
    );
  }
  return steps;
}

/** `scripts/*.test.mjs`, expanded here so no shell is needed. */
function scriptTests(root) {
  return readdirSync(join(root, "scripts"))
    .filter((file) => file.endsWith(".test.mjs"))
    .sort()
    .map((file) => join("scripts", file));
}

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** `origin/main` when it exists, else `main`. */
export function defaultBase(cwd = repositoryRoot) {
  for (const ref of ["origin/main", "main"]) {
    try {
      git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], cwd);
      return ref;
    } catch {
      // try the next one
    }
  }
  throw new Error("No origin/main or main to compare with: pass --base <ref>.");
}

/**
 * Every path that differs from the merge base with `base`: commits on this
 * branch, staged and unstaged edits, and untracked files. Both sides of a
 * rename are listed, as in CI.
 */
export function localChanges(base, cwd = repositoryRoot) {
  const mergeBase = git(["merge-base", base, "HEAD"], cwd).trim();
  const split = (output) => output.split("\0").filter(Boolean);
  const tracked = split(git(["diff", "--name-only", "--no-renames", "-z", mergeBase], cwd));
  const untracked = split(git(["ls-files", "--others", "--exclude-standard", "-z"], cwd));
  return [...new Set([...tracked, ...untracked])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * The content of every file Git does not ignore, by path. The steps take minutes and each reads
 * the files itself, so this tells whether they all checked the same code.
 */
export function snapshot(cwd = repositoryRoot) {
  const args = ["ls-files", "--cached", "--others", "--exclude-standard", "-z"];
  const files = new Map();
  for (const path of new Set(git(args, cwd).split("\0").filter(Boolean))) {
    const file = join(cwd, path);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isFile())
      files.set(path, createHash("sha1").update(readFileSync(file)).digest("hex"));
  }
  return files;
}

/** Paths added, removed or edited between two snapshots, sorted. */
export function changedSince(before, after) {
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((path) => before.get(path) !== after.get(path))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function spawnArgs(command) {
  if ("node" in command) return [process.execPath, command.node];
  // Run the npm that started this script when there is one, so no shell is needed.
  const npmCli = process.env.npm_execpath;
  if (npmCli && /\.(c?js|mjs)$/.test(npmCli)) return [process.execPath, [npmCli, ...command.npm]];
  return [process.platform === "win32" ? "npm.cmd" : "npm", command.npm];
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }
  if (!existsSync(join(repositoryRoot, "node_modules"))) {
    console.error("node_modules is missing: run `npm install --ignore-scripts` first.");
    process.exitCode = 1;
    return;
  }

  let changed = [];
  let base;
  if (options.all) {
    try {
      base = options.base ?? defaultBase();
    } catch {
      // --all runs without a base; only the commit subject check needs one.
    }
  } else {
    try {
      base = options.base ?? defaultBase();
      changed = localChanges(base);
    } catch (error) {
      console.error(error.stderr?.toString().trim() || error.message);
      process.exitCode = 1;
      return;
    }
  }
  const steps = precommitPlan({ workspaces: readWorkspaces(), changed, all: options.all, base });

  console.log(
    options.all
      ? "Running every check (--all)."
      : `${changed.length} changed path${changed.length === 1 ? "" : "s"} against ${base}.`,
  );
  for (const step of steps) console.log(`  • ${step.label}`);
  if (options.dryRun) return;

  const before = snapshot();
  const results = [];
  for (const step of steps) {
    console.log(`\n▶ ${step.label}`);
    if (step.plugin && !existsSync(join(step.cwd, "node_modules"))) {
      console.error(`${step.plugin}/node_modules is missing: run \`npm run deps\` first.`);
      results.push({ step, ok: false, ms: 0 });
      continue;
    }
    const started = Date.now();
    const [file, args] = spawnArgs(step.command);
    const result = spawnSync(file, args, { cwd: step.cwd, stdio: "inherit" });
    if (result.error) console.error(result.error.message);
    results.push({ step, ok: result.status === 0, ms: Date.now() - started });
    if (result.signal) {
      process.exitCode = 128 + (constants.signals[result.signal] ?? 0);
      break;
    }
  }

  console.log("\nSummary");
  for (const { step, ok, ms } of results)
    console.log(`  ${ok ? "✔" : "✘"} ${step.label} (${seconds(ms)})`);
  const failed = results.filter((result) => !result.ok);
  if (failed.some(({ step }) => step.label === "npm run check"))
    console.log("\nFormatting or lint failed? `npm run fix` repairs what it safely can.");
  const edited = changedSince(before, snapshot());
  if (edited.length) {
    console.error(
      "\nFiles changed while the checks ran, so the steps did not all check the same code:",
    );
    for (const path of edited.slice(0, 10)) console.error(`  ${path}`);
    if (edited.length > 10) console.error(`  … and ${edited.length - 10} more`);
    console.error("Run them again without editing files meanwhile.");
  }
  if (failed.length || edited.length || results.length < steps.length) process.exitCode ||= 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main();
