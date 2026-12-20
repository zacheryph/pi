import { existsSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { fixture } from "./test-repository.ts";
import { judgeSession } from "./worktrees.ts";

let directory: string;
let repository: ReturnType<typeof fixture>;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "homebase-"));
  repository = fixture(directory);
});
afterEach(() => rm(directory, { recursive: true, force: true }));

/** Why each of the session's worktrees stays, in order; null for one that goes. */
const kept = async (file: string) =>
  (await judgeSession(file, repository.gh)).map((each) => each.kept ?? null);

it("lets a worktree go whose pull request merged after the session stopped", async () => {
  const { root, repo, git, worktree, merged, session } = repository;
  const done = worktree("feat/done");
  const [judged] = await judgeSession(session([done, merged(1, "feat/done")]), repository.gh);
  expect(judged).toMatchObject({ path: done.path });
  expect(judged!.kept).toBeUndefined();

  await judged!.remove();
  expect(existsSync(done.path)).toBe(false);
  expect(git(repo, "branch", "--list", "feat/done")).toContain("feat/done");
  // The session's directory goes with its last worktree, the root does not.
  expect(existsSync(dirname(dirname(done.path)))).toBe(false);
  expect(existsSync(join(root, "worktrees"))).toBe(true);
});

it("keeps what pi-git keeps: an open pull request stacked on the merged one", async () => {
  const { github, worktree, pullRequest, merged, session } = repository;
  const work = worktree("feat/a", { agents: ["agent-7"] });
  const stacked = pullRequest(2, "feat/a-2", { createdBy: "agent-7" });
  github.set(stacked.url, { state: "OPEN", headRefName: "feat/a-2" });
  const file = session([work, merged(1, "feat/a"), stacked]);
  expect(await kept(file)).toEqual(["not merged"]);
  github.set(stacked.url, { state: "MERGED", headRefName: "feat/a-2" });
  expect(await kept(file)).toEqual([null]);
});

it("keeps one whose pull request merged in another repository", async () => {
  const { github, asked, worktree, pullRequest, session } = repository;
  const other = pullRequest(1, "feat/a", { name: "fork" });
  github.set(other.url, { state: "MERGED", headRefName: "feat/a" });
  expect(await kept(session([worktree("feat/a"), other]))).toEqual(["not merged"]);
  expect(asked).toEqual([]);
});

it("keeps one outside the worktree root pi-git recorded", async () => {
  const { root, worktree, merged, session } = repository;
  const file = session([worktree("feat/a"), merged(1, "feat/a")], { root: join(root, "other") });
  expect(await kept(file)).toEqual(["outside pi-git's directory"]);
});

it("keeps every one when pi-git is set to, or never recorded its settings", async () => {
  const { asked, worktree, merged, session } = repository;
  const records = [worktree("feat/a"), merged(1, "feat/a")];
  expect(await kept(session(records, { retire: false }))).toEqual(["pi-git is set to keep them"]);
  const unknown = session(records, null);
  expect(await kept(unknown)).toEqual(["saved before pi-git recorded its settings"]);
  const [judged] = await judgeSession(unknown, repository.gh);
  await expect(judged!.remove()).rejects.toThrow(/is kept/);
  expect(asked).toEqual([]);
});

it("keeps one with uncommitted work, and refuses when some appears later", async () => {
  const { worktree, merged, session } = repository;
  const work = worktree("feat/a");
  const file = session([work, merged(1, "feat/a")]);
  const [judged] = await judgeSession(file, repository.gh);
  writeFileSync(join(work.path, "notes.txt"), "keep me");
  expect(await kept(file)).toEqual(["uncommitted changes"]);
  await expect(judged!.remove()).rejects.toThrow(/uncommitted changes/);
  expect(existsSync(join(work.path, "notes.txt"))).toBe(true);
});

it("keeps one when GitHub does not answer, and asks only about what may have changed", async () => {
  const { github, asked, worktree, pullRequest, merged, session } = repository;
  const settled = pullRequest(1, "feat/a", {
    status: { state: "merged", headRef: "feat/a", observedAt: 1, source: "gh" },
  });
  expect(await kept(session([worktree("feat/a"), settled]))).toEqual([null]);
  expect(asked).toEqual([]);
  const open = merged(2, "feat/b");
  github.clear();
  expect(await kept(session([worktree("feat/b"), open]))).toEqual(["GitHub could not be asked"]);
  expect(asked).toEqual([open.url]);
});

it("passes over worktrees that were removed or are no longer on disk", async () => {
  const { worktree, session } = repository;
  const removed = worktree("feat/a", { state: "removed" });
  const gone = worktree("feat/b");
  rmSync(gone.path, { recursive: true });
  expect(await kept(session([removed, gone]))).toEqual([]);
});
