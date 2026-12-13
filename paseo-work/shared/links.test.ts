import { describe, expect, it } from "vitest";

import {
  buildLinks,
  keyIn,
  linkLookups,
  metadataKey,
  metadataProjects,
  type LinkInputAgent,
  type LinkInputWorkspace,
} from "./links.ts";

const known = new Set(["WRK", "PROJ"]);

const agent = (id: string, extra: Partial<LinkInputAgent> = {}): LinkInputAgent => ({
  id,
  title: `agent ${id}`,
  workspaceId: "w1",
  status: "idle",
  ...extra,
});
const workspace = (id: string, extra: Partial<LinkInputWorkspace> = {}): LinkInputWorkspace => ({
  id,
  branch: "main",
  ...extra,
});

describe("keyIn", () => {
  it("finds a key in a branch, a title or a path, in Jira's case", () => {
    expect(keyIn("PROJ-123-fix-login", known)).toBe("PROJ-123");
    expect(keyIn("feature/proj-7/more", known)).toBe("PROJ-7");
    expect(keyIn("Fix wrk-12: the thing", known)).toBe("WRK-12");
  });

  it("matches the daemon's lowercased worktree branches", () => {
    expect(keyIn("wrk-3-filter-tickets", known)).toBe("WRK-3");
  });

  it("takes the first known key, skipping unknown projects", () => {
    expect(keyIn("utf-8 then OTHER-4 then WRK-5", known)).toBe("WRK-5");
  });

  it("never links look-alikes", () => {
    expect(keyIn("use utf-8 and sha-256", known)).toBeNull();
    expect(keyIn("AWRK-3", known)).toBeNull();
    expect(keyIn("WRK-", known)).toBeNull();
    expect(keyIn("WRK3", known)).toBeNull();
    expect(keyIn(undefined, known)).toBeNull();
    // With no known project nothing is a key.
    expect(keyIn("WRK-3", new Set())).toBeNull();
  });

  it("reads a project after an underscore, trying the whole word first", () => {
    expect(keyIn("feature_wrk-3", known)).toBe("WRK-3");
    expect(keyIn("bugfix_feature_wrk-12-x", known)).toBe("WRK-12");
    expect(keyIn("feature_wrk-3", new Set(["FEATURE_WRK"]))).toBe("FEATURE_WRK-3");
    expect(keyIn("feature_wrk-3", new Set(["FEATURE_WRK", "WRK"]))).toBe("FEATURE_WRK-3");
    expect(keyIn("some_other-3", known)).toBeNull();
    expect(keyIn("trailing_-3", known)).toBeNull();
  });

  it("does not read a number with a leading zero as a ticket", () => {
    expect(keyIn("WRK-03", known)).toBeNull();
    expect(keyIn("WRK-03 then WRK-3", known)).toBe("WRK-3");
    expect(keyIn("WRK-0", known)).toBeNull();
  });

  it("reads the whole number", () => {
    expect(keyIn("WRK-3456-x", known)).toBe("WRK-3456");
  });
});

describe("metadataKey", () => {
  it("reads work.ticket in Jira's case", () => {
    expect(metadataKey({ "work.ticket": "wrk-3" })).toBe("WRK-3");
    expect(metadataKey({ "work.ticket": " WRK-3 " })).toBe("WRK-3");
  });

  it("ignores anything else", () => {
    expect(metadataKey(undefined)).toBeNull();
    expect(metadataKey({})).toBeNull();
    expect(metadataKey({ "work.ticket": 3 })).toBeNull();
    expect(metadataKey({ "work.ticket": "not a key" })).toBeNull();
  });

  it("makes the projects of the keys known", () => {
    expect(metadataProjects([{ metadata: { "work.ticket": "abc-1" } }, { metadata: {} }])).toEqual(
      new Set(["ABC"]),
    );
  });
});

