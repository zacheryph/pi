import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { changedSince, localChanges, parseArgs, precommitPlan, snapshot } from "./precommit.mjs";
import { repositoryRoot } from "./workspaces.mjs";

const workspaces = [
  { path: "extensions/pi-job", name: "pi-job", runner: "node" },
  { path: "extensions/pi-todo", name: "pi-todo", runner: "vitest" },
  { path: "extensions/pi-git", name: "pi-git", runner: "vitest" },
  { path: "extensions/pi-ask", name: "pi-ask", runner: "vitest" },
  { path: "extensions/pi-dashboard", name: "pi-dashboard", runner: "vitest" },
  { path: "packages/pi-surface", name: "pi-surface", runner: "vitest" },
  { path: "test", name: "test", runner: "vitest" },
];

const labels = (changed, all = false) =>
  precommitPlan({ workspaces, changed, all }).map((step) => step.label);

void test("docs-only changes run the repository checks and nothing else", () => {
  assert.deepEqual(labels(["docs/roadmaps/x.md", "README.md"]), ["npm run check", "script tests"]);
});

void test("an extension change tests it, the bundle scenarios and the bundle", () => {
  assert.deepEqual(labels(["extensions/pi-ask/src/index.ts"]), [
    "npm run check",
    "script tests",
    "tests: pi-ask, test",
    "npm run verify:bundle",
  ]);
});

void test("dashboard producers pull in the dashboard, as in CI", () => {
  assert.deepEqual(labels(["extensions/pi-todo/src/state.ts"]), [
    "npm run check",
    "script tests",
    "tests: pi-todo, pi-dashboard, test",
    "npm run verify:bundle",
  ]);
});

void test("pi-job runs under node:test in its own directory", () => {
  const steps = precommitPlan({ workspaces, changed: ["extensions/pi-job/src/extension.ts"] });
  const job = steps.find((step) => step.label === "tests: pi-job");
  assert.equal(job.cwd, join(repositoryRoot, "extensions/pi-job"));
  assert.ok(job.command.node.includes("--test"));
  assert.deepEqual(
    steps.map((step) => step.label),
    ["npm run check", "script tests", "tests: pi-job", "tests: test", "npm run verify:bundle"],
  );
});

void test("bb-plugin changes run bb-plugin's own checks, not workspace tests", () => {
  assert.deepEqual(labels(["bb-plugin/ui/session-tab.tsx"]), [
    "npm run check",
    "script tests",
    "bb-plugin: npm run typecheck",
    "bb-plugin: npm test",
  ]);
});

void test("a pi-surface change tests every workspace and the plugins that reach it", () => {
  assert.deepEqual(labels(["packages/pi-surface/src/session.ts"]), [
    "npm run check",
    "script tests",
    "tests: pi-job",
    "tests: pi-todo, pi-git, pi-ask, pi-dashboard, pi-surface, test",
    "npm run verify:bundle",
    "bb-plugin: npm run typecheck",
    "bb-plugin: npm test",
    "paseo-pi: npm run typecheck",
    "paseo-pi: npm test",
  ]);
});

void test("each host plugin runs its own checks for its files and the packages it reaches", () => {
  const plugins = [
    { dir: "bb-plugin", host: "bb", reaches: ["pi-surface"] },
    { dir: "bb-other", host: "bb", reaches: [] },
    { dir: "paseo-inert", host: "paseo", reaches: [], inert: true },
  ];
  const plan = (changed, all = false) =>
    precommitPlan({ workspaces, changed, all, plugins }).filter((step) => step.plugin);
  const other = plan(["bb-other/app.tsx"]);
  assert.deepEqual(
    other.map((step) => step.label),
    ["bb-other: npm run typecheck", "bb-other: npm test"],
  );
  assert.equal(other[0].cwd, join(repositoryRoot, "bb-other"));
  assert.deepEqual(
    plan(["packages/pi-surface/src/session.ts"]).map((step) => step.label),
    ["bb-plugin: npm run typecheck", "bb-plugin: npm test"],
  );
  assert.deepEqual(
    plan([], true).map((step) => step.plugin),
    ["bb-plugin", "bb-plugin", "bb-other", "bb-other"],
  );
  assert.deepEqual(plan(["paseo-inert/agent.ts"]), []);
});

