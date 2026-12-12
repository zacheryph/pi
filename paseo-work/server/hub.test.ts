import { describe, expect, it, vi } from "vitest";

import type { WorkEvent, WorkRow } from "../shared/rows.ts";
import { createAgentFeed } from "./agents.ts";
import { createWorkHub } from "./hub.ts";
import { serveWork, type WorkRpcServer } from "./serve.ts";
import { paseoNativeSource } from "./sources/paseo-native.ts";
import { piMetadataSource } from "./sources/pi-metadata.ts";
import type { AttentionSource } from "./sources/types.ts";
import { agent, fakePaseo, question } from "./test-paseo.ts";

const owed = {
  metadata: {
    "pi.attention": {
      version: 1,
      total: 1,
      items: [
        {
          id: "42",
          viewId: "git.attention",
          category: "review",
          title: "Review #42",
          state: "ready",
          since: 1,
          actions: ["reply"],
        },
      ],
    },
  },
};

function setup(agents = [agent("claude", { pendingPermissions: [question("q1")] })]) {
  const paseo = fakePaseo(agents);
  const feed = createAgentFeed();
  const hub = createWorkHub({ feed, sources: [paseoNativeSource(feed), piMetadataSource(feed)] });
  return { paseo, feed, hub };
}

const keys = (event: WorkEvent | undefined) =>
  event?.type === "snapshot" ? event.rows.map((row) => row.key) : event;

describe("the hub", () => {
  it("merges every source's rows into one snapshot, blocking first", async () => {
    const { paseo, hub } = setup([
      agent("pi", { provider: "personal-pi", ...owed }),
      agent("claude", { pendingPermissions: [question("q1")] }),
    ]);
    const events: WorkEvent[] = [];
    const held = hub.watch(paseo.api, (event) => events.push(event));
    await held.ready;
    expect(events.map(keys)).toEqual([["claude/permission/q1", "pi/pi/git.attention/42"]]);
    held.release();
  });

  it("sends only what changed after the snapshot", async () => {
    const { paseo, hub } = setup();
    const events: WorkEvent[] = [];
    const held = hub.watch(paseo.api, (event) => events.push(event));
    await held.ready;
    paseo.upsert(agent("pi", owed));
    paseo.upsert(agent("pi", owed));
    paseo.upsert(agent("claude"));
    expect(events.slice(1)).toEqual([
      {
        type: "changed",
        upsert: [expect.objectContaining({ key: "pi/pi/git.attention/42" })],
        remove: [],
      },
      { type: "changed", upsert: [], remove: ["claude/permission/q1"] },
    ]);
    paseo.remove("pi");
    expect(events.at(-1)).toEqual({
      type: "changed",
      upsert: [],
      remove: ["pi/pi/git.attention/42"],
    });
    held.release();
  });

  it("holds one upstream subscription while anyone watches, and releases it after the last", async () => {
    const { paseo, hub } = setup();
    const first = hub.watch(paseo.api, () => undefined);
    const secondEvents: WorkEvent[] = [];
    const second = hub.watch(paseo.api, (event) => secondEvents.push(event));
    await Promise.all([first.ready, second.ready]);
    expect(paseo.calls.list).toBe(1);
    expect(hub.watchers()).toBe(2);
    expect(secondEvents.map(keys)).toEqual([["claude/permission/q1"]]);

    first.release();
    first.release();
    expect(hub.watchers()).toBe(1);
    expect(paseo.calls.release).toBe(0);
    second.release();
    await vi.waitFor(() => expect(paseo.calls.release).toBe(1));
    expect(hub.rows()).toEqual([]);

    const again = hub.watch(paseo.api, () => undefined);
    await again.ready;
    expect(paseo.calls.list).toBe(2);
    expect(hub.rows().map((row) => row.key)).toEqual(["claude/permission/q1"]);
    again.release();
  });

  it("sends a late watcher the snapshot at once", async () => {
    const { paseo, hub } = setup();
    const first = hub.watch(paseo.api, () => undefined);
    await first.ready;
    const events: WorkEvent[] = [];
    const late = hub.watch(paseo.api, (event) => events.push(event));
    expect(events.map(keys)).toEqual([["claude/permission/q1"]]);
    await late.ready;
    expect(events).toHaveLength(1);
    first.release();
    late.release();
  });

  it("rejects watchers when the upstream list fails, and starts afresh next time", async () => {
    const { paseo, hub } = setup();
    paseo.failList(new Error("no daemon"));
    const failed = hub.watch(paseo.api, () => undefined);
    await expect(failed.ready).rejects.toThrow("no daemon");
    failed.release();
    paseo.failList(null);
    const next = hub.watch(paseo.api, () => undefined);
    await next.ready;
    expect(hub.rows()).toHaveLength(1);
    next.release();
  });

  it("routes an answer to the source that owns the row", async () => {
    const { paseo, hub } = setup([
      agent("claude", { pendingPermissions: [question("q1")] }),
      agent("pi", owed),
    ]);
    const held = hub.watch(paseo.api, () => undefined);
    await held.ready;
    expect(
      await hub.answer(paseo.api, "claude/permission/q1", {
        type: "answers",
        answers: { Queue: "worker", Envs: "dev" },
      }),
    ).toEqual({ ok: true });
    expect(paseo.responses.map((each) => [each.agentId, each.requestId])).toEqual([
      ["claude", "q1"],
    ]);
    expect(
      await hub.answer(paseo.api, "pi/pi/git.attention/42", {
        type: "decision",
        behavior: "allow",
      }),
    ).toMatchObject({ ok: false, code: "unsupported" });
    expect(
      await hub.answer(paseo.api, "nope", { type: "decision", behavior: "deny" }),
    ).toMatchObject({ ok: false, code: "gone" });
    expect(
      await hub.run(paseo.api, "pi/pi/git.attention/42", "reply", { text: "hi" }),
    ).toMatchObject({ ok: false, code: "unsupported" });
    held.release();
  });

  it("opens the feed for an answer when nobody watches, and closes it after", async () => {
    const { paseo, hub } = setup();
    expect(
      await hub.answer(paseo.api, "claude/permission/q1", { type: "decision", behavior: "deny" }),
    ).toEqual({ ok: true });
    await vi.waitFor(() => expect(paseo.calls.release).toBe(1));
    expect(hub.watchers()).toBe(0);
  });

  it("runs an action on a source that declares it", async () => {
    const paseo = fakePaseo([agent("a")]);
    const feed = createAgentFeed();
    const row: WorkRow = {
      key: "a/x",
      agentId: "a",
      workspaceId: "ws-a",
      source: "fake",
      kind: "owed",
      title: "x",
      since: 1,
      blocking: false,
      capabilities: ["reply"],
    };
    const run = vi.fn(async () => ({ ok: true as const, result: "sent" }));
    const fake: AttentionSource = {
      id: "fake",
      capabilities: ["reply", "dismiss"],
      watch: (listener) => {
        listener([row]);
        return () => undefined;
      },
      run,
    };
    const hub = createWorkHub({ feed, sources: [fake] });
    expect(await hub.run(paseo.api, "a/x", "reply", { text: "hi" })).toEqual({
      ok: true,
      result: "sent",
    });
    expect(run).toHaveBeenCalledWith(row, "reply", { text: "hi" });
    // The row does not offer dismiss, though its source can.
    expect(await hub.run(paseo.api, "a/x", "dismiss", undefined)).toMatchObject({
      code: "unsupported",
    });
  });
});