describe("buildLinks: which ticket an agent has", () => {
  it("prefers metadata over the branch and the title", () => {
    const links = buildLinks({
      agents: [agent("a", { metadata: { "work.ticket": "WRK-1" }, title: "PROJ-2 work" })],
      workspaces: [workspace("w1", { branch: "PROJ-3-x" })],
      known,
    });
    expect(links.agents).toEqual([
      {
        id: "a",
        workspaceId: "w1",
        title: "PROJ-2 work",
        status: "idle",
        key: "WRK-1",
        via: "metadata",
      },
    ]);
  });

  it("takes metadata for a project nobody listed", () => {
    const links = buildLinks({
      agents: [agent("a", { metadata: { "work.ticket": "ZED-9" } })],
      workspaces: [workspace("w1")],
      known: new Set(),
    });
    expect(links.agents[0]).toMatchObject({ key: "ZED-9", via: "metadata" });
  });

  it("links an agent started outside Work on a branch named PROJ-123-x", () => {
    const links = buildLinks({
      agents: [agent("a")],
      workspaces: [workspace("w1", { branch: "PROJ-123-x" })],
      known,
    });
    expect(links.agents[0]).toMatchObject({ key: "PROJ-123", via: "branch" });
  });

  it("links a lowercased branch", () => {
    const links = buildLinks({
      agents: [agent("a")],
      workspaces: [workspace("w1", { branch: "wrk-3-filter" })],
      known,
    });
    expect(links.agents[0]).toMatchObject({ key: "WRK-3", via: "branch" });
  });

  it("falls back to the title when the branch has no key", () => {
    const links = buildLinks({
      agents: [agent("a", { title: "Looking at WRK-8 today" })],
      workspaces: [workspace("w1")],
      known,
    });
    expect(links.agents[0]).toMatchObject({ key: "WRK-8", via: "title" });
  });

  it("links nothing without a match", () => {
    const links = buildLinks({
      agents: [agent("a", { title: "read utf-8 files" })],
      workspaces: [workspace("w1", { branch: "feature/sha-256" })],
      known,
    });
    expect(links).toEqual({ agents: [], prs: [], workspaces: [] });
  });

  it("lists several agents of one ticket, and one in another workspace", () => {
    const links = buildLinks({
      agents: [
        agent("b", { metadata: { "work.ticket": "WRK-3" } }),
        agent("a", { metadata: { "work.ticket": "WRK-3" }, workspaceId: "w2" }),
        agent("c", { workspaceId: "w3", title: "WRK-3 review" }),
      ],
      workspaces: [workspace("w1"), workspace("w2"), workspace("w3")],
      known,
    });
    const lookups = linkLookups(links);
    expect(lookups.agentsOf("WRK-3").map((each) => each.id)).toEqual(["a", "b", "c"]);
    expect(lookups.agentsOf("wrk-3")).toHaveLength(3);
    expect(lookups.agentsOf("WRK-4")).toEqual([]);
    expect(lookups.ticketOfAgent("c")).toMatchObject({ key: "WRK-3", via: "title" });
  });
});

