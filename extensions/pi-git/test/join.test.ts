import { describe, expect, it } from "vitest";
import { boundAgents, joinedWorktrees, joinPrs, type JoinPr, type JoinWorktree } from "#src/join";
import { mergePr, prKey, type PrRecord } from "#src/prs";

const worktree = (branch: string, patch: Partial<JoinWorktree> = {}): JoinWorktree => ({
  path: `/w/s/${branch}/api`,
  repo: "/src/api",
  branch,
  agents: [],
  ...patch,
});

const pr = (number: number, patch: Partial<PrRecord> = {}, headRef?: string): PrRecord => {
  const ref = { host: "github.com", owner: "acme", repo: "api", number };
  return {
    v: 1,
    kind: "pr",
    key: prKey(ref),
    ...ref,
    url: `https://github.com/acme/api/pull/${number}`,
    origin: "created",
    calls: [],
    createdAt: 1,
    updatedAt: 1,
    ...(headRef ? { status: { headRef, observedAt: 1, source: "gh" } } : {}),
    ...patch,
  };
};

const repositories = new Map([
  ["/src/api", { host: "github.com", owner: "acme", repo: "api" }],
  ["/src/web", { host: "github.com", owner: "acme", repo: "web" }],
]);

const paths = (pr: JoinPr, worktrees: JoinWorktree[], known = repositories) =>
  joinedWorktrees(pr, worktrees, known).map((w) => w.path);

describe("joinedWorktrees", () => {
  it("joins a pull request to the worktree on its head branch", () => {
    const login = worktree("feat/login", { agents: ["agent-2"] });
    const other = worktree("feat/other", { agents: ["agent-1"] });
    expect(paths(pr(1, { createdBy: "agent-1" }, "feat/login"), [login, other])).toEqual([
      login.path,
    ]);
  });

  it("joins one with no known head to every worktree of its repository bound to its author", () => {
    const ran = worktree("feat/a", { agents: ["agent-1"] });
    const made = worktree("feat/b", { createdBy: "agent-1" });
    const elsewhere = worktree("feat/c", { agents: ["agent-2"] });
    const web = worktree("feat/d", { repo: "/src/web", agents: ["agent-1"] });
    expect(paths(pr(1, { createdBy: "agent-1" }), [ran, made, elsewhere, web])).toEqual([
      ran.path,
      made.path,
    ]);
  });

  it("falls back to its author's worktrees when no worktree is on its head branch", () => {
    // A stacked pull request the agent opened from a branch it made inside its worktree.
    const login = worktree("feat/login", { agents: ["agent-1"] });
    expect(paths(pr(2, { createdBy: "agent-1" }, "feat/login-part-2"), [login])).toEqual([
      login.path,
    ]);
  });

  it("joins an agent's pull request to both its worktrees of one repository", () => {
    const first = worktree("port/1", { agents: ["agent-1"] });
    const second = worktree("port/2", { agents: ["agent-1"] });
    expect(paths(pr(3, { createdBy: "agent-1" }, "port/3"), [first, second])).toEqual([
      first.path,
      second.path,
    ]);
    // Its head branch picks one.
    expect(paths(pr(4, { createdBy: "agent-1" }, "port/2"), [first, second])).toEqual([
      second.path,
    ]);
  });

  it("joins an adopted record as it joins its own", () => {
    const login = worktree("feat/login", { agents: ["agent-1"] });
    const child = pr(5, { createdBy: "agent-1", updatedAt: 2 });
    const adopted = mergePr(pr(5, { origin: "referenced" }, "feat/login"), child);
    expect(adopted.via).toBe("adopt");
    expect(paths(adopted, [login])).toEqual([login.path]);
    // First seen in the child: adopted as it is.
    const handedUp: PrRecord = { ...child, via: "adopt" };
    expect(paths(handedUp, [login])).toEqual([login.path]);
  });

  it("matches the repository's identity without case", () => {
    const login = worktree("feat/login");
    const known = new Map([["/src/api", { host: "GitHub.com", owner: "Acme", repo: "API" }]]);
    expect(paths(pr(6, {}, "feat/login"), [login], known)).toEqual([login.path]);
  });

  it.each<[string, JoinPr, JoinWorktree[], typeof repositories?]>([
    [
      "another repository's worktree",
      pr(1, {}, "feat/x"),
      [worktree("feat/x", { repo: "/src/web" })],
    ],
    [
      "a worktree whose repository has no known identity",
      pr(1, {}, "feat/x"),
      [worktree("feat/x", { repo: "/src/unknown" })],
    ],
    [
      "a same-named repository of another owner",
      pr(1, {}, "feat/x"),
      [worktree("feat/x")],
      new Map([["/src/api", { host: "github.com", owner: "fork", repo: "api" }]]),
    ],
    [
      "a pull request its author only looked at",
      pr(1, { createdBy: "agent-1", origin: "referenced" }),
      [worktree("feat/x", { agents: ["agent-1"] })],
    ],
    [
      "a pull request the main session opened",
      pr(1),
      [worktree("feat/x", { agents: ["agent-1"] })],
    ],
    [
      "an author bound to no worktree",
      pr(1, { createdBy: "agent-9" }, "feat/y"),
      [worktree("feat/x", { agents: ["agent-1"] })],
    ],
  ])("joins nothing for %s", (_name, record, worktrees, known = repositories) => {
    expect(paths(record, worktrees, known)).toEqual([]);
  });
});

describe("joinPrs", () => {
  it("maps each worktree to its pull requests, in the order given, leaving out the rest", () => {
    const login = worktree("feat/login", { agents: ["agent-1"] });
    const idle = worktree("feat/idle");
    const joined = joinPrs(
      [login, idle],
      [pr(2, { createdBy: "agent-1" }, "feat/login-2"), pr(1, {}, "feat/login")],
      repositories,
    );
    expect([...joined]).toEqual([[login.path, ["github.com/acme/api#2", "github.com/acme/api#1"]]]);
  });

  it("joins nothing without a known repository", () => {
    expect(joinPrs([worktree("feat/x")], [pr(1, {}, "feat/x")], new Map()).size).toBe(0);
  });
});

describe("boundAgents", () => {
  it("lists the creator, then the agents that ran there, once each", () => {
    expect(boundAgents({ createdBy: "a", agents: ["b", "a", "c"] })).toEqual(["a", "b", "c"]);
    expect(boundAgents({ agents: [] })).toEqual([]);
  });
});
