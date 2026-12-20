import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { worktreeStatus } from "#worktrees/git";
import {
  agentCwd,
  branchDir,
  branchSlug,
  describeStatus,
  createWorktree,
  findWorktrees,
  worktreePath,
} from "#src/worktrees";
import { atRisk, isLive, removeWorktree, within } from "#worktrees/remove";
import { addRemote, commit, run, sandbox, type Sandbox } from "#test/support/repos";

let box: Sandbox;
beforeEach(() => {
  box = sandbox(onTestFinished);
});

const create = (options: {
  repo?: string;
  branch: string;
  base?: string;
  session?: string;
  cwd?: string;
}) =>
  createWorktree({
    cwd: options.cwd ?? box.dir,
    root: box.root,
    repo: options.repo,
    branch: options.branch,
    base: options.base,
    session: options.session ?? "s1",
    now: 1_000,
  });

const branches = (repo: string) =>
  run(repo, "branch", "--format=%(refname:short)").trim().split("\n");

describe("paths", () => {
  it("names a worktree <session>/<branch slug>/<repo>", () => {
    expect(branchSlug("feat/login/v2")).toBe("feat-login-v2");
    expect(branchDir("/root", "s1", "feat/login")).toBe("/root/s1/feat-login");
    expect(worktreePath("/root", "s1", "feat/login", "api")).toBe("/root/s1/feat-login/api");
  });

  it("runs an agent in the worktree, or in its branch directory once another repository shares it", () => {
    const api = { path: "/r/s1/auth/api", state: "active" as const, workspacePath: "/r/s1/auth" };
    const web = { path: "/r/s1/auth/web", state: "active" as const, workspacePath: "/r/s1/auth" };
    const other = { path: "/r/s1/fix/api", state: "active" as const, workspacePath: "/r/s1/fix" };
    expect(agentCwd(api, [api, other])).toBe("/r/s1/auth/api");
    expect(agentCwd(api, [api, web])).toBe("/r/s1/auth");
    expect(agentCwd(api, [api, { ...web, state: "removed" as const }])).toBe("/r/s1/auth/api");
    // Records from before the layout: a named workspace keeps its directory, a lone worktree its path.
    expect(agentCwd({ ...api, workspace: "auth" }, [api])).toBe("/r/s1/auth");
    expect(agentCwd({ path: "/r/api/fix", state: "active" }, [])).toBe("/r/api/fix");
  });

  it("tells whether a path is inside another", () => {
    expect(within("/a/b", "/a/b")).toBe(true);
    expect(within("/a/b", "/a/b/c")).toBe(true);
    expect(within("/a/b", "/a/bc")).toBe(false);
    expect(within("/a/b", "/a")).toBe(false);
    expect(within("/a/b", "/a/b/..c")).toBe(true);
  });
});

