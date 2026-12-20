import { describe, expect, it } from "vitest";
import { dueToRetire, retiringPr, type RetirePr, type RetireWorktree } from "#src/retire";

describe("which worktrees are due to retire", () => {
  const worktree = (branch: string, agents: string[] = []): RetireWorktree => ({
    path: `/w/${branch}`,
    repo: "/src/api",
    branch,
    agents,
    state: "active",
  });
  const pr = (
    number: number,
    state: "open" | "merged" | "closed",
    headRef?: string,
    createdBy?: string,
  ): RetirePr => ({
    key: `github.com/acme/api#${number}`,
    host: "github.com",
    owner: "acme",
    repo: "api",
    number,
    origin: createdBy ? "created" : "referenced",
    ...(createdBy ? { createdBy } : {}),
    status: { state, ...(headRef ? { headRef } : {}) },
  });
  const repositories = new Map([["/src/api", { host: "github.com", owner: "acme", repo: "api" }]]);

  it("needs every joined pull request settled and a merged one on the worktree's own branch", () => {
    const w = worktree("feat/a");
    expect(retiringPr(w, [pr(1, "merged", "feat/a")])?.number).toBe(1);
    expect(retiringPr(w, [pr(1, "closed", "feat/a"), pr(2, "merged", "feat/a")])?.number).toBe(2);
    expect(retiringPr(w, [pr(1, "merged", "feat/a"), pr(2, "open", "feat/a-2")])).toBeUndefined();
    expect(retiringPr(w, [pr(1, "closed", "feat/a")])).toBeUndefined();
    expect(retiringPr(w, [])).toBeUndefined();
    // A merged pull request whose head is another branch, or not known, is not this one's work.
    expect(retiringPr(w, [pr(1, "merged", "feat/b")])).toBeUndefined();
    expect(retiringPr(w, [pr(1, "merged")])).toBeUndefined();
    expect(retiringPr({ ...w, state: "removed" }, [pr(1, "merged", "feat/a")])).toBeUndefined();
  });

  it("never retires the worktrees a merged pull request is joined to only through its author", () => {
    const a = worktree("feat/a", ["agent-7"]);
    const b = worktree("feat/b", ["agent-7"]);
    // Joined to both worktrees of agent-7 through its author, since no worktree is on its head.
    const due = dueToRetire([a, b], [pr(3, "merged", "feat/c", "agent-7")], repositories, "/w");
    expect(due.size).toBe(0);
    // Its own branch's pull request merged too: only that worktree goes.
    const both = dueToRetire(
      [a, b],
      [pr(3, "merged", "feat/c", "agent-7"), pr(4, "merged", "feat/a")],
      repositories,
      "/w",
    );
    expect([...both.keys()]).toEqual(["/w/feat/a"]);
    // An open one joined through its author holds both.
    const held = dueToRetire(
      [a, b],
      [pr(3, "open", "feat/c", "agent-7"), pr(4, "merged", "feat/a")],
      repositories,
      "/w",
    );
    expect(held.size).toBe(0);
  });

  it("never retires one outside the worktree root", () => {
    const merged = [pr(1, "merged", "feat/a")];
    expect(dueToRetire([worktree("feat/a")], merged, repositories, "/w").size).toBe(1);
    expect(dueToRetire([worktree("feat/a")], merged, repositories, "/elsewhere").size).toBe(0);
  });
});