void test("workspace documentation runs only the repository checks", () => {
  assert.deepEqual(labels(["packages/pi-surface/README.md", "extensions/pi-todo/CHANGELOG.md"]), [
    "npm run check",
    "script tests",
  ]);
});

void test("--all runs everything", () => {
  const all = labels([], true);
  assert.ok(all.includes("npm run verify:bundle"));
  assert.ok(all.includes("bb-plugin: npm test"));
  assert.ok(all.includes("tests: pi-job"));
});

void test("with a base, the branch's commit subjects are checked after the script tests", () => {
  const steps = precommitPlan({ workspaces, changed: ["README.md"], base: "origin/main" });
  assert.deepEqual(
    steps.map((step) => step.label),
    ["npm run check", "script tests", "commit subjects"],
  );
  assert.deepEqual(steps[2].command.node, [
    join("scripts", "commit-subject.mjs"),
    "--base",
    "origin/main",
  ]);
});

void test("script tests are listed explicitly, so no shell expands the glob", () => {
  const [, scripts] = precommitPlan({ workspaces, changed: [] });
  assert.equal(scripts.command.node[0], "--test");
  assert.ok(scripts.command.node.includes(join("scripts", "precommit.test.mjs")));
  assert.ok(scripts.command.node.slice(1).every((file) => file.endsWith(".test.mjs")));
});

void test("parseArgs reads --base, --all and --dry-run and rejects anything else", () => {
  assert.deepEqual(parseArgs([]), { all: false, dryRun: false });
  assert.deepEqual(parseArgs(["--base", "HEAD~2", "--dry-run"]), {
    all: false,
    dryRun: true,
    base: "HEAD~2",
  });
  assert.equal(parseArgs(["--base=upstream/main"]).base, "upstream/main");
  assert.equal(parseArgs(["--all"]).all, true);
  assert.throws(() => parseArgs(["--base"]), /Usage/);
  assert.throws(() => parseArgs(["--base", "--all"]), /Usage/);
  assert.throws(() => parseArgs(["pi-todo"]), /Usage/);
});

void test("localChanges lists commits, staged, unstaged and untracked paths since the merge base", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "precommit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  writeFileSync(join(dir, "base.txt"), "base\n");
  writeFileSync(join(dir, "edited.txt"), "one\n");
  git("add", ".");
  git("commit", "-q", "-m", "base");
  git("checkout", "-q", "-b", "work");
  writeFileSync(join(dir, "committed.txt"), "c\n");
  git("add", "committed.txt");
  git("commit", "-q", "-m", "work");
  // main moves on: its own changes are not this branch's.
  git("checkout", "-q", "main");
  writeFileSync(join(dir, "main-only.txt"), "m\n");
  git("add", "main-only.txt");
  git("commit", "-q", "-m", "main");
  git("checkout", "-q", "work");
  writeFileSync(join(dir, "staged.txt"), "s\n");
  git("add", "staged.txt");
  writeFileSync(join(dir, "edited.txt"), "two\n");
  writeFileSync(join(dir, "untracked.txt"), "u\n");

  assert.deepEqual(localChanges("main", dir), [
    "committed.txt",
    "edited.txt",
    "staged.txt",
    "untracked.txt",
  ]);
});

void test("a snapshot tells which files changed while the checks ran", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "precommit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(join(dir, ".gitignore"), "ignored.txt\n");
  writeFileSync(join(dir, "edited.txt"), "one\n");
  writeFileSync(join(dir, "removed.txt"), "r\n");
  writeFileSync(join(dir, "same.txt"), "s\n");
  const before = snapshot(dir);
  assert.deepEqual(changedSince(before, snapshot(dir)), []);

  writeFileSync(join(dir, "edited.txt"), "two\n");
  writeFileSync(join(dir, "same.txt"), "s\n"); // written again, not changed
  writeFileSync(join(dir, "added.txt"), "a\n");
  writeFileSync(join(dir, "ignored.txt"), "i\n");
  rmSync(join(dir, "removed.txt"));
  assert.deepEqual(changedSince(before, snapshot(dir)), ["added.txt", "edited.txt", "removed.txt"]);
});
