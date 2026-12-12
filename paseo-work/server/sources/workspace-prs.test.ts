import { describe, expect, it } from "vitest";

import type { WorkRow } from "../../shared/rows.ts";
import { createAgentFeed, type WorkAgent } from "../agents.ts";
import { agent, fakePaseo, pullRequest, workspace } from "../test-paseo.ts";
import { createWorkspaceFeed } from "../workspaces.ts";
import { createWorkHub } from "../hub.ts";
import { piMetadataSource } from "./pi-metadata.ts";
import { prRow, workspacePrSource } from "./workspace-prs.ts";

const review = (url: string): Partial<WorkAgent> => ({
  metadata: {
    "pi.attention": {
      version: 1,
      total: 1,
      items: [
        {
          id: "42",
          viewId: "git.attention",
          category: "review",
          title: "Review 42",
          state: "ready",
          since: 100,
          actions: [],
          link: { url, label: "PR #42" },
        },
      ],
    },
  } as WorkAgent["metadata"],
});

const agents = (...list: WorkAgent[]) => new Map(list.map((each) => [each.id, each]));

describe("a workspace's pull request row", () => {
  it("shows the open pull request with its status, checks and agents", () => {
    const row = prRow(
      workspace(
        "w1",
        pullRequest(7, {
          isDraft: false,
          checksStatus: "failure",
          checks: [
            { name: "ci", status: "failure", url: null },
            { name: "lint", status: "success", url: null },
          ],
          reviewDecision: "pending",
        }),
      ),
      agents(agent("a", { workspaceId: "w1" }), agent("b", { workspaceId: "other" })),
    );
    expect(row).toEqual({
      key: "w1/pr",
      agentId: "",
      workspaceId: "w1",
      source: "pr",
      kind: "pr",
      title: "Change 7",
      since: Date.parse("2026-12-10T10:00:00.000Z"),
      blocking: false,
      link: { url: "https://github.com/acme/repo/pull/7", label: "PR #7" },
      capabilities: [],
      pr: {
        group: "failing",
        number: 7,
        repo: "acme/repo",
        branch: "branch-w1",
        workspaceName: "Workspace w1",
        draft: false,
        conflicting: false,
        review: "pending",
        checksStatus: "failure",
        checks: { passed: 1, failed: 1, pending: 0 },
        agentIds: ["a"],
        reviews: [],
      },
    });
  });

  it("has no row for a workspace without a pull request, or with a merged or closed one", () => {
    expect(prRow(workspace("w"), agents())).toBeNull();
    expect(prRow(workspace("w", null), agents())).toBeNull();
    expect(
      prRow(workspace("w", pullRequest(1, { isMerged: true, state: "merged" })), agents()),
    ).toBeNull();
    expect(prRow(workspace("w", pullRequest(1, { state: "closed" })), agents())).toBeNull();
  });

  it("folds a Personal Pi review request for the same pull request into its row", () => {
    const pi = agent("pi", {
      workspaceId: "w1",
      ...review("https://github.com/acme/repo/pull/7/"),
    });
    const other = agent("other", review("https://github.com/acme/repo/pull/8"));
    const row = prRow(workspace("w1", pullRequest(7)), agents(pi, other));
    expect(row?.pr?.reviews).toEqual([
      {
        key: "pi/pi/git.attention/42",
        agentId: "pi",
        workspaceId: "w1",
        title: "Review 42",
        deepLink: {
          panelId: "personal-pi/attention",
          params: { agentId: "pi", item: "git.attention/42" },
        },
      },
    ]);
  });
});

describe("the pull request source", () => {
  it("declares nothing it can do, since opening happens in the client", () => {
    const source = workspacePrSource(createAgentFeed(), createWorkspaceFeed());
    expect(source.capabilities).toEqual([]);
    expect(source.run).toBeUndefined();
  });

  it("follows the workspace list: a merge removes the row, a new pull request adds one", async () => {
    const paseo = fakePaseo([], [workspace("w1", pullRequest(1)), workspace("w2")]);
    const feed = createAgentFeed();
    const workspaces = createWorkspaceFeed();
    const source = workspacePrSource(feed, workspaces);
    let rows: readonly WorkRow[] = [];
    source.watch((next) => (rows = next));
    await workspaces.start(paseo.api);
    expect(rows.map((row) => row.key)).toEqual(["w1/pr"]);
    paseo.upsertWorkspace(workspace("w2", pullRequest(2, { isDraft: true })));
    expect(rows.map((row) => `${row.key}:${row.pr?.group}`)).toEqual([
      "w1/pr:waiting",
      "w2/pr:draft",
    ]);
    paseo.upsertWorkspace(workspace("w1", pullRequest(1, { isMerged: true, state: "merged" })));
    expect(rows.map((row) => row.key)).toEqual(["w2/pr"]);
    paseo.removeWorkspace("w2");
    expect(rows).toEqual([]);
    paseo.snapshotWorkspaces([workspace("w3", pullRequest(3))]);
    expect(rows.map((row) => row.key)).toEqual(["w3/pr"]);
    paseo.upsertWorkspace(workspace("w3", pullRequest(3), { archivingAt: "2026-12-11T00:00:00Z" }));
    expect(rows).toEqual([]);
    await workspaces.stop();
    expect(paseo.calls.workspaceRelease).toBe(1);
  });

  it("releases a subscription whose start finished after the feed was stopped", async () => {
    let finish!: () => void;
    const released: string[] = [];
    const workspaces = createWorkspaceFeed();
    const started = workspaces.start({
      workspaces: {
        async list() {
          await new Promise<void>((resolve) => (finish = resolve));
          return {
            entries: [workspace("w1", pullRequest(1))],
            subscription: {
              subscribe: () => () => undefined,
              release: async () => void released.push("released"),
            },
          };
        },
      },
    });
    await workspaces.stop();
    finish();
    await started;
    expect(released).toEqual(["released"]);
    expect(workspaces.workspaces().size).toBe(0);
  });

  it("flows through the hub with the other rows, and a failing workspace list does not stop them", async () => {
    const paseo = fakePaseo(
      [agent("pi", { workspaceId: "w1", ...review("https://github.com/acme/repo/pull/1") })],
      [workspace("w1", pullRequest(1))],
    );
    const feed = createAgentFeed();
    const workspaces = createWorkspaceFeed();
    const hub = createWorkHub({
      feed,
      workspaces,
      sources: [piMetadataSource(feed), workspacePrSource(feed, workspaces)],
    });
    const keys: string[][] = [];
    const held = hub.watch(paseo.api, (event) => {
      if (event.type === "snapshot") keys.push(event.rows.map((row) => row.key));
    });
    await held.ready;
    expect(keys).toEqual([["pi/pi/git.attention/42", "w1/pr"]]);
    expect(hub.rows().find((row) => row.kind === "pr")?.blocking).toBe(false);
    held.release();
    await hub.close();

    const failing = fakePaseo([agent("a", { workspaceId: "w1" })], []);
    failing.failWorkspaces(new Error("no workspaces"));
    const errors: unknown[] = [];
    const feed2 = createAgentFeed();
    const ws2 = createWorkspaceFeed();
    const hub2 = createWorkHub({
      feed: feed2,
      workspaces: ws2,
      sources: [workspacePrSource(feed2, ws2)],
      onError: (error) => errors.push(error),
    });
    const second = hub2.watch(failing.api, () => undefined);
    await second.ready;
    expect(errors).toHaveLength(1);
    second.release();
    await hub2.close();
  });
});