describe("the plugin RPC", () => {
  type Handler = (input: unknown, context: unknown) => unknown;
  function server() {
    const handlers = new Map<string, Handler>();
    const fake = {
      handle(contract: { name: string }, handler: Handler) {
        handlers.set(contract.name, handler);
      },
    } as unknown as WorkRpcServer;
    return { fake, handlers };
  }

  it("serves work.watch until the subscriber leaves, and work.answer", async () => {
    const { paseo, hub } = setup();
    const { fake, handlers } = server();
    serveWork(fake, hub);
    expect([...handlers.keys()].sort()).toEqual(["work.answer", "work.run", "work.watch"]);

    const pushed: WorkEvent[] = [];
    const controller = new AbortController();
    const done = handlers.get("work.watch")!(
      {},
      {
        paseo: paseo.api,
        signal: controller.signal,
        push: async (event: WorkEvent) => void pushed.push(event),
      },
    ) as Promise<void>;
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    expect(keys(pushed[0])).toEqual(["claude/permission/q1"]);

    expect(
      await handlers.get("work.answer")!(
        { key: "claude/permission/q1", response: { type: "decision", behavior: "deny" } },
        { paseo: paseo.api },
      ),
    ).toEqual({ ok: true });

    controller.abort();
    await done;
    await vi.waitFor(() => expect(paseo.calls.release).toBe(1));
    expect(hub.watchers()).toBe(0);
  });

  it("closes work.watch with the error when the feed cannot start", async () => {
    const { paseo, hub } = setup();
    paseo.failList(new Error("no daemon"));
    const { fake, handlers } = server();
    serveWork(fake, hub);
    const done = handlers.get("work.watch")!(
      {},
      { paseo: paseo.api, signal: new AbortController().signal, push: async () => undefined },
    ) as Promise<void>;
    await expect(done).rejects.toThrow("no daemon");
    expect(hub.watchers()).toBe(0);
  });

  it("tells row listeners once the first list is in and on each change", async () => {
    const { paseo, hub } = setup();
    const seen: string[][] = [];
    const off = hub.onRows(() => seen.push(hub.rows().map((row) => row.key)));
    const held = hub.watch(paseo.api, () => undefined);
    await held.ready;
    expect(seen).toEqual([["claude/permission/q1"]]);
    paseo.upsert(agent("pi", owed));
    expect(seen.at(-1)).toEqual(["claude/permission/q1", "pi/pi/git.attention/42"]);
    off();
    paseo.upsert(agent("claude", { pendingPermissions: [] }));
    expect(seen).toHaveLength(2);
    held.release();
  });
});
