import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { generateChangelogs } from "./update-changelogs.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
const git = (cwd, args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();

/** Write files (path → content) under dir. */
function write(dir, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

/** An upstream repository holding a Pi extension package at `prefix`. */
function upstreamRepo(base, prefix, { license = "MIT", licenseAtRoot = false } = {}) {
  const repo = join(base, "upstream");
  mkdirSync(repo);
  git(repo, ["init", "-q"]);
  const p = prefix ? `${prefix}/` : "";
  write(repo, {
    ".gitignore": "dist\n",
    [licenseAtRoot ? "LICENSE" : `${p}LICENSE`]: "MIT License\n",
    [`${p}package.json`]: JSON.stringify({
      name: "@upstream/pi-fixture",
      version: "1.2.3",
      description: "A fixture extension.",
      license,
      files: ["src", "UPSTREAM.md", "UPSTREAM-ISSUES.md"],
      publishConfig: { access: "public" },
      scripts: { check: "true", test: "true" },
      pi: { extensions: ["./src/index.ts"] },
    }),
    [`${p}src/index.ts`]: "export default function () {}\n",
    [`${p}bin/run.sh`]: "#!/bin/sh\necho hi\n",
    [`${p}dist/out.js`]: "// tracked although ignored\n",
    [`${p}.github/workflows/ci.yml`]: "on: push\n",
    [`${p}CHANGELOG.md`]: "# Upstream changelog\n",
    [`${p}UPSTREAM.md`]: "# Old provenance\n",
    [`${p}UPSTREAM-ISSUES.md`]: "# Issue tracking\n",
    [`${p}package-lock.json`]: "{}\n",
    [`${p}tsconfig.json`]: "{}\n",
    [`${p}vitest.config.ts`]: "export default {};\n",
  });
  chmodSync(join(repo, p, "bin/run.sh"), 0o755);
  symlinkSync("src/index.ts", join(repo, p, "entry.ts"));
  git(repo, ["add", "-A"]);
  git(repo, ["add", "-f", `${p}dist/out.js`]);
  git(repo, ["commit", "-q", "-m", "upstream"]);
  return repo;
}

/** A copy of this repository's root wiring with no extensions registered. */
function targetRepo(base) {
  const repo = join(base, "target");
  mkdirSync(join(repo, ".agents/skills"), { recursive: true });
  cpSync(
    join(root, ".agents/skills/import-extension"),
    join(repo, ".agents/skills/import-extension"),
    {
      recursive: true,
    },
  );
  cpSync(join(root, ".oxfmtrc.json"), join(repo, ".oxfmtrc.json"));
  symlinkSync(join(root, "node_modules"), join(repo, "node_modules"), "dir");
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  manifest.workspaces = [];
  manifest.pi.extensions = ["./extensions/pi-first/src/index.ts"];
  write(repo, {
    "package.json": JSON.stringify(manifest),
    ".gitignore": "node_modules\ndist\n",
  });
  git(repo, ["init", "-q"]);
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "base"]);
  return repo;
}

function runImport(repo, args) {
  return spawnSync(
    process.execPath,
    [".agents/skills/import-extension/scripts/import.mjs", "pi-fixture", "--no-install", ...args],
    { cwd: repo, env, encoding: "utf8" },
  );
}

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), "pi-import-test-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return base;
}

