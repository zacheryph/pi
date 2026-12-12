import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { attentionEventSchema } from "../shared/attention-rpc.js";
import type { ChannelView } from "../shared/channel-protocol.js";
import {
  createAttentionPruner,
  lookupAgents,
  serveAttention,
  type AgentPresence,
  type AttentionRpcServer,
} from "./attention.js";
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
  options: Parameters<typeof serveAttention>[3] = {},
  context: Record<string, unknown> = {},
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
    options,
  );
  return {
    watch(agentId: string) {
      const events: unknown[] = [];
      const abort = new AbortController();
      handlers.get("attention.agent")!(
        { agentId },
        {
          push: async (event: unknown) => {
            if (!abort.signal.aborted) events.push(attentionEventSchema.parse(event));
          },
          signal: abort.signal,
          ...context,
        },
      );
      return { events, release: () => abort.abort() };
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe("one agent's attention", () => {
  it("is live from a connected session, saved before it connects and once it stopped", async () => {
    const store = createViewStore();
    const saved = await files();
    const rpc = served(store, saved);
    const watch = rpc.watch("agent-1");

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

    // Reopened and answered: the agent owes nothing and is forgotten once it stops.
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

  it("hears an agent saved by an earlier plugin process, and only that agent", async () => {
    const saved = await files();
    saved.save("agent-2", "old", [task]);
    saved.save("agent-1", "old", [task]);
    const store = createViewStore();
    store.open("s3", "agent-3");
    store.open("s4", null);
    const rpc = served(store, saved);
    const one = rpc.watch("agent-1");
    const three = rpc.watch("agent-3");
    const none = rpc.watch("agent-9");
    saved.save("agent-2", "old", []);
    await flush();
    expect(one.events).toEqual([
      {
        type: "agent",
        agentId: "agent-1",
        state: "saved",
        running: false,
        sessionId: null,
        savedAt: 7,
        views: [task],
      },
    ]);
    expect(three.events).toEqual([
      {
        type: "agent",
        agentId: "agent-3",
        state: "saved",
        running: true,
        sessionId: "s3",
        views: [],
      },
    ]);
    expect(none.events).toEqual([]);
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
  it("forgets the saved attention of deleted and archived agents, and only theirs", async () => {
    const saved = await files();
    for (const id of ["deleted", "archived", "kept", "unsure", "running"])
      saved.save(id, "old", [task]);
    const store = createViewStore();
    store.open("s1", "running");
    const asked: string[] = [];
    let presence: Record<string, AgentPresence> = {
      deleted: "gone",
      archived: "gone",
      kept: "present",
      unsure: "unknown",
    };
    const lookup = async (agentId: string) => {
      asked.push(agentId);
      return presence[agentId] ?? "gone";
    };
    let now = 0;
    const prune = createAttentionPruner(store, saved, { now: () => now, recheckMs: 1_000 });
    const rpc = served(store, saved, { prune, lookup: () => lookup }, { paseo: {} });
    const watches = Object.fromEntries(
      ["deleted", "archived", "kept", "unsure", "running"].map((id) => [id, rpc.watch(id)]),
    );
    const heardBy = (id: string) => watches[id]!.events;
    // The first events wait for pruning: the gone agents are never heard of.
    await flush();
    await flush();
    expect(
      ["deleted", "archived", "kept", "unsure", "running"].map((id) => heardBy(id).length),
    ).toEqual([0, 0, 1, 1, 1]);
    // An agent with a session is never asked about.
    expect(asked.sort()).toEqual(["archived", "deleted", "kept", "unsure"]);
    expect(saved.list().map(({ agentId }) => agentId)).toEqual(["kept", "running", "unsure"]);

    // A later subscription prunes too; one found present is not asked about again for a while.
    presence = { kept: "gone", unsure: "gone" };
    asked.length = 0;
    const later = rpc.watch("running");
    await flush();
    await flush();
    expect(asked).toEqual(["unsure"]);
    expect(heardBy("unsure").at(-1)).toEqual({ type: "removed", agentId: "unsure" });
    now = 1_000;
    const last = rpc.watch("running");
    await flush();
    await flush();
    expect(saved.list().map(({ agentId }) => agentId)).toEqual(["running"]);
    for (const each of [...Object.values(watches), later, last]) each.release();
  });

  it("asks the daemon whether an agent is deleted or archived", async () => {
    const paseo = (agent: unknown, fail = false) =>
      ({
        agents: {
          ref: () => ({
            refresh: async () => {
              if (fail) throw new Error("offline");
              return agent;
            },
          }),
        },
      }) as never;
    expect(await lookupAgents(paseo(null))("a")).toBe("gone");
    expect(await lookupAgents(paseo({ agent: { archivedAt: "2026-12-02" } }))("a")).toBe("gone");
    expect(await lookupAgents(paseo({ agent: { archivedAt: null } }))("a")).toBe("present");
    expect(await lookupAgents(paseo(null, true))("a")).toBe("unknown");
  });
});
