import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { messageSubject, subjectProblem } from "./commit-subject.mjs";

const script = fileURLToPath(new URL("./commit-subject.mjs", import.meta.url));

void test("type(scope): description subjects pass", () => {
  for (const subject of [
    "feat(pi-git): retire worktrees once their pull requests have merged",
    "docs: update weekly changelogs",
    "fix(paseo/pi-provider)!: drop the old context row",
    "feat!: rename every command",
    "feat(pi-todo,pi-work): share the wake host",
    "feat(orchestrator, execute-roadmap): plan in steps",
    "chore(deps): bump oxlint",
    "fixup! feat(pi-git): add worktrees",
    "Merge branch 'main' into feature",
    'Revert "feat(pi-git): add worktrees"',
  ]) {
    assert.equal(subjectProblem(subject), undefined, subject);
  }
});

void test("subjects without a known lowercase type are rejected with the reason", () => {
  assert.match(subjectProblem("Add worktrees"), /Start the subject with a type/);
  assert.match(subjectProblem("Mark the roadmap done: step 6 landed"), /Start the subject/);
  assert.match(subjectProblem("fixup! Add worktrees"), /Start the subject/);
  assert.match(subjectProblem("Feat: add worktrees"), /type in lowercase/);
  assert.match(subjectProblem("feat:add worktrees"), /one space after the colon/);
  assert.match(subjectProblem("feat(pi-git):  add worktrees"), /one space after the colon/);
  assert.match(subjectProblem("feat(Pi Git): add worktrees"), /scope in lowercase/);
  assert.match(subjectProblem("wip: add worktrees"), /"wip" is not a commit type/);
  assert.match(subjectProblem("feat: "), /one space after the colon|Start the subject/);
  assert.match(subjectProblem(""), /empty/);
});

void test("messageSubject skips Git's comment lines and leading blank lines", () => {
  assert.equal(messageSubject("\n# Please enter\nfeat: x\n\nbody\n"), "feat: x");
  assert.equal(messageSubject("# only comments\n"), "");
});

void test("as a commit-msg hook it exits 1 with the rules, or 0", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "commit-subject-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "COMMIT_EDITMSG");
  const run = (message) => {
    writeFileSync(file, message);
    return spawnSync(process.execPath, [script, file], { encoding: "utf8" });
  };
  const bad = run("Add worktrees\n");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /type\(scope\): description/);
  assert.match(bad.stderr, /refactor/);
  assert.equal(run("feat(pi-git): add worktrees\n\nBody.\n").status, 0);
});

void test("--base checks every non-merge commit on the branch", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "commit-subject-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "pipe" });
  const commit = (message) => git("commit", "-q", "--allow-empty", "-m", message);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  commit("Old subjects on main are not checked");
  git("checkout", "-q", "-b", "work");
  commit("feat(pi-git): add worktrees");
  const run = () =>
    spawnSync(process.execPath, [script, "--base", "main"], { cwd: dir, encoding: "utf8" });

  const good = run();
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /1 commit subject follows/);

  commit("Add worktrees");
  const bad = run();
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /✘ \w+ Add worktrees/);
  assert.doesNotMatch(bad.stderr, /feat\(pi-git\): add worktrees\n/);
  assert.match(bad.stderr, /git rebase -i/);
});