void test("imports a repository verbatim, then prepares the integration", (t) => {
  const base = fixture(t);
  const upstream = upstreamRepo(base, "");
  const repo = targetRepo(base);
  const result = runImport(repo, ["--source", upstream, "--trailer", "Co-Authored-By: Test <t@t>"]);
  assert.equal(result.status, 0, result.stderr);

  // The import commit holds exactly upstream's tree, ignored and executable files included.
  assert.equal(
    git(repo, ["rev-parse", "HEAD:extensions/pi-fixture"]),
    git(upstream, ["rev-parse", "HEAD^{tree}"]),
  );
  const message = git(repo, ["log", "-1", "--format=%B"]);
  assert.match(message, /^chore\(pi-fixture\): import .+@[0-9a-f]{7} verbatim/);
  assert.match(message, /Co-Authored-By: Test <t@t>$/);
  assert.deepEqual(git(repo, ["show", "--name-only", "--format=", "HEAD"]).split("\n").sort(), [
    "extensions/pi-fixture/.github/workflows/ci.yml",
    "extensions/pi-fixture/.gitignore",
    "extensions/pi-fixture/CHANGELOG.md",
    "extensions/pi-fixture/LICENSE",
    "extensions/pi-fixture/UPSTREAM-ISSUES.md",
    "extensions/pi-fixture/UPSTREAM.md",
    "extensions/pi-fixture/bin/run.sh",
    "extensions/pi-fixture/dist/out.js",
    "extensions/pi-fixture/entry.ts",
    "extensions/pi-fixture/package-lock.json",
    "extensions/pi-fixture/package.json",
    "extensions/pi-fixture/src/index.ts",
    "extensions/pi-fixture/tsconfig.json",
    "extensions/pi-fixture/vitest.config.ts",
  ]);
  assert.ok(lstatSync(join(repo, "extensions/pi-fixture/entry.ts")).isSymbolicLink());

  // Integration changes are left in the working tree, uncommitted.
  const dir = join(repo, "extensions/pi-fixture");
  assert.equal(existsSync(join(dir, ".github")), false);
  assert.equal(existsSync(join(dir, "package-lock.json")), false);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  assert.equal(pkg.private, true);
  assert.equal(pkg.scripts, undefined);
  assert.equal(existsSync(join(dir, "tsconfig.json")), false);
  assert.equal(existsSync(join(dir, "vitest.config.ts")), false);
  assert.equal(pkg.publishConfig, undefined);
  assert.deepEqual(pkg.files, ["src", "CHANGELOG.md"]);
  assert.equal(existsSync(join(dir, "UPSTREAM.md")), false);
  assert.equal(existsSync(join(dir, "UPSTREAM-ISSUES.md")), false);
  const sha = git(upstream, ["rev-parse", "HEAD"]);
  const changelog = readFileSync(join(dir, "CHANGELOG.md"), "utf8");
  assert.match(changelog, /^# Changelog/);
  assert.match(changelog, /## Initial import/);
  assert.ok(changelog.includes(sha));
  assert.ok(changelog.includes(git(upstream, ["rev-parse", "HEAD^{tree}"])));
  assert.doesNotMatch(changelog, /UPSTREAM\.md|changelog:through/);
  const generated = generateChangelogs({ cwd: repo, repository: "owner/pi", lookup: () => [] });
  assert.equal(generated.length, 1);
  assert.ok(generated[0].content.endsWith(changelog.slice(changelog.indexOf("## Initial import"))));
  assert.doesNotMatch(changelog, /Upstream changelog/);
  const manifest = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  assert.deepEqual(manifest.workspaces, ["extensions/pi-fixture"]);
  assert.deepEqual(manifest.pi.extensions, [
    "./extensions/pi-first/src/index.ts",
    "./extensions/pi-fixture/src/index.ts",
  ]);
  assert.match(git(repo, ["status", "--porcelain"]), / M package\.json/);
});

void test("imports a monorepo package and copies the repository license", (t) => {
  const base = fixture(t);
  const upstream = upstreamRepo(base, "packages/fixture", { licenseAtRoot: true });
  const repo = targetRepo(base);
  const result = runImport(repo, ["--source", upstream, "--subdir", "packages/fixture"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    git(repo, ["rev-parse", "HEAD:extensions/pi-fixture"]),
    git(upstream, ["rev-parse", "HEAD:packages/fixture"]),
  );
  // The license is not in the package's tree, so it arrives with the integration.
  assert.equal(readFileSync(join(repo, "extensions/pi-fixture/LICENSE"), "utf8"), "MIT License\n");
  assert.match(git(repo, ["status", "--porcelain"]), /\?\? extensions\/pi-fixture\/LICENSE/);
});

void test("refuses an unreviewed license and staged changes without writing anything", (t) => {
  const base = fixture(t);
  const upstream = upstreamRepo(base, "", { license: "GPL-3.0" });
  const repo = targetRepo(base);
  const license = runImport(repo, ["--source", upstream]);
  assert.notEqual(license.status, 0);
  assert.match(license.stderr, /license is GPL-3\.0/);
  assert.equal(existsSync(join(repo, "extensions/pi-fixture")), false);

  write(repo, { "notes.md": "staged\n" });
  git(repo, ["add", "notes.md"]);
  const staged = runImport(repo, ["--source", upstream, "--allow-license"]);
  assert.notEqual(staged.status, 0);
  assert.match(staged.stderr, /something is staged/);
  assert.equal(existsSync(join(repo, "extensions/pi-fixture")), false);
});

void test("imports a bb plugin to the repository root and lists it in host-plugins.mjs", async (t) => {
  const base = fixture(t);
  const upstream = join(base, "upstream");
  mkdirSync(upstream);
  git(upstream, ["init", "-q"]);
  write(upstream, {
    LICENSE: "MIT License\n",
    "plugins/fixture/package.json": JSON.stringify({
      name: "bb-plugin-fixture",
      version: "0.1.0",
      private: true,
      scripts: { test: "vitest run" },
      bb: { name: "Fixture", server: "./server.ts" },
      dependencies: { "@get-bb/plugin-sdk": "workspace:*" },
    }),
    "plugins/fixture/server.ts": "export default {};\n",
    "plugins/fixture/tsconfig.json": "{}\n",
    "plugins/fixture/vitest.config.ts": "export default {};\n",
    "plugins/fixture/pnpm-lock.yaml": "lockfileVersion: 9\n",
  });
  git(upstream, ["add", "-A"]);
  git(upstream, ["commit", "-q", "-m", "upstream"]);

  const repo = targetRepo(base);
  mkdirSync(join(repo, "scripts"));
  cpSync(join(root, "scripts/host-plugins.mjs"), join(repo, "scripts/host-plugins.mjs"));
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "plugins"]);
  const result = spawnSync(
    process.execPath,
    [
      ".agents/skills/import-extension/scripts/import.mjs",
      "bb-fixture",
      "--source",
      upstream,
      "--subdir",
      "plugins/fixture",
      "--allow-license",
    ],
    { cwd: repo, env, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);

  assert.equal(
    git(repo, ["rev-parse", "HEAD:bb-fixture"]),
    git(upstream, ["rev-parse", "HEAD:plugins/fixture"]),
  );
  assert.match(git(repo, ["log", "-1", "--format=%s"]), /^chore\(bb-fixture\): import /);

  // Its own toolchain stays; foreign lockfiles go; nothing joins the root workspaces.
  const dir = join(repo, "bb-fixture");
  assert.ok(existsSync(join(dir, "tsconfig.json")));
  assert.ok(existsSync(join(dir, "vitest.config.ts")));
  assert.equal(existsSync(join(dir, "pnpm-lock.yaml")), false);
  assert.equal(readFileSync(join(dir, "LICENSE"), "utf8"), "MIT License\n");
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  assert.deepEqual(pkg.scripts, { test: "vitest run" });
  assert.match(readFileSync(join(dir, "CHANGELOG.md"), "utf8"), /bb installs it as a plugin/);
  const manifest = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  assert.deepEqual(manifest.workspaces, []);
  assert.deepEqual(manifest.pi.extensions, ["./extensions/pi-first/src/index.ts"]);
  const { HOST_PLUGINS } = await import(join(repo, "scripts/host-plugins.mjs"));
  assert.deepEqual(HOST_PLUGINS.at(-1), { dir: "bb-fixture", host: "bb", reaches: [] });
  assert.match(result.stdout, /Workspace dependencies|workspace: versions/);
});

/**
 * An upstream monorepo whose package `packages/server` holds a Paseo plugin's
 * source in a subtree with no package.json or license of its own.
 */
function paseoUpstream(base) {
  const repo = join(base, "upstream");
  mkdirSync(repo);
  git(repo, ["init", "-q"]);
  write(repo, {
    LICENSE: "Root license\n",
    "package.json": JSON.stringify({ name: "monorepo", version: "9.9.9", license: "MIT" }),
    "packages/server/LICENSE": "Server license\n",
    "packages/server/package.json": JSON.stringify({
      name: "@upstream/server",
      version: "0.18.2",
      description: "The whole server.",
      license: "Apache-2.0",
    }),
    "packages/server/src/other.ts": "export const other = 1;\n",
    "packages/server/src/providers/pi/agent.ts": 'import { other } from "../../other.js";\n',
    "packages/server/src/providers/pi/extensions/host.ts": "export {};\n",
    "packages/server/src/providers/pi/fixtures/session.jsonl": "{}\n",
  });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "upstream"]);
  git(repo, ["tag", "-a", "v0.18.2", "-m", "release"]);
  return repo;
}

