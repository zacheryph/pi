import { existsSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fixture } from "./test-repository.ts";
import { isWorktree, recordedWorktrees, removeWorktree, whyKept } from "./worktrees.ts";

let directory: string;
let repository: ReturnType<typeof fixture>;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "homebase-"));
  repository = fixture(directory);
});
afterEach(() => rm(directory, { recursive: true, force: true }));

describe("recorded worktrees", () => {
  it("takes the last record of each path and skips what is not a worktree", async () => {
    const file = repository.session([
      { path: "/w/one", branch: "one" },
      { path: "/w/two", branch: "two" },
      { path: "/w/one", branch: "one", state: "removed" },
    ]);
    expect(await recordedWorktrees(file)).toEqual([{ path: "/w/two", branch: "two" }]);
  });

  it("has none without a session file", async () => {
    expect(await recordedWorktrees(join(directory, "none.jsonl"))).toEqual([]);
  });
});

describe("why a worktree stays", () => {
  it("does not when its pull request merged and nothing is uncommitted", async () => {
    const { exec, worktree, merged } = repository;
    const done = worktree("feat/done");
    merged("feat/done", done.head);
    expect(await whyKept(done, exec)).toBeUndefined();
  });

  it("does not when it is behind what merged", async () => {
    const { exec, git, commit, worktree, merged } = repository;
    const done = worktree("done");
    const last = commit(done.path, "more");
    git(done.path, "reset", "--quiet", "--hard", "HEAD~1");
    merged("done", last);
    expect(await whyKept(done, exec)).toBeUndefined();
  });

  it("is uncommitted or untracked work", async () => {
    const { exec, git, worktree, merged } = repository;
    const done = worktree("done");
    merged("done", done.head);
    git(done.path, "config", "status.showUntrackedFiles", "no");
    writeFileSync(join(done.path, "notes.txt"), "keep me");
    expect(await whyKept(done, exec)).toBe("uncommitted changes");
  });

  it("is a commit made after the merge", async () => {
    const { exec, commit, worktree, merged } = repository;
    const done = worktree("done");
    merged("done", done.head);
    commit(done.path, "later");
    expect(await whyKept(done, exec)).toBe("commits that did not merge");
  });

  it("is a merged pull request of another branch with the same name", async () => {
    const { exec, worktree, merged } = repository;
    const done = worktree("patch-1");
    merged("patch-1", "1".repeat(40));
    expect(await whyKept(done, exec)).toBe("commits that did not merge");
  });

  it("is a pull request that is open, closed or missing", async () => {
    const { exec, pullRequests, worktree } = repository;
    const work = worktree("work");
    expect(await whyKept(work, exec)).toBe("not merged");
    const pr = { headRefOid: work.head, baseRefName: "main" };
    pullRequests.set("work", [{ ...pr, state: "CLOSED" }]);
    expect(await whyKept(work, exec)).toBe("not merged");
    pullRequests.set("work", [
      { ...pr, state: "MERGED" },
      { ...pr, state: "OPEN" },
    ]);
    expect(await whyKept(work, exec)).toBe("not merged");
  });

  it("is another branch, or none", async () => {
    const { exec, git, worktree, merged } = repository;
    const done = worktree("done");
    merged("done", done.head);
    git(done.path, "checkout", "--quiet", "--detach");
    expect(await whyKept(done, exec)).toBe("not on its own branch");
    git(done.path, "checkout", "--quiet", "-b", "next");
    expect(await whyKept(done, exec)).toBe("not on its own branch");
  });

  it("is GitHub not answering", async () => {
    const { exec, worktree } = repository;
    const done = worktree("done");
    const offline: typeof exec = (cwd, program, args) =>
      program === "gh" ? Promise.reject(new Error("offline")) : exec(cwd, program, args);
    expect(await whyKept(done, offline)).toBe("GitHub could not be asked");
  });
});

describe("removing a worktree", () => {
  it("keeps the branch and removes the directories left empty", async () => {
    const { root, repo, git, worktree } = repository;
    const one = worktree("one");
    const two = worktree("two");
    await removeWorktree(one.path);
    expect(existsSync(dirname(one.path))).toBe(false);
    expect(existsSync(two.path)).toBe(true);
    expect(git(repo, "rev-parse", "one")).toBe(one.head);
    await removeWorktree(two.path);
    expect(existsSync(dirname(dirname(two.path)))).toBe(false);
    expect(existsSync(join(root, "worktrees"))).toBe(true);
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it("is refused when something changed meanwhile", async () => {
    const { worktree } = repository;
    const { path } = worktree("one");
    writeFileSync(join(path, "notes.txt"), "keep me");
    await expect(removeWorktree(path)).rejects.toThrow(/untracked/);
    expect(existsSync(join(path, "notes.txt"))).toBe(true);
  });

  it("never touches a repository, a directory inside one, or a path that is gone", async () => {
    const { repo, worktree } = repository;
    const { path } = worktree("one");
    await removeWorktree(repo);
    expect(existsSync(repo)).toBe(true);
    expect(await isWorktree(repo)).toBe(false);
    rmSync(path, { recursive: true });
    expect(await isWorktree(path)).toBe(false);
    await removeWorktree(path);
  });
});
