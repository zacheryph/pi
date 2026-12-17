import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentFacts } from "./model.ts";
import { createAttentionStore, RETRY_MS, type AgentObservation, type AgentPage } from "./store.ts";

const owing = (id: string, title = "T"): AgentFacts => ({
  id,
  title: id,
  status: "idle",
  metadata: { "attention.todo": { version: 1, items: [{ id: "t", title }] } },
});
const idle = (id: string): AgentFacts => ({ id, title: id, status: "idle" });
const page = (agents: AgentFacts[], nextCursor: string | null = null): AgentPage => ({
  entries: agents.map((agent) => ({ agent })),
  pageInfo: { nextCursor, hasMore: nextCursor !== null },
});
const settle = () => vi.advanceTimersByTimeAsync(0);

type Observer = Parameters<AgentObservation["subscribe"]>[0];

function fakeHost(first: AgentPage) {
  let observer: Observer | undefined;
  const release = vi.fn(async () => undefined);
  const pages = vi.fn<(limit: number, cursor: string) => Promise<AgentPage>>();
  const observe = vi.fn(async (): Promise<AgentObservation> => ({
    subscribe(next) {
      observer = next;
      next.snapshot(first);
      return () => undefined;
    },
    release,
  }));
  return {
    source: { observe, page: pages },
    observe,
    pages,
    release,
    snapshot: (next: AgentPage) => observer!.snapshot(next),
    upsert: (agent: AgentFacts) =>
      observer!.update({ type: "agent_update", payload: { kind: "upsert", agent } }),
    remove: (agentId: string) =>
      observer!.update({ type: "agent_update", payload: { kind: "remove", agentId } }),
    fail: (error: Error) => observer!.error!(error),
  };
}

describe("createAttentionStore", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const keys = (store: ReturnType<typeof createAttentionStore>) => [...store.get().entries.keys()];

  it("reads every page, then follows agents as they change or go", async () => {
    const host = fakeHost(page([owing("a1"), idle("a2")], "next"));
    host.pages.mockResolvedValue(page([owing("a3")]));
    const store = createAttentionStore(host.source);
    expect(store.get().status).toBe("loading");
    await settle();
    expect(store.get().status).toBe("ready");
    expect(keys(store)).toEqual(["a1", "a3"]);

    host.upsert(owing("a2"));
    host.upsert(idle("a1"));
    host.remove("a3");
    expect(keys(store)).toEqual(["a2"]);
    expect(store.get().list.owed).toBe(1);
  });

  it("tells nobody of an update that changes nothing here", async () => {
    const host = fakeHost(page([owing("a1")]));
    const store = createAttentionStore(host.source);
    await settle();
    const heard = vi.fn();
    store.listen(heard);
    host.upsert(owing("a1"));
    host.upsert(idle("a2"));
    expect(heard).not.toHaveBeenCalled();
    host.upsert(owing("a1", "Changed"));
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("takes an update over a page that was read before it", async () => {
    const host = fakeHost(page([], "next"));
    let answer!: (value: AgentPage) => void;
    host.pages.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const store = createAttentionStore(host.source);
    await settle();
    host.upsert(idle("a1"));
    answer(page([owing("a1"), owing("a2")]));
    await settle();
    expect(keys(store)).toEqual(["a2"]);
  });

  it("forgets agents that went while the client was disconnected", async () => {
    const host = fakeHost(page([owing("a1"), owing("a2")]));
    const store = createAttentionStore(host.source);
    await settle();
    // Paseo sends the list again once it has reconnected.
    host.snapshot(page([owing("a2")]));
    await settle();
    expect(keys(store)).toEqual(["a2"]);
  });

  it("says when the agents cannot be read, keeps what it has and tries again", async () => {
    const host = fakeHost(page([owing("a1")]));
    const store = createAttentionStore(host.source);
    await settle();
    host.fail(new Error("gone"));
    expect(store.get()).toMatchObject({ status: "error", error: "gone" });
    expect(keys(store)).toEqual(["a1"]);
    expect(host.release).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(RETRY_MS[0]!);
    expect(host.observe).toHaveBeenCalledTimes(2);
    expect(store.get().status).toBe("ready");
  });

  it("stops observing, and does not try again", async () => {
    const host = fakeHost(page([owing("a1")]));
    const store = createAttentionStore(host.source);
    await settle();
    store.stop();
    expect(host.release).toHaveBeenCalledTimes(1);
    host.fail(new Error("late"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(host.observe).toHaveBeenCalledTimes(1);
  });
});
