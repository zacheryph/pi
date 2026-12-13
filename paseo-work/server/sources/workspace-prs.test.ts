import { describe, expect, it } from "vitest";

import type { WorkRow } from "../../shared/rows.ts";
import { createAgentFeed, type WorkAgent } from "../agents.ts";
import { agent, fakePaseo, pullRequest, workspace } from "../test-paseo.ts";
import { createWorkspaceFeed } from "../workspaces.ts";
import { createWorkHub } from "../hub.ts";
import { piMetadataSource } from "./pi-metadata.ts";
import { prRows, workspacePrSource } from "./workspace-prs.ts";

/** The one row these workspaces make; null when they make none. */
const prRow = (
  workspace: Parameters<typeof prRows>[0] extends Iterable<infer W> ? W : never,
  agents: Parameters<typeof prRows>[1],
) => prRows([workspace], agents)[0] ?? null;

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
      key: "pr/https://github.com/acme/repo/pull/7",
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
        state: "open",
        number: 7,
        repo: "acme/repo",
        branch: "branch-w1",
        workspaceName: "Workspace w1",
        workspaceIds: ["w1"],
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

  it("has no row for a workspace without a pull request, or with one closed without merging", () => {
    expect(prRow(workspace("w"), agents())).toBeNull();
    expect(prRow(workspace("w", null), agents())).toBeNull();
    expect(prRow(workspace("w", pullRequest(1, { state: "closed" })), agents())).toBeNull();
  });

  it("lists a merged pull request in its own group, with no conflict or pending review", () => {
    const row = prRow(
      workspace(
        "w",
        pullRequest(1, {
          isMerged: true,
          state: "merged",
          checksStatus: "failure",
          mergeable: "CONFLICTING",
          reviewDecision: "pending",
        }),
      ),
      agents(),
    );
    expect(row?.pr).toMatchObject({ group: "merged", state: "merged", conflicting: false });
    expect(row?.blocking).toBe(false);
    expect(row?.capabilities).toEqual([]);
  });

  it("states a draft as a draft whatever group it is in", () => {
    const row = prRow(
      workspace("w", pullRequest(1, { isDraft: true, checksStatus: "failure" })),
      agents(),
    );
    expect(row?.pr).toMatchObject({ group: "failing", state: "draft", draft: true });
  });

  it("shows a pull request seen from two workspaces once, under the most recently active", () => {
    const pr = pullRequest(7);
    const rows = prRows(
      [
        workspace("w1", pr, { activityAt: "2026-12-11T10:00:00.000Z" }),
        workspace("w2", { ...pr, url: `${pr.url}/` }, { activityAt: "2026-12-12T10:00:00.000Z" }),
        workspace("w3", pullRequest(8)),
      ],
      agents(
        agent("a", { workspaceId: "w1" }),
        agent("b", { workspaceId: "w2" }),
        agent("c", { workspaceId: "w3" }),
      ),
    );
    expect(rows.map((row) => `${row.workspaceId}:${row.pr?.number}`)).toEqual(["w2:7", "w3:8"]);
    expect(rows[0]?.key).toBe(rows.find((row) => row.pr?.number === 7)?.key);
    expect(rows[0]?.pr).toMatchObject({
      workspaceName: "Workspace w2",
      workspaceIds: ["w2", "w1"],
      agentIds: ["a", "b"],
    });
    // Its key does not depend on which workspace speaks for it.
    const swapped = prRows(
      [
        workspace("w1", pr, { activityAt: "2026-12-13T10:00:00.000Z" }),
        workspace("w2", pr, { activityAt: "2026-12-12T10:00:00.000Z" }),
      ],
      agents(),
    );
    expect(swapped[0]?.key).toBe(rows[0]?.key);
    expect(swapped[0]?.workspaceId).toBe("w1");
  });

  it("keeps a shared row's place when another workspace becomes the active one", () => {
    const pr = pullRequest(7);
    const created = (id: string, createdAt: string, activityAt: string) =>
      workspace(id, pr, { createdAt, activityAt });
    const before = prRows(
      [
        created("w1", "2026-12-01T10:00:00.000Z", "2026-12-12T10:00:00.000Z"),
        created("w2", "2026-12-09T10:00:00.000Z", "2026-12-11T10:00:00.000Z"),
      ],
      agents(),
    );
    const after = prRows(
      [
        created("w1", "2026-12-01T10:00:00.000Z", "2026-12-10T10:00:00.000Z"),
        created("w2", "2026-12-09T10:00:00.000Z", "2026-12-13T10:00:00.000Z"),
      ],
      agents(),
    );
    expect(before[0]?.workspaceId).toBe("w1");
    expect(after[0]?.workspaceId).toBe("w2");
    expect(after[0]?.since).toBe(before[0]?.since);
    expect(after[0]?.since).toBe(Date.parse("2026-12-01T10:00:00.000Z"));
  });

  it("reads a shared pull request's facts from the copy polled last, not the most active workspace's", () => {
    const stale = { ...pullRequest(7), checksStatus: "failure" };
    const fresh = { ...pullRequest(7), checksStatus: "success", reviewDecision: "approved" };
    const rows = prRows(
      [
        workspace("w1", stale, {
          activityAt: "2026-12-13T10:00:00.000Z",
          githubRuntime: { pullRequest: stale, refreshedAt: "2026-12-12T08:00:00.000Z" },
        } as never),
        workspace("w2", fresh, {
          activityAt: "2026-12-11T10:00:00.000Z",
          githubRuntime: { pullRequest: fresh, refreshedAt: "2026-12-12T09:00:00.000Z" },
        } as never),
      ],
      agents(),
    );
    // Open workspace still opens the active one; the status is the newer poll's.
    expect(rows[0]?.workspaceId).toBe("w1");
    expect(rows[0]?.pr).toMatchObject({ group: "ready", checksStatus: "success" });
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

  it("follows the workspace list: a merge moves the row to Merged, a close removes it", async () => {
    const paseo = fakePaseo([], [workspace("w1", pullRequest(1)), workspace("w2")]);
    const feed = createAgentFeed();
    const workspaces = createWorkspaceFeed();
    const source = workspacePrSource(feed, workspaces);
    let rows: readonly WorkRow[] = [];
    source.watch((next) => (rows = next));
    await workspaces.start(paseo.api);
    const number = () => rows.map((row) => `${row.pr?.number}:${row.pr?.group}`);
    expect(number()).toEqual(["1:waiting"]);
    paseo.upsertWorkspace(workspace("w2", pullRequest(2, { isDraft: true })));
    expect(number()).toEqual(["1:waiting", "2:draft"]);
    paseo.upsertWorkspace(workspace("w1", pullRequest(1, { isMerged: true, state: "merged" })));
    expect(number()).toEqual(["1:merged", "2:draft"]);
    paseo.upsertWorkspace(workspace("w1", pullRequest(1, { state: "closed" })));
    expect(number()).toEqual(["2:draft"]);
    paseo.removeWorkspace("w2");
    expect(rows).toEqual([]);
    paseo.snapshotWorkspaces([workspace("w3", pullRequest(3))]);
    expect(number()).toEqual(["3:waiting"]);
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
    expect(keys).toEqual([["pi/pi/git.attention/42", "pr/https://github.com/acme/repo/pull/1"]]);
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