/** A target repository that also has the host plugin registry. */
function hostTargetRepo(base) {
  const repo = targetRepo(base);
  mkdirSync(join(repo, "scripts"));
  cpSync(join(root, "scripts/host-plugins.mjs"), join(repo, "scripts/host-plugins.mjs"));
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "plugins"]);
  return repo;
}

const PASEO_DIR = "packages/server/src/providers/pi";

function runPaseoImport(repo, upstream, args = []) {
  return spawnSync(
    process.execPath,
    [
      ".agents/skills/import-extension/scripts/import.mjs",
      "paseo-fixture",
      "--source",
      upstream,
      "--ref",
      "v0.18.2",
      "--subdir",
      PASEO_DIR,
      ...args,
    ],
    { cwd: repo, env, encoding: "utf8" },
  );
}

void test("imports a Paseo plugin from a source subtree inside a monorepo package", async (t) => {
  const base = fixture(t);
  const upstream = paseoUpstream(base);
  const repo = hostTargetRepo(base);
  const result = runPaseoImport(repo, upstream);
  assert.equal(result.status, 0, result.stderr);

  // The import commit holds exactly the subtree: no license, no package.json.
  assert.equal(
    git(repo, ["rev-parse", "HEAD:paseo-fixture"]),
    git(upstream, ["rev-parse", `v0.18.2:${PASEO_DIR}`]),
  );
  assert.deepEqual(git(repo, ["show", "--name-only", "--format=", "HEAD"]).split("\n").sort(), [
    "paseo-fixture/agent.ts",
    "paseo-fixture/extensions/host.ts",
    "paseo-fixture/fixtures/session.jsonl",
  ]);
  const message = git(repo, ["log", "-1", "--format=%B"]);
  assert.match(message, /^chore\(paseo-fixture\): import .+@[0-9a-f]{7} verbatim/);
  assert.match(message, /part of @upstream\/server 0\.18\.2, Apache-2\.0/);

  // The nearest license above the subtree arrives with the integration, recorded as copied.
  const dir = join(repo, "paseo-fixture");
  assert.equal(readFileSync(join(dir, "LICENSE"), "utf8"), "Server license\n");
  assert.equal(existsSync(join(dir, "package.json")), false);
  const status = git(repo, ["status", "--porcelain"]);
  assert.match(status, /\?\? paseo-fixture\/LICENSE/);
  assert.match(status, /\?\? paseo-fixture\/CHANGELOG\.md/);
  const changelog = readFileSync(join(dir, "CHANGELOG.md"), "utf8");
  assert.ok(changelog.includes(git(upstream, ["rev-parse", "v0.18.2^{commit}"])));
  assert.ok(changelog.includes(git(upstream, ["rev-parse", `v0.18.2:${PASEO_DIR}`])));
  assert.match(changelog, /tag `v0\.18\.2`/);
  assert.match(changelog, /copied from upstream `packages\/server\/LICENSE`/);
  assert.match(changelog, /`@upstream\/server` 0\.18\.2, the package enclosing the directory/);
  assert.match(changelog, /Paseo installs it as a plugin from `paseo-fixture\/`/);
  assert.doesNotMatch(changelog, /The whole server/);

  // Registered for Paseo, not as a workspace or a Pi extension.
  const manifest = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  assert.deepEqual(manifest.workspaces, []);
  assert.deepEqual(manifest.pi.extensions, ["./extensions/pi-first/src/index.ts"]);
  const { HOST_PLUGINS } = await import(join(repo, "scripts/host-plugins.mjs"));
  assert.deepEqual(HOST_PLUGINS.at(-1), {
    dir: "paseo-fixture",
    host: "paseo",
    reaches: [],
    inert: true,
  });
  assert.match(result.stdout, /Give it a package\.json/);
  assert.match(result.stdout, /outside `packages\/server\/src\/providers\/pi\/`/);
});