describe("buildLinks: pull requests", () => {
  const pr = (title = "Change", number = 7, state: "draft" | "open" | "merged" = "open") => ({
    number,
    state,
    url: `https://x/pull/${number}`,
    title,
  });

  it("links a pull request to the tickets of its agents", () => {
    const links = buildLinks({
      agents: [agent("a", { metadata: { "work.ticket": "WRK-3" } })],
      workspaces: [workspace("w1", { pr: pr() })],
      known,
    });
    expect(links.prs).toEqual([
      {
        workspaceId: "w1",
        workspaceIds: ["w1"],
        state: "open",
        number: 7,
        url: "https://x/pull/7",
        title: "Change",
        keys: ["WRK-3"],
      },
    ]);
    const lookups = linkLookups(links);
    expect(lookups.prsOf("WRK-3").map((each) => each.number)).toEqual([7]);
    expect(lookups.keysOfPr("w1")).toEqual(["WRK-3"]);
  });

  it("links a pull request with no agent through its head branch", () => {
    const links = buildLinks({
      agents: [],
      workspaces: [workspace("w1", { branch: "proj-5-thing", pr: pr() })],
      known,
    });
    expect(linkLookups(links).prsOf("PROJ-5")).toHaveLength(1);
  });

  it("links a pull request through its title", () => {
    const links = buildLinks({
      agents: [],
      workspaces: [workspace("w1", { pr: pr("WRK-2: add the thing") })],
      known,
    });
    expect(linkLookups(links).keysOfPr("w1")).toEqual(["WRK-2"]);
  });

  it("lists every distinct ticket, the agents' first, once each", () => {
    const links = buildLinks({
      agents: [agent("a", { metadata: { "work.ticket": "WRK-3" } })],
      workspaces: [workspace("w1", { branch: "WRK-3-x", pr: pr("PROJ-1 and WRK-3") })],
      known,
    });
    expect(links.prs[0]?.keys).toEqual(["WRK-3", "PROJ-1"]);
  });

  it("links every pull request of a ticket: draft, open and merged, merged last", () => {
    const links = buildLinks({
      agents: [],
      workspaces: [
        workspace("w1", { pr: pr("WRK-3 first", 1, "merged") }),
        workspace("w2", { pr: pr("WRK-3 second", 2, "open") }),
        workspace("w3", { pr: pr("WRK-3 third", 3, "draft") }),
      ],
      known,
    });
    const found = linkLookups(links).prsOf("WRK-3");
    expect(found.map((each) => `${each.number}:${each.state}`)).toEqual([
      "2:open",
      "3:draft",
      "1:merged",
    ]);
  });

  it("lists a pull request seen from two workspaces once, under the most recently active", () => {
    const links = buildLinks({
      agents: [
        agent("a", { workspaceId: "w1", metadata: { "work.ticket": "WRK-3" } }),
        agent("b", { workspaceId: "w2", metadata: { "work.ticket": "WRK-4" } }),
      ],
      workspaces: [
        workspace("w1", { activityAt: 100, pr: pr("Change", 7) }),
        workspace("w2", { activityAt: 200, pr: { ...pr("Change", 7), url: "https://X/pull/7/" } }),
      ],
      known,
    });
    expect(links.prs).toHaveLength(1);
    expect(links.prs[0]).toMatchObject({
      workspaceId: "w2",
      workspaceIds: ["w2", "w1"],
      keys: ["WRK-4", "WRK-3"],
    });
    const lookups = linkLookups(links);
    expect(lookups.prsOf("WRK-3")).toHaveLength(1);
    expect(lookups.prsOf("WRK-4")).toHaveLength(1);
    expect(lookups.keysOfPr("w1")).toEqual(["WRK-4", "WRK-3"]);
    expect(lookups.keysOfPr("w2")).toEqual(["WRK-4", "WRK-3"]);
  });

  it("leaves out a pull request no ticket names", () => {
    const links = buildLinks({ agents: [], workspaces: [workspace("w1", { pr: pr() })], known });
    expect(links.prs).toEqual([]);
  });
});

describe("buildLinks: workspaces", () => {
  it("collects the keys of a workspace's agents and branch", () => {
    const links = buildLinks({
      agents: [
        agent("a", { metadata: { "work.ticket": "WRK-3" } }),
        agent("b", { metadata: { "work.ticket": "WRK-4" } }),
      ],
      workspaces: [workspace("w1", { branch: "wrk-3-x" }), workspace("w2")],
      known,
    });
    expect(links.workspaces).toEqual([{ id: "w1", keys: ["WRK-3", "WRK-4"] }]);
    expect(linkLookups(links).keysOfWorkspace("w1")).toEqual(["WRK-3", "WRK-4"]);
    expect(linkLookups(links).keysOfWorkspace("w2")).toEqual([]);
  });

  it("badges a workspace whose branch alone names a ticket", () => {
    const links = buildLinks({
      agents: [],
      workspaces: [workspace("w1", { branch: "WRK-9" })],
      known,
    });
    expect(links.workspaces).toEqual([{ id: "w1", keys: ["WRK-9"] }]);
  });

  it("is the same for the same input", () => {
    const input = {
      agents: [agent("b"), agent("a")],
      workspaces: [workspace("w1", { branch: "WRK-1-x" })],
      known,
    };
    expect(JSON.stringify(buildLinks(input))).toBe(JSON.stringify(buildLinks(input)));
  });
});
