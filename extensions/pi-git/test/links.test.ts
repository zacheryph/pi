import { describe, expect, it } from "vitest";
import { worktreeLinks, worktreeLinkState } from "#src/links";
import type { GitSnapshotWorktree } from "#src/snapshot";

const worktree = (patch: Partial<GitSnapshotWorktree> = {}): GitSnapshotWorktree => ({
  path: "/w/s/auth/api",
  repo: "/src/api",
  branch: "auth",
  base: { ref: "main", sha: "a".repeat(40) },
  agents: ["agent-1"],
  state: "active",
  createdAt: 1,
  updatedAt: 1,
  status: { dirty: false, detached: 0, unpushed: 0, merged: false },
  ...patch,
});
const status = (patch: Partial<NonNullable<GitSnapshotWorktree["status"]>>) => ({
  status: { dirty: false, detached: 0, unpushed: 0, merged: false, ...patch },
});

describe("worktreeLinkState", () => {
  it.each([
    ["a clean worktree", worktree(), "clean"],
    ["uncommitted changes", worktree(status({ dirty: true })), "uncommitted changes"],
    ["unpushed commits", worktree(status({ unpushed: 2 })), "2 unpushed"],
    ["a merged branch", worktree(status({ merged: true })), "merged"],
    [
      "everything at once, bounded",
      worktree(status({ dirty: true, detached: 3, unpushed: 12, merged: true })),
      "uncommitted changes, 3 detached, 12 unp…",
    ],
    ["a removed worktree", worktree({ state: "removed" }), "removed"],
    ["a missing worktree", worktree({ state: "missing" }), "missing"],
    ["a failed measure", worktree({ status: undefined, error: "boom" }), "status unknown"],
    ["an unmeasured worktree", worktree({ status: undefined }), undefined],
  ])("%s", (_name, value, expected) => {
    expect(worktreeLinkState(value)).toBe(expected);
  });
});

describe("worktreeLinks", () => {
  it("links each agent once, its creator first", () => {
    expect(
      worktreeLinks([worktree({ createdBy: "agent-0", agents: ["agent-0", "agent-1"] })]),
    ).toEqual([
      { agent: "agent-0", kind: "worktree", id: "/w/s/auth/api", label: "auth", state: "clean" },
      { agent: "agent-1", kind: "worktree", id: "/w/s/auth/api", label: "auth", state: "clean" },
    ]);
  });

  it("skips unmeasured worktrees, worktrees without agents and paths too long to be an id", () => {
    expect(
      worktreeLinks([
        worktree({ status: undefined }),
        worktree({ agents: [] }),
        worktree({ path: `/${"x".repeat(600)}` }),
      ]),
    ).toEqual([]);
  });

  it("names the repository only while another live one shares the branch directory", () => {
    const api = worktree({ workspacePath: "/w/s/auth" });
    const web = worktree({ path: "/w/s/auth/web", repo: "/src/web", workspacePath: "/w/s/auth" });
    expect(worktreeLinks([api, web]).map((link) => link.label)).toEqual([
      "api @ auth",
      "web @ auth",
    ]);
    expect(worktreeLinks([api, { ...web, state: "removed" }]).map((link) => link.label)).toEqual([
      "auth",
      "web @ auth",
    ]);
  });
});