void test("a dry run checks the tree hash and leaves nothing behind", (t) => {
  const base = fixture(t);
  const upstream = paseoUpstream(base);
  const repo = hostTargetRepo(base);
  const head = git(repo, ["rev-parse", "HEAD"]);
  const result = runPaseoImport(repo, upstream, ["--dry-run"]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(git(upstream, ["rev-parse", `v0.18.2:${PASEO_DIR}`])));
  assert.match(result.stdout, /equals upstream's \(3 files, Apache-2\.0\)/);
  assert.match(result.stdout, /copy LICENSE from upstream packages\/server\/LICENSE/);
  assert.match(
    result.stdout,
    /register \{ dir: "paseo-fixture", host: "paseo", reaches: \[\], inert: true \}/,
  );
  assert.equal(git(repo, ["rev-parse", "HEAD"]), head);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(existsSync(join(repo, "paseo-fixture")), false);
});

void test("a dry run fails when this repository would change the tree, and leaves nothing behind", (t) => {
  const base = fixture(t);
  const upstream = paseoUpstream(base);
  write(upstream, { [`${PASEO_DIR}/crlf.ts`]: "export {};\r\n" });
  git(upstream, ["add", "-A"]);
  git(upstream, ["commit", "-q", "-m", "crlf"]);
  git(upstream, ["tag", "-f", "-a", "v0.18.2", "-m", "release"]);
  const repo = hostTargetRepo(base);
  write(repo, { ".gitattributes": "* text=auto\n" });
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "attributes"]);
  const result = runPaseoImport(repo, upstream, ["--dry-run"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /differs from upstream's/);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(existsSync(join(repo, "paseo-fixture")), false);
});

void test("keeps requiring a package for extensions and a bb manifest for bb plugins", (t) => {
  const base = fixture(t);
  const upstream = paseoUpstream(base);
  const repo = hostTargetRepo(base);
  const extension = runImport(repo, ["--source", upstream, "--subdir", PASEO_DIR]);
  assert.notEqual(extension.status, 0);
  assert.match(extension.stderr, /no package\.json at packages\/server\/src\/providers\/pi/);
  const bb = spawnSync(
    process.execPath,
    [
      ".agents/skills/import-extension/scripts/import.mjs",
      "bb-fixture",
      "--source",
      upstream,
      "--subdir",
      "packages/server",
    ],
    { cwd: repo, env, encoding: "utf8" },
  );
  assert.notEqual(bb.status, 0);
  assert.match(bb.stderr, /no bb manifest/);
  const after = runPaseoImport(repo, upstream, ["--after", "pi-first"]);
  assert.notEqual(after.status, 0);
  assert.match(after.stderr, /a paseo plugin is not in it/);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
});
