import type { PluginServerContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import contribute from "../index.server.js";
import { owedIn } from "../shared/attention.js";
import type { ChannelView, JsonValue } from "../shared/channel-protocol.js";
import {
  MAX_PI_ATTENTION_BYTES,
  PI_ATTENTION_KEY,
  piAttentionSchema,
  readPiAttention,
  type PiAttention,
} from "../shared/pi-attention-metadata.js";
import {
  boundedValue,
  capturePaseo,
  createMetadataPublisher,
  followViews,
  lineText,
  piAttentionValue,
  type AttentionPublisher,
  type MetadataPaseo,
} from "./attention-publisher.js";
import { silentLogger, type Logger } from "./logger.js";
import { createViewStore } from "./views.js";

const action = (name: string) => ({ action: name, args: { id: "x" } });

const item = (id: string, extra: Record<string, JsonValue> = {}): JsonValue => ({
  id,
  category: "review",
  title: `Review ${id}`,
  state: "ready",
  since: 1000,
  ...extra,
});

const attention = (id: string, items: JsonValue[], total = items.length): ChannelView => ({
  id,
  kind: "attention",
  title: id,
  model: { items, total },
});

const value = (total: number, ids: string[] = []): PiAttention => ({
  version: 1,
  total,
  items: ids.map((id) => ({
    id,
    viewId: "git.attention",
    category: "review",
    title: id,
    state: "ready",
    since: 1,
    actions: [],
  })),
});

describe("what an agent's views say it owes", () => {
  it("is null when nothing is owed, and ignores questions, dialogs and failed views", () => {
    expect(piAttentionValue([])).toBeNull();
    expect(
      piAttentionValue([
        attention("git.attention", []),
        {
          id: "ask.form",
          kind: "form",
          title: "Ask",
          model: { questionnaires: [{ id: "q", questions: [] }] },
        },
        {
          id: "system.session",
          kind: "session",
          title: "Session",
          model: { status: { kind: "waiting" } },
        },
        { id: "todo.attention", kind: "attention", title: "Todos", model: null, error: "Too big" },
      ]),
    ).toBeNull();
  });

  it("lists each readable item, ready before stale, oldest first, and counts every one", () => {
    const views = [
      attention(
        "git.attention",
        [
          item("pr:2", { since: 3000 }),
          item("pr:1", { since: 2000, state: "stale" }),
          item("bad", { since: "soon" }),
        ],
        5,
      ),
      attention("todo.attention", [item("todo:1", { category: "blocked", since: 4000 })]),
    ];
    const result = piAttentionValue(views);
    // The same count as `owedIn`, which the stop gate uses.
    expect(result?.total).toBe(owedIn(views).owed);
    expect(result).toEqual({
      version: 1,
      total: 6,
      items: [
        expect.objectContaining({ id: "pr:2", viewId: "git.attention", state: "ready" }),
        expect.objectContaining({ id: "todo:1", viewId: "todo.attention", category: "blocked" }),
        expect.objectContaining({ id: "pr:1", state: "stale" }),
      ],
    });
    expect(piAttentionSchema.parse(result)).toEqual(result);
  });

  it("flattens a title's spans to plain text", () => {
    expect(lineText("plain")).toBe("plain");
    expect(lineText({ text: "one", tone: "accent" })).toBe("one");
    expect(lineText(["Review ", { text: "acme/web#42", bold: true }])).toBe("Review acme/web#42");
    expect(lineText([1])).toBeUndefined();
    const result = piAttentionValue([
      attention("git.attention", [item("pr", { title: ["Review ", { text: "#42", bold: true }] })]),
    ]);
    expect(result?.items[0]?.title).toBe("Review #42");
  });

  it("names the actions each item offers, keeps https links and a reason", () => {
    const result = piAttentionValue([
      attention("git.attention", [
        item("pr", {
          reply: action("todo.unblock"),
          dismiss: action("git.attention.dismiss"),
          open: action("git.open"),
          loadDetail: action("git.detail"),
          reason: "Draft at a13c90e",
          link: { url: "https://github.com/acme/web/pull/42", label: "acme/web#42" },
        }),
        item("plain", {
          since: 2000,
          dismiss: "not an action",
          link: { url: "http://x", label: "x" },
        }),
      ]),
    ]);
    expect(result?.items).toEqual([
      {
        id: "pr",
        viewId: "git.attention",
        category: "review",
        title: "Review pr",
        reason: "Draft at a13c90e",
        state: "ready",
        since: 1000,
        link: { url: "https://github.com/acme/web/pull/42", label: "acme/web#42" },
        actions: ["reply", "dismiss", "open", "loadDetail"],
      },
      {
        id: "plain",
        viewId: "git.attention",
        category: "review",
        title: "Review plain",
        state: "ready",
        since: 2000,
        actions: [],
      },
    ]);
  });

  it("stays within 4 KB, dropping items from the end but counting them in total", () => {
    const items = Array.from({ length: 60 }, (_, index) =>
      item(`pr:${index}`, { since: index, reason: "r".repeat(200) }),
    );
    const result = piAttentionValue([attention("git.attention", items, 80)]);
    expect(result?.total).toBe(80);
    expect(result!.items.length).toBeGreaterThan(0);
    expect(result!.items.length).toBeLessThan(60);
    expect(result!.items.map((each) => each.id)).toEqual(
      items.slice(0, result!.items.length).map((each) => (each as { id: string }).id),
    );
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(MAX_PI_ATTENTION_BYTES);
    // One more item would not have fitted.
    const next = { ...result!, items: [...result!.items, result!.items[0]!] };
    expect(Buffer.byteLength(JSON.stringify(next))).toBeGreaterThan(MAX_PI_ATTENTION_BYTES);
  });

  it("leaves live items out once the session has closed", () => {
    const views = [
      attention("todo.attention", [item("live", { live: true }), item("kept")], 4),
      attention("subagent.attention", [item("only-live", { live: true })]),
    ];
    expect(piAttentionValue(views)?.total).toBe(5);
    expect(piAttentionValue(views, { running: false })).toEqual({
      version: 1,
      total: 3,
      items: [expect.objectContaining({ id: "kept" })],
    });
  });
});

describe("the contract", () => {
  it("reads version 1 and ignores any other version or a missing key", () => {
    const current = value(2, ["a"]);
    expect(readPiAttention({ [PI_ATTENTION_KEY]: current })).toEqual(current);
    expect(readPiAttention({ [PI_ATTENTION_KEY]: { ...current, version: 2 } })).toBeNull();
    expect(readPiAttention({})).toBeNull();
    expect(readPiAttention(null)).toBeNull();
  });
});

function fakePaseo() {
  const writes: Array<{ agentId: string; patch: Record<string, JsonValue> }> = [];
  let fail = false;
  const paseo: MetadataPaseo = {
    agents: {
      ref: (agentId) => ({
        setMetadata: async (patch) => {
          if (fail) throw new Error("daemon gone");
          writes.push({ agentId, patch });
        },
      }),
    },
  };
  return { paseo, writes, failing: (on: boolean) => (fail = on) };
}

function recordingLogger() {
  const warnings: string[] = [];
  const logger: Logger = { ...silentLogger, warn: (_context, message) => warnings.push(message!) };
  return { logger, warnings };
}

describe("the metadata publisher", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("writes each agent's latest value once per debounce", async () => {
    const { paseo, writes } = fakePaseo();
    const publisher = createMetadataPublisher({
      getPaseo: () => paseo,
      logger: silentLogger,
      debounceMs: 100,
    });
    publisher.publish("a1", value(1));
    publisher.publish("a1", value(2));
    publisher.publish("a2", value(3));
    await vi.advanceTimersByTimeAsync(99);
    expect(writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(writes).toEqual([
      { agentId: "a1", patch: { [PI_ATTENTION_KEY]: value(2) } },
      { agentId: "a2", patch: { [PI_ATTENTION_KEY]: value(3) } },
    ]);
  });

  it("skips a value it has already written, and clears with null", async () => {
    const { paseo, writes } = fakePaseo();
    const publisher = createMetadataPublisher({
      getPaseo: () => paseo,
      logger: silentLogger,
      debounceMs: 10,
    });
    publisher.publish("a1", value(1, ["x"]));
    await vi.advanceTimersByTimeAsync(10);
    publisher.publish("a1", value(1, ["x"]));
    await vi.advanceTimersByTimeAsync(10);
    expect(writes).toHaveLength(1);
    publisher.clear("a1");
    await vi.advanceTimersByTimeAsync(10);
    publisher.clear("a1");
    await vi.advanceTimersByTimeAsync(10);
    expect(writes.map((write) => write.patch)).toEqual([
      { [PI_ATTENTION_KEY]: value(1, ["x"]) },
      { [PI_ATTENTION_KEY]: null },
    ]);
  });

  it("keeps values until a paseo is captured, then writes them", async () => {
    const { paseo, writes } = fakePaseo();
    let captured: MetadataPaseo | null = null;
    const publisher = createMetadataPublisher({
      getPaseo: () => captured,
      logger: silentLogger,
      debounceMs: 10,
    });
    publisher.publish("a1", value(1));
    publisher.publish("a1", value(2));
    await vi.advanceTimersByTimeAsync(50);
    expect(writes).toEqual([]);
    captured = paseo;
    publisher.paseoReady();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toEqual([{ agentId: "a1", patch: { [PI_ATTENTION_KEY]: value(2) } }]);
  });

  it("never throws: a failed write is logged and tried again on the next change", async () => {
    const { paseo, writes, failing } = fakePaseo();
    const { logger, warnings } = recordingLogger();
    const publisher = createMetadataPublisher({ getPaseo: () => paseo, logger, debounceMs: 10 });
    failing(true);
    publisher.publish("a1", value(1));
    await vi.advanceTimersByTimeAsync(10);
    expect(warnings).toEqual(["Personal Pi could not publish what an agent owes"]);
    failing(false);
    publisher.publish("a1", value(1));
    await vi.advanceTimersByTimeAsync(10);
    expect(writes).toHaveLength(1);
    const throwing = createMetadataPublisher({
      getPaseo: () => {
        throw new Error("boom");
      },
      logger,
      debounceMs: 10,
    });
    expect(() => {
      throwing.publish("a1", value(1));
      throwing.paseoReady();
      throwing.stop();
    }).not.toThrow();
  });

  it("tries a failed write again, waiting longer each time, and gives up after a few", async () => {
    const { paseo, writes, failing } = fakePaseo();
    const publisher = createMetadataPublisher({
      getPaseo: () => paseo,
      logger: silentLogger,
      debounceMs: 10,
      retryMs: 100,
    });
    failing(true);
    publisher.publish("a1", value(1));
    await vi.advanceTimersByTimeAsync(10);
    failing(false);
    await vi.advanceTimersByTimeAsync(99);
    expect(writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(writes).toEqual([{ agentId: "a1", patch: { [PI_ATTENTION_KEY]: value(1) } }]);
    // Never succeeding: four retries, 100 + 200 + 400 + 800 ms, then it waits for a change.
    failing(true);
    const attempts = vi.fn();
    const counting: MetadataPaseo = {
      agents: {
        ref: () => ({
          setMetadata: async () => {
            attempts();
            throw new Error("daemon gone");
          },
        }),
      },
    };
    const stubborn = createMetadataPublisher({
      getPaseo: () => counting,
      logger: silentLogger,
      debounceMs: 10,
      retryMs: 100,
    });
    stubborn.publish("a2", value(1));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(attempts).toHaveBeenCalledTimes(5);
  });

  it("lets a newer value replace a retry, and does not retry after stop", async () => {
    const { paseo, writes, failing } = fakePaseo();
    const publisher = createMetadataPublisher({
      getPaseo: () => paseo,
      logger: silentLogger,
      debounceMs: 10,
      retryMs: 1000,
    });
    failing(true);
    publisher.publish("a1", value(1));
    await vi.advanceTimersByTimeAsync(10);
    failing(false);
    publisher.publish("a1", value(2));
    await vi.advanceTimersByTimeAsync(10);
    expect(writes).toEqual([{ agentId: "a1", patch: { [PI_ATTENTION_KEY]: value(2) } }]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(writes).toHaveLength(1);
    failing(true);
    publisher.publish("a1", value(3));
    await vi.advanceTimersByTimeAsync(10);
    // Stopping sends what waits once; if that fails too it is not tried again.
    publisher.stop();
    await vi.advanceTimersByTimeAsync(0);
    failing(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(writes).toHaveLength(1);
  });

  it("does not let a slow failed write retry over a newer value, or over a forgotten agent", async () => {
    const writes: string[] = [];
    let slowFail = true;
    const paseo: MetadataPaseo = {
      agents: {
        ref: () => ({
          setMetadata: async (patch) => {
            const total = (patch[PI_ATTENTION_KEY] as PiAttention | null)?.total;
            if (total === 1 && slowFail) {
              await new Promise((resolve) => setTimeout(resolve, 600));
              throw new Error("slow failure");
            }
            writes.push(`v${total}`);
          },
        }),
      },
    };
    const publisher = createMetadataPublisher({
      getPaseo: () => paseo,
      logger: silentLogger,
      debounceMs: 100,
      retryMs: 1000,
    });
    publisher.publish("a1", value(1));
    await vi.advanceTimersByTimeAsync(100);
    publisher.publish("a1", value(2));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(writes).toEqual(["v2"]);

    publisher.publish("a2", value(1));
    await vi.advanceTimersByTimeAsync(100);
    publisher.forget("a2");
    slowFail = false;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(writes).toEqual(["v2"]);
  });

  it("forgets an archived agent's written value and what waits for it", async () => {
    const { paseo, writes } = fakePaseo();
    const publisher = createMetadataPublisher({
      getPaseo: () => paseo,
      logger: silentLogger,
      debounceMs: 10,
    });
    publisher.publish("a1", value(1));
    await vi.advanceTimersByTimeAsync(10);
    publisher.forget("a1");
    // Nothing is remembered as written, so the same value is written again...
    publisher.publish("a1", value(1));
    await vi.advanceTimersByTimeAsync(10);
    expect(writes).toHaveLength(2);
    // ...and what was waiting is dropped.
    publisher.publish("a1", value(2));
    publisher.forget("a1");
    await vi.advanceTimersByTimeAsync(100);
    expect(writes).toHaveLength(2);
  });

  it("sends what is pending when stopped, then ignores what comes after", async () => {
    const { paseo, writes } = fakePaseo();
    const publisher = createMetadataPublisher({
      getPaseo: () => paseo,
      logger: silentLogger,
      debounceMs: 1000,
    });
    publisher.publish("a1", value(1));
    publisher.stop();
    publisher.publish("a1", value(2));
    await vi.advanceTimersByTimeAsync(2000);
    expect(writes).toEqual([{ agentId: "a1", patch: { [PI_ATTENTION_KEY]: value(1) } }]);
  });
});

describe("following the view store", () => {
  function recordingPublisher() {
    const calls: Array<[string, string, number?]> = [];
    const publisher: AttentionPublisher = {
      publish: (agentId, owed) => calls.push(["publish", agentId, owed.total]),
      clear: (agentId) => calls.push(["clear", agentId]),
      stop: () => {},
    };
    return { publisher, calls };
  }

  it("publishes as a connected session's attention changes, and clears when nothing is owed", () => {
    const store = createViewStore();
    const { publisher, calls } = recordingPublisher();
    const stop = followViews(store, publisher);
    store.open("s1", "a1");
    store.open("s2", null);
    expect(calls).toEqual([]);
    store.replace("s1", [attention("git.attention", [item("pr")])]);
    store.replace("s2", [attention("git.attention", [item("pr")])]);
    store.set("s1", "todo.widget", { id: "todo.widget", kind: "widget", title: "", model: {} });
    store.set("s1", "git.attention", attention("git.attention", [item("pr"), item("pr2")]));
    store.set("s1", "git.attention", attention("git.attention", []));
    expect(calls).toEqual([
      ["publish", "a1", 1],
      ["publish", "a1", 2],
      ["clear", "a1"],
    ]);
    stop();
  });

  it("keeps the value when the connection ends and a view's last copy when it fails", () => {
    const store = createViewStore();
    const { publisher, calls } = recordingPublisher();
    followViews(store, publisher);
    store.open("s1", "a1");
    store.replace("s1", [attention("git.attention", [item("pr")])]);
    store.set("s1", "git.attention", {
      id: "git.attention",
      kind: "attention",
      title: "Git",
      model: null,
      error: "Too large to keep",
    });
    store.ended("s1");
    expect(calls).toEqual([
      ["publish", "a1", 1],
      ["publish", "a1", 1],
    ]);
  });

  it("drops live items when the session closes, and keeps the rest", () => {
    const store = createViewStore();
    const { publisher, calls } = recordingPublisher();
    followViews(store, publisher);
    store.open("s1", "a1");
    store.replace("s1", [attention("todo.attention", [item("live", { live: true }), item("pr")])]);
    store.ended("s1");
    store.close("s1");
    store.open("s2", "a2");
    store.replace("s2", [attention("todo.attention", [item("live", { live: true })])]);
    store.close("s2");
    expect(calls).toEqual([
      ["publish", "a1", 2],
      ["publish", "a1", 1],
      ["publish", "a2", 1],
      ["clear", "a2"],
    ]);
  });
});

describe("the plugin's own limits", () => {
  it("skips one item too large for the room left and keeps the ones after it", () => {
    const small = (id: string) => ({ ...value(1, [id]).items[0]! });
    const big = { ...small("big"), reason: "r".repeat(MAX_PI_ATTENTION_BYTES) };
    const result = boundedValue({ ...value(3), items: [small("a"), big, small("c")] });
    expect(result.items.map((each) => each.id)).toEqual(["a", "c"]);
    expect(result.total).toBe(3);
  });

  it("announces connected sessions as closed when settled, but not on a plain stop", () => {
    const store = createViewStore();
    const calls: Array<[string, string, number?]> = [];
    const publisher: AttentionPublisher = {
      publish: (agentId, owed) => calls.push(["publish", agentId, owed.total]),
      clear: (agentId) => calls.push(["clear", agentId]),
      stop: () => {},
    };
    const stop = followViews(store, publisher);
    store.open("s1", "a1");
    store.replace("s1", [attention("todo.attention", [item("live", { live: true }), item("pr")])]);
    store.open("s2", "a2");
    store.replace("s2", [attention("todo.attention", [item("live", { live: true })])]);
    calls.length = 0;
    stop({ settle: true });
    expect(calls).toEqual([
      ["publish", "a1", 1],
      ["clear", "a2"],
    ]);
    const other = createViewStore();
    const quiet = followViews(other, publisher);
    other.open("s1", "a1");
    other.replace("s1", [attention("todo.attention", [item("live", { live: true })])]);
    calls.length = 0;
    quiet();
    expect(calls).toEqual([]);
  });
});

describe("the agent.open.before hook", () => {
  it("hands over the paseo and never throws or returns anything", async () => {
    const seen: unknown[] = [];
    const hook = capturePaseo((paseo) => seen.push(paseo), silentLogger);
    await expect(hook({}, { paseo: "api" })).resolves.toBeUndefined();
    expect(seen).toEqual(["api"]);
    await expect(hook({}, {})).resolves.toBeUndefined();
    await expect(hook({}, undefined as never)).resolves.toBeUndefined();
    const throwing = capturePaseo(() => {
      throw new Error("boom");
    }, silentLogger);
    await expect(throwing({}, { paseo: "api" })).resolves.toBeUndefined();
  });

  it("is registered by the plugin, and returns nothing with or without a paseo", async () => {
    vi.useFakeTimers();
    try {
      const hooks = new Map<string, (payload: unknown, context: unknown) => Promise<unknown>>();
      const providers: unknown[] = [];
      const server = {
        handle: () => () => {},
        registerProvider: (provider: unknown) => providers.push(provider),
        addHook: (
          name: string,
          handler: (payload: unknown, context: unknown) => Promise<unknown>,
        ) => {
          hooks.set(name, handler);
          return () => {};
        },
        notifications: { send: async () => undefined },
      } as unknown as PluginServerContext;
      const cleanup = contribute(server);
      const hook = hooks.get("agent.open.before");
      expect(hook).toBeDefined();
      await expect(hook!({ request: {} }, {})).resolves.toBeUndefined();
      const { paseo, writes } = fakePaseo();
      await expect(hook!({ request: {} }, { paseo })).resolves.toBeUndefined();
      expect(writes).toEqual([]);
      const archived = hooks.get("agent.archive.after");
      expect(archived).toBeDefined();
      await expect(archived!({ agent: { id: "a1" } }, {})).resolves.toBeUndefined();
      await expect(archived!(undefined, {})).resolves.toBeUndefined();
      cleanup?.();
    } finally {
      vi.useRealTimers();
    }
  });
});
