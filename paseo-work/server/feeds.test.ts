import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAgentFeed } from "./agents.ts";
import { createWorkHub } from "./hub.ts";
import { readRemainingPages } from "./paging.ts";
import { agent, fakePaseo, workspace } from "./test-paseo.ts";
import { createWorkspaceFeed } from "./workspaces.ts";

const many = <T>(count: number, make: (id: string) => T) =>
  Array.from({ length: count }, (_, index) => make(`x${index}`));

describe("reading past the first page", () => {
  it("brings every agent when the daemon has more than one page", async () => {
    const paseo = fakePaseo(
      many(5, (id) => agent(id)),
      [],
      { pageSize: 2 },
    );
    const feed = createAgentFeed();
    await feed.start(paseo.api);
    await vi.waitFor(() => expect(feed.agents().size).toBe(5));
    expect(paseo.calls.agentPages).toBe(2);
    await feed.stop();
  });

  it("reads the pages again after a snapshot", async () => {
    const paseo = fakePaseo(
      many(3, (id) => agent(id)),
      [],
      { pageSize: 2 },
    );
    const feed = createAgentFeed();
    await feed.start(paseo.api);
    await vi.waitFor(() => expect(feed.agents().size).toBe(3));
    paseo.snapshot(many(5, (id) => agent(id)));
    await vi.waitFor(() => expect(feed.agents().size).toBe(5));
    await feed.stop();
  });

  it("brings every workspace, and reads nothing once the feed is stopped", async () => {
    const paseo = fakePaseo(
      [],
      many(5, (id) => workspace(id)),
      { pageSize: 2 },
    );
    const feed = createWorkspaceFeed();
    await feed.start(paseo.api);
    await vi.waitFor(() => expect(feed.workspaces().size).toBe(5));
    expect(paseo.calls.workspacePages).toBe(2);
    await feed.stop();
    expect(feed.workspaces().size).toBe(0);
  });

  it("reports a failing page once and keeps what it has", async () => {
    const errors: unknown[] = [];
    const seen: number[][] = [];
    await readRemainingPages<number>({
      first: { hasMore: true, nextCursor: "1" },
      fetch: async (cursor) => {
        if (cursor === "2") throw new Error("page failed");
        return { entries: [1], pageInfo: { hasMore: true, nextCursor: "2" } };
      },
      onPage: (entries) => seen.push(entries),
      alive: () => true,
      onError: (error) => errors.push(error),
    });
    expect(seen).toEqual([[1]]);
    expect(errors).toHaveLength(1);
  });

  it("stops at a repeated cursor and when no longer alive", async () => {
    const fetch = vi.fn(async () => ({
      entries: [1],
      pageInfo: { hasMore: true, nextCursor: "1" },
    }));
    await readRemainingPages({
      first: { hasMore: true, nextCursor: "1" },
      fetch,
      onPage: () => undefined,
      alive: () => true,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const never = vi.fn();
    await readRemainingPages({
      first: { hasMore: true, nextCursor: "1" },
      fetch: never,
      onPage: () => undefined,
      alive: () => false,
    });
    expect(never).not.toHaveBeenCalled();
  });
});

describe("the hub's workspace list", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("tries a failed start again, and stops trying once nobody watches", async () => {
    const paseo = fakePaseo([agent("a")], [workspace("w1")]);
    paseo.failWorkspaces(new Error("no workspaces"), 2);
    const errors: unknown[] = [];
    const workspaces = createWorkspaceFeed();
    const hub = createWorkHub({
      feed: createAgentFeed(),
      workspaces,
      sources: [],
      onError: (error) => errors.push(error),
      workspaceRetryMs: 1000,
    });
    const held = hub.watch(paseo.api, () => undefined);
    await held.ready;
    expect(errors).toHaveLength(1);
    expect(workspaces.workspaces().size).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(errors).toHaveLength(2);
    // The second wait doubles.
    await vi.advanceTimersByTimeAsync(1999);
    expect(workspaces.workspaces().size).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(workspaces.workspaces().size).toBe(1);
    expect(paseo.calls.workspaceList).toBe(3);
    held.release();
    await hub.close();

    const gone = fakePaseo([], []);
    gone.failWorkspaces(new Error("no workspaces"));
    const again = createWorkHub({
      feed: createAgentFeed(),
      workspaces: createWorkspaceFeed(),
      sources: [],
      workspaceRetryMs: 1000,
    });
    const second = again.watch(gone.api, () => undefined);
    await second.ready;
    second.release();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(gone.calls.workspaceList).toBe(1);
    await again.close();
  });
});