describe("createWorktree", () => {
  it("creates a new branch from the repository's HEAD", async () => {
    const head = run(box.api, "rev-parse", "HEAD").trim();
    const record = await create({ repo: "src/api", branch: "feat/login" });
    expect(record).toEqual({
      v: 1,
      kind: "worktree",
      path: join(box.root, "s1", "feat-login", "api"),
      repo: box.api,
      branch: "feat/login",
      base: { ref: "main", sha: head },
      workspacePath: join(box.root, "s1", "feat-login"),
      agents: [],
      state: "active",
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    expect(run(record.path, "branch", "--show-current").trim()).toBe("feat/login");
    expect(branches(box.api)).toContain("feat/login");
  });

  it("defaults to the repository the session is in, even from a subdirectory", async () => {
    mkdirSync(join(box.api, "lib"));
    const record = await create({ cwd: join(box.api, "lib"), branch: "fix" });
    expect(record.repo).toBe(box.api);
  });

  it("resolves a linked worktree to its main repository", async () => {
    const first = await create({ repo: "src/api", branch: "one" });
    const second = await create({ cwd: first.path, branch: "two" });
    expect(second.repo).toBe(box.api);
    expect(second.path).toBe(join(box.root, "s1", "two", "api"));
  });

  it("checks out an existing branch as it is, protecting only later work", async () => {
    run(box.api, "branch", "existing");
    run(box.api, "checkout", "-q", "existing");
    const tip = commit(box.api, "a.txt", "a");
    run(box.api, "checkout", "-q", "main");
    const record = await create({ repo: "src/api", branch: "existing" });
    expect(record.base).toEqual({ ref: "main", sha: tip });
    expect(run(record.path, "rev-parse", "HEAD").trim()).toBe(tip);
  });

  it("starts a new branch from base", async () => {
    const first = run(box.api, "rev-parse", "HEAD").trim();
    commit(box.api, "b.txt", "b");
    const record = await create({ repo: "src/api", branch: "from-old", base: first });
    expect(record.base).toEqual({ ref: first, sha: first });
    expect(run(record.path, "rev-parse", "HEAD").trim()).toBe(first);
  });

  it("checks out a branch that exists on exactly one remote", async () => {
    addRemote(box.api, box.dir);
    run(box.api, "checkout", "-q", "-b", "shared");
    const tip = commit(box.api, "s.txt", "s");
    run(box.api, "push", "-q", "origin", "shared");
    run(box.api, "checkout", "-q", "main");
    run(box.api, "branch", "-D", "shared");
    const record = await create({ repo: "src/api", branch: "shared" });
    expect(run(record.path, "rev-parse", "HEAD").trim()).toBe(tip);
  });

  it("refuses base for a branch that already exists", async () => {
    run(box.api, "branch", "taken");
    await expect(create({ repo: "src/api", branch: "taken", base: "main" })).rejects.toThrow(
      /already exists; omit base/,
    );
  });

  it("refuses a base that names no commit, an invalid branch, and a non-repository", async () => {
    await expect(create({ repo: "src/api", branch: "x", base: "nope" })).rejects.toThrow(
      /names no commit/,
    );
    await expect(create({ repo: "src/api", branch: "bad..name" })).rejects.toThrow(
      /not a valid branch name/,
    );
    await expect(create({ repo: ".", branch: "x" })).rejects.toThrow(/not inside a git repository/);
  });

  it("refuses a branch already checked out elsewhere and leaves no empty directory", async () => {
    await expect(create({ repo: "src/api", branch: "main" })).rejects.toThrow();
    expect(existsSync(join(box.root, "s1"))).toBe(false);
  });

  it("puts several repositories on one branch side by side in the branch directory", async () => {
    const api = await create({ repo: "src/api", branch: "feat/auth" });
    const web = await create({ repo: "src/web", branch: "feat/auth" });
    expect(api.path).toBe(join(box.root, "s1", "feat-auth", "api"));
    expect(web.path).toBe(join(box.root, "s1", "feat-auth", "web"));
    expect(api.workspacePath).toBe(join(box.root, "s1", "feat-auth"));
    expect(web.workspacePath).toBe(join(box.root, "s1", "feat-auth"));
    expect(api.workspace).toBeUndefined();
    expect(run(web.path, "branch", "--show-current").trim()).toBe("feat/auth");
  });

  it("gives several branches of one repository their own directories", async () => {
    const one = await create({ repo: "src/api", branch: "one" });
    const two = await create({ repo: "src/api", branch: "two" });
    expect(one.path).toBe(join(box.root, "s1", "one", "api"));
    expect(two.path).toBe(join(box.root, "s1", "two", "api"));
  });

  it("keeps each main session's worktrees in its own directory", async () => {
    const mine = await create({ repo: "src/api", branch: "a", session: "s1" });
    const theirs = await create({ repo: "src/web", branch: "a", session: "s2" });
    expect(mine.path).toBe(join(box.root, "s1", "a", "api"));
    expect(theirs.path).toBe(join(box.root, "s2", "a", "web"));
  });

  it("refuses a second worktree of a repository on the same branch, and a session id that is no directory name", async () => {
    await create({ repo: "src/api", branch: "one" });
    run(box.api, "branch", "spare");
    await expect(create({ repo: "src/api", branch: "one" })).rejects.toThrow(
      /branch "one" already has a worktree of api/,
    );
    await expect(
      create({ repo: "src/api", branch: "spare", session: "../escape" }),
    ).rejects.toThrow(/cannot be a directory name/);
  });
});

describe("status", () => {
  it("counts uncommitted changes, commits on no remote, and merges into the base", async () => {
    const record = await create({ repo: "src/api", branch: "work" });
    expect(await worktreeStatus(record.path, record.base)).toEqual({
      dirty: false,
      detached: 0,
      unpushed: 0,
      merged: false,
    });

    writeFileSync(join(record.path, "new.txt"), "x");
    const dirty = await worktreeStatus(record.path, record.base);
    expect(dirty.dirty).toBe(true);
    expect(atRisk(dirty)).toBe("uncommitted changes");

    commit(record.path, "new.txt", "x");
    commit(record.path, "more.txt", "y");
    const status = await worktreeStatus(record.path, record.base);
    expect(status).toEqual({ dirty: false, detached: 0, unpushed: 2, merged: false });
    // The branch is kept on removal, so committed work is never at risk.
    expect(atRisk(status)).toBeUndefined();
    expect(describeStatus(status, "main")).toBe("2 commits on no remote");

    addRemote(box.api, box.dir);
    run(record.path, "push", "-q", "origin", "work");
    expect((await worktreeStatus(record.path, record.base)).unpushed).toBe(0);

    run(box.api, "merge", "-q", "--ff-only", "work");
    const merged = await worktreeStatus(record.path, record.base);
    expect(merged.merged).toBe(true);
    expect(describeStatus(merged, "main")).toBe("merged into main");
  });

  it("counts commits only a detached HEAD holds as at risk", async () => {
    const record = await create({ repo: "src/api", branch: "work" });
    run(record.path, "checkout", "-q", "--detach");
    commit(record.path, "loose.txt", "x");
    const status = await worktreeStatus(record.path, record.base);
    expect(status.detached).toBe(1);
    expect(atRisk(status)).toBe("1 commit on no branch");
  });

  it("without a base, counts every commit no remote has", async () => {
    const record = await create({ repo: "src/api", branch: "work" });
    expect((await worktreeStatus(record.path, {})).unpushed).toBe(1);
    expect(atRisk({ dirty: true, detached: 2, unpushed: 1, merged: false })).toBe(
      "uncommitted changes and 2 commits on no branch",
    );
    expect(describeStatus({ dirty: false, detached: 0, unpushed: 0, merged: false })).toBe("clean");
  });
});

describe("removeWorktree", () => {
  const remove = (record: Awaited<ReturnType<typeof create>>, force?: boolean) =>
    removeWorktree({
      path: record.path,
      repo: record.repo,
      base: record.base,
      root: box.root,
      force,
    });

  it("removes a clean worktree, keeps its branch, and drops empty directories", async () => {
    const record = await create({ repo: "src/api", branch: "done" });
    await remove(record);
    expect(existsSync(record.path)).toBe(false);
    expect(existsSync(join(box.root, "s1"))).toBe(false);
    expect(branches(box.api)).toContain("done");
  });

  it("refuses to lose uncommitted changes unless forced", async () => {
    const record = await create({ repo: "src/api", branch: "wip" });
    writeFileSync(join(record.path, "wip.txt"), "x");
    await expect(remove(record)).rejects.toThrow(
      /has uncommitted changes, which removing it would lose/,
    );
    expect(existsSync(record.path)).toBe(true);
    const status = await remove(record, true);
    expect(status?.dirty).toBe(true);
    expect(existsSync(record.path)).toBe(false);
    expect(branches(box.api)).toContain("wip");
  });

  it("counts untracked files even when the repository hides them from status", async () => {
    const record = await create({ repo: "src/api", branch: "hidden" });
    run(box.api, "config", "status.showUntrackedFiles", "no");
    writeFileSync(join(record.path, "important.txt"), "keep me");
    expect((await worktreeStatus(record.path, record.base)).dirty).toBe(true);
    await expect(remove(record)).rejects.toThrow(/has uncommitted changes/);
    expect(existsSync(join(record.path, "important.txt"))).toBe(true);
  });

  it("removes a worktree whose work is committed but unpushed, keeping it on the branch", async () => {
    const record = await create({ repo: "src/api", branch: "committed" });
    const tip = commit(record.path, "c.txt", "c");
    const status = await remove(record);
    expect(status?.unpushed).toBe(1);
    expect(run(box.api, "rev-parse", "committed").trim()).toBe(tip);
  });

  it("keeps a branch directory while another repository's worktree is in it", async () => {
    const api = await create({ repo: "src/api", branch: "ws" });
    const web = await create({ repo: "src/web", branch: "ws" });
    await remove(api);
    expect(existsSync(join(box.root, "s1", "ws"))).toBe(true);
    await remove(web);
    expect(existsSync(join(box.root, "s1"))).toBe(false);
  });

  describe("several branches of one repository", () => {
    // Every worktree of a repository is named after it (`<branch>/api`), and git names each one's
    // admin directory after the path's last part: `.git/worktrees/api`, then `api1`, and so on.
    const adminDirs = () => readdirSync(join(box.api, ".git", "worktrees")).toSorted();
    const branchOf = (path: string) => run(path, "branch", "--show-current").trim();

    it("keeps each worktree working, and the others when one is removed", async () => {
      const one = await create({ repo: "src/api", branch: "one" });
      const two = await create({ repo: "src/api", branch: "two" });
      expect(adminDirs()).toEqual(["api", "api1"]);

      // Both work on their own branch, and neither sees the other's changes.
      const oneTip = commit(one.path, "one.txt", "1");
      const twoTip = commit(two.path, "two.txt", "2");
      expect([branchOf(one.path), branchOf(two.path)]).toEqual(["one", "two"]);
      expect(existsSync(join(two.path, "one.txt"))).toBe(false);
      expect(run(box.api, "rev-parse", "one", "two").trim().split("\n")).toEqual([oneTip, twoTip]);
      expect(await worktreeStatus(one.path, one.base)).toMatchObject({ dirty: false, unpushed: 1 });
      expect(await worktreeStatus(two.path, two.base)).toMatchObject({ dirty: false, unpushed: 1 });

      // Removing the first leaves the second registered, on its branch and usable.
      writeFileSync(join(two.path, "wip.txt"), "uncommitted");
      await remove(one);
      expect(existsSync(one.path)).toBe(false);
      expect(adminDirs()).toEqual(["api1"]);
      expect(await isLive(two.path)).toBe(true);
      expect(branchOf(two.path)).toBe("two");
      expect(await worktreeStatus(two.path, two.base)).toMatchObject({ dirty: true, unpushed: 1 });
      expect(readFileSync(join(two.path, "wip.txt"), "utf8")).toBe("uncommitted");
      commit(two.path, "wip.txt", "committed");
      expect(run(box.api, "worktree", "list")).toContain(two.path);
      expect(branches(box.api)).toEqual(expect.arrayContaining(["one", "two"]));

      // A new worktree takes the freed admin name without disturbing the second.
      const three = await create({ repo: "src/api", branch: "three" });
      expect(adminDirs()).toEqual(["api", "api1"]);
      expect([branchOf(two.path), branchOf(three.path)]).toEqual(["two", "three"]);
      await remove(two);
      expect(await isLive(three.path)).toBe(true);
      expect(branchOf(three.path)).toBe("three");
    });

    it("prunes one deleted outside Pi without touching the other", async () => {
      const one = await create({ repo: "src/api", branch: "one" });
      const two = await create({ repo: "src/api", branch: "two" });
      rmSync(one.path, { recursive: true, force: true });
      expect(await isLive(one.path)).toBe(false);
      expect(await isLive(two.path)).toBe(true);
      await remove(one);
      expect(adminDirs()).toEqual(["api1"]);
      expect(await isLive(two.path)).toBe(true);
      expect(branchOf(two.path)).toBe("two");
      commit(two.path, "after.txt", "still works");
    });
  });

  it("removes a worktree in the layout older sessions used", async () => {
    const path = join(box.root, "api", "legacy");
    mkdirSync(join(box.root, "api"), { recursive: true });
    run(box.api, "worktree", "add", "-q", "-b", "legacy", path);
    const head = run(box.api, "rev-parse", "HEAD").trim();
    await removeWorktree({ path, repo: box.api, base: { ref: "main", sha: head }, root: box.root });
    expect(existsSync(join(box.root, "api"))).toBe(false);
    expect(branches(box.api)).toContain("legacy");
  });

  it("prunes a worktree deleted outside Pi", async () => {
    const record = await create({ repo: "src/api", branch: "gone" });
    rmSync(record.path, { recursive: true, force: true });
    expect(await isLive(record.path)).toBe(false);
    await remove(record);
    expect(run(box.api, "worktree", "list")).not.toContain(record.path);
  });
});

describe("findWorktrees", () => {
  it("finds worktrees under the root that the ledger does not name", async () => {
    const known = await create({ repo: "src/api", branch: "known" });
    const other = await create({ repo: "src/web", branch: "other", session: "s2" });
    // A worktree in the layout older sessions used, two levels deep.
    const legacy = join(box.root, "web", "legacy");
    mkdirSync(join(box.root, "web"), { recursive: true });
    run(box.web, "worktree", "add", "-q", "-b", "legacy", legacy);
    mkdirSync(join(box.root, "plain", "dir", "deeper"), { recursive: true });
    const found = await findWorktrees(box.root, new Set([known.path]));
    expect(found).toEqual(
      expect.arrayContaining([
        { path: other.path, repo: box.web, branch: "other" },
        { path: legacy, repo: box.web, branch: "legacy" },
      ]),
    );
    expect(found).toHaveLength(2);
    expect(await findWorktrees(join(box.dir, "missing"), new Set())).toEqual([]);
  });
});
