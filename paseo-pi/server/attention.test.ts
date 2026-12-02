import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { attentionEventSchema, attentionList } from "../shared/attention-rpc.js";
import type { ChannelView } from "../shared/channel-protocol.js";
import { listAttention, serveAttention, type AttentionRpcServer } from "./attention.js";
import { createAttentionFiles } from "./attention-files.js";
import { createViewStore, whenConnected } from "./views.js";

const made: Array<{ directory: string; files: ReturnType<typeof createAttentionFiles> }> = [];
afterEach(async () => {
  for (const { directory, files } of made.splice(0)) {
    await files.flush();
    await rm(directory, { recursive: true, force: true });
  }
});
async function files() {
  const directory = await mkdtemp(path.join(tmpdir(), "personal-pi-attention-"));
  const files = createAttentionFiles({ directory, now: () => 7 });
  made.push({ directory, files });
  return files;
}

const task: ChannelView = {
  id: "todo.attention",
  kind: "attention",
  title: "Tasks",
  model: {
    items: [{ id: "task:limit", category: "waiting", title: "Limit?", state: "ready", since: 1 }],
    total: 1,
  },
};
const waiting: ChannelView = {
  id: "system.session",
  kind: "session",
  title: "Session",
  model: { status: { kind: "waiting", since: 1 } },
};
const widget: ChannelView = { id: "todo.widget", kind: "widget", title: "T", model: null };

/** A plugin server that serves the attention RPC, and a subscriber to it. */
function served(
  store: ReturnType<typeof createViewStore>,
  saved: Awaited<ReturnType<typeof files>>,
) {
  const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
  serveAttention(
    {
      handle(contract: { name: string }, handler: never) {
        handlers.set(contract.name, handler);
      },
    } as unknown as AttentionRpcServer,
    store,
    saved,
  );
  return {
    list: (input: unknown) => handlers.get("attention.list")!(input, {}),
    watch(input: unknown) {
      const events: unknown[] = [];
      const abort = new AbortController();
      handlers.get("attention.watch")!(input, {
        push: async (event: unknown) => {
          if (!abort.signal.aborted) events.push(attentionEventSchema.parse(event));
        },
        signal: abort.signal,
      });
      return { events, release: () => abort.abort() };
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe("every agent's attention", () => {
  it("is live from a connected session, saved before it connects and once it stopped", async () => {
    const store = createViewStore();
    const saved = await files();
    const rpc = served(store, saved);
    const watch = rpc.watch({});

    // A session opens: running, nothing saved yet.
    store.open("s1", "agent-1");
    // Its Pi connects and sends its views: live, attention kinds only.
    store.replace("s1", [widget, task, waiting]);
    saved.save("agent-1", "s1", [widget, task, waiting]);
    // A view of another kind changes: nothing to hear.
    store.set("s1", "todo.widget", { ...widget, model: { rows: [] } });
    // Its Pi reloads: what was saved shows until its successor connects.
    store.ended("s1");
    store.replace("s1", [task]);
    // It stops: saved, not running.
    store.close("s1");
    await flush();
    const base = { type: "agent", agentId: "agent-1" };
    expect(watch.events).toEqual([
      { ...base, state: "saved", running: true, sessionId: "s1", views: [] },
      { ...base, state: "live", running: true, sessionId: "s1", views: [waiting, task] },
      { ...base, state: "saved", running: true, sessionId: "s1", savedAt: 7, views: [task] },
      { ...base, state: "live", running: true, sessionId: "s1", views: [task] },
      { ...base, state: "saved", running: false, sessionId: null, savedAt: 7, views: [task] },
    ]);
    expect(attentionList.output.parse(rpc.list({}))).toEqual({
      agents: [
        {
          agentId: "agent-1",
          state: "saved",
          running: false,
          sessionId: null,
          savedAt: 7,
          views: [task],
        },
      ],
    });

    // Reopened and answered: the agent owes nothing and goes from the list once it stops.
    store.open("s2", "agent-1");
    store.replace("s2", []);
    saved.save("agent-1", "s2", []);
    store.close("s2");
    await flush();
    expect(watch.events.slice(5)).toEqual([
      { ...base, state: "saved", running: true, sessionId: "s2", savedAt: 7, views: [task] },
      { ...base, state: "live", running: true, sessionId: "s2", views: [] },
      { type: "removed", agentId: "agent-1" },
    ]);
    watch.release();
  });

  it("lists agents saved by an earlier plugin process, by agent, and filters by agent", async () => {
    const saved = await files();
    saved.save("agent-2", "old", [task]);
    saved.save("agent-1", "old", [task]);
    const store = createViewStore();
    store.open("s3", "agent-3");
    store.open("s4", null);
    expect(listAttention(store, saved).map(({ agentId, state }) => [agentId, state])).toEqual([
      ["agent-1", "saved"],
      ["agent-2", "saved"],
      ["agent-3", "saved"],
    ]);
    expect(listAttention(store, saved, { agentId: "agent-2" })).toHaveLength(1);
    const watch = served(store, saved).watch({ agentId: "agent-1" });
    saved.save("agent-2", "old", []);
    await flush();
    expect(watch.events).toHaveLength(1);
  });

  it("knows when an agent's Pi has connected", async () => {
    const store = createViewStore();
    expect(await whenConnected(store, "agent-1", 5)).toBe(false);
    store.open("s1", "agent-1");
    const connected = whenConnected(store, "agent-1", 1_000);
    store.replace("s1", []);
    expect(await connected).toBe(true);
    expect(await whenConnected(store, "agent-1", 5)).toBe(true);
    store.ended("s1");
    expect(store.isConnected("s1")).toBe(false);
  });
});
