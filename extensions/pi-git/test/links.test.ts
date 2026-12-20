import { describe, expect, it } from "vitest";
import { prLinks, prLinkState, worktreeLinks, worktreeLinkState } from "#src/links";
import type { PrStatus } from "#worktrees/prs";
import type { GitSnapshotPr, GitSnapshotWorktree } from "#src/snapshot";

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
    [
      "a merged worktree kept for its work",
      worktree({ ...status({ dirty: true }), retire: { pr: 12, kept: "uncommitted changes" } }),
      "merged; kept: uncommitted changes",
    ],
    [
      "a merged worktree kept for more, bounded",
      worktree({ retire: { pr: 12, kept: "uncommitted changes and 3 commits on no branch" } }),
      "merged; kept: uncommitted changes and 3…",
    ],
    ["a merged worktree on its way out", worktree({ retire: { pr: 12 } }), "clean"],
    ["a retired worktree", worktree({ state: "removed", retire: { pr: 12 } }), "removed"],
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

const pr = (patch: Partial<GitSnapshotPr> = {}): GitSnapshotPr => ({
  key: "github.com/acme/api#12",
  host: "github.com",
  owner: "acme",
  repo: "api",
  number: 12,
  url: "https://github.com/acme/api/pull/12",
  origin: "created",
  calls: [],
  createdAt: 1,
  updatedAt: 1,
  ...patch,
});
const seen = (facts: Partial<PrStatus>): PrStatus => ({ observedAt: 1, source: "gh", ...facts });
const checks = (passed: number, failed: number, pending: number) => ({ passed, failed, pending });

describe("prLinkState", () => {
  it.each<[string, PrStatus | undefined, boolean, string | undefined]>([
    ["nothing seen", undefined, false, undefined],
    ["only a head branch", seen({ headRef: "x" }), false, undefined],
    ["open", seen({ state: "open" }), false, "open"],
    [
      "merged, whatever else it held",
      seen({ state: "merged", checks: checks(0, 2, 0) }),
      true,
      "merged",
    ],
    ["closed", seen({ state: "closed", draft: true }), false, "closed"],
    [
      "a failing check before conflicts and a review",
      seen({
        state: "open",
        checks: checks(1, 1, 1),
        mergeable: false,
        review: "changes_requested",
      }),
      false,
      "checks failing",
    ],
    [
      "conflicts before a requested change",
      seen({ state: "open", mergeable: false, review: "changes_requested" }),
      false,
      "conflicts",
    ],
    [
      "a requested change before running checks",
      seen({ state: "open", review: "changes_requested", checks: checks(0, 0, 2) }),
      false,
      "changes requested",
    ],
    [
      "running checks before draft",
      seen({ state: "open", draft: true, checks: checks(1, 0, 1) }),
      false,
      "checks running",
    ],
    ["a draft before a review request", seen({ state: "open", draft: true }), true, "draft"],
    [
      "a review request before approval",
      seen({ state: "open", review: "approved", checks: checks(2, 0, 0) }),
      true,
      "review requested",
    ],
    [
      "approved",
      seen({ state: "open", review: "approved", checks: checks(2, 0, 0) }),
      false,
      "approved",
    ],
    [
      "a required review before passed checks",
      seen({ state: "open", review: "review_required", checks: checks(2, 0, 0) }),
      false,
      "review required",
    ],
    [
      "passed checks",
      seen({ state: "open", review: "none", checks: checks(2, 0, 0) }),
      false,
      "checks passed",
    ],
    ["no checks reported", seen({ state: "open", checks: checks(0, 0, 0) }), false, "open"],
  ])("%s", (_name, status, requested, expected) => {
    expect(prLinkState(status, requested)).toBe(expected);
  });
});

describe("prLinks", () => {
  const link = (agent: string, state?: string) => ({
    agent,
    kind: "pr",
    id: "github.com/acme/api#12",
    label: "PR #12",
    url: "https://github.com/acme/api/pull/12",
    ...(state ? { state } : {}),
  });

  it("links the agent that recorded it and every agent bound to a joined worktree, once each", () => {
    const joined = worktree({
      createdBy: "agent-0",
      agents: ["agent-1", "agent-2"],
      prs: ["github.com/acme/api#12"],
    });
    const other = worktree({ path: "/w/s/other/api", agents: ["agent-9"] });
    expect(
      prLinks({
        worktrees: [joined, other],
        prs: [pr({ createdBy: "agent-1", status: seen({ state: "open" }) })],
      }),
    ).toEqual([link("agent-1", "open"), link("agent-0", "open"), link("agent-2", "open")]);
  });

  it("links one joined to no worktree for its author only, with no state until one is seen", () => {
    expect(prLinks({ worktrees: [], prs: [pr({ createdBy: "agent-1" })] })).toEqual([
      link("agent-1"),
    ]);
  });

  it("is nobody's link when the main session recorded it and no worktree joins it", () => {
    expect(prLinks({ worktrees: [worktree()], prs: [pr()] })).toEqual([]);
  });

  it("says when the user was asked to review it, and leaves out a URL that is not https", () => {
    const [found] = prLinks(
      {
        worktrees: [],
        prs: [
          pr({ createdBy: "agent-1", url: "http://github.com/x", status: seen({ state: "open" }) }),
        ],
      },
      (key) => key === "github.com/acme/api#12",
    );
    expect(found).toEqual({
      agent: "agent-1",
      kind: "pr",
      id: "github.com/acme/api#12",
      label: "PR #12",
      state: "review requested",
    });
  });
});
