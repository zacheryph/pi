import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChannelView, JsonValue } from "../shared/channel-protocol.js";
import {
  createAttentionPublisher,
  keyOf,
  MAX_DETAIL,
  metadataPatch,
  plainDetail,
  publicList,
  type AgentMetadata,
} from "./attention.js";

const item = (id: string, extra: Record<string, JsonValue> = {}) => ({
  id,
  category: "task",
  title: `Task ${id}`,
  state: "ready",
  since: 1,
  ...extra,
});
const view = (
  id: string,
  items: JsonValue[],
  extra: { total?: number; error?: string } = {},
): ChannelView => ({
  id,
  kind: "attention",
  title: id,
  model: extra.error === undefined ? { items, total: extra.total ?? items.length } : null,
  ...(extra.error === undefined ? {} : { error: extra.error }),
});
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

/** Paseo's side: each agent's metadata, and the patches it was sent. */
function fakePaseo(initial: Record<string, Record<string, unknown>> = { a1: {} }) {
  const agents = new Map(Object.entries(initial));
  const patches: Record<string, JsonValue>[] = [];
  const api: AgentMetadata = {
    read: async (agentId) => agents.get(agentId),
    async write(agentId, patch) {
      patches.push(patch);
      const next = { ...agents.get(agentId) };
      for (const [key, value] of Object.entries(patch))
        if (value === null) delete next[key];
        else next[key] = value;
      agents.set(agentId, next);
    },
  };
  return { agents, patches, api };
}

describe("keyOf", () => {
  it("names each extension's list after the extension", () => {
    expect(keyOf("todo.attention")).toBe("attention.todo");
    expect(keyOf("git.attention")).toBe("attention.git");
    expect(keyOf("git.reviews")).toBe("attention.git-reviews");
    expect(keyOf("Bad id")).toBeUndefined();
  });
});

describe("publicList", () => {
  it("keeps what a reader needs, as plain text, and none of Pi's actions", () => {
    const list = publicList(
      view("git.attention", [
        item("pr:1", {
          title: ["Review ", { text: "acme/web#1", tone: "accent" }],
          reason: "head at a13c90e",
          state: "stale",
          detail: [{ fields: [["Branch", "fix"]] }, { heading: "Note" }, { text: "Look here" }],
          link: { url: "https://github.com/acme/web/pull/1", label: "acme/web#1" },
          observedAt: 5,
          dismiss: { action: "git.attention.dismiss", args: {} },
        }),
      ]),
    );
    expect(list).toEqual({
      version: 1,
      source: "personal-pi",
      total: 1,
      items: [
        {
          id: "pr:1",
          title: "Review acme/web#1",
          category: "task",
          reason: "head at a13c90e",
          detail: "Branch: fix\n\nNote\n\nLook here",
          state: "stale",
          since: 1,
          link: { url: "https://github.com/acme/web/pull/1", label: "acme/web#1" },
        },
      ],
    });
  });

  it("leaves out items that end with Pi's process, and an empty list", () => {
    expect(publicList(view("todo.attention", []))).toBeUndefined();
    expect(publicList(view("x.attention", [item("a", { live: true })]))).toBeUndefined();
    expect(
      publicList(view("x.attention", [item("a", { live: true }), item("b")], { total: 5 })),
    ).toMatchObject({ items: [{ id: "b" }], total: 4 });
  });

  it("passes a question and its choices on", () => {
    const ask = { ref: "todo:a@3", options: [{ label: "5", description: "Why" }] };
    expect(publicList(view("todo.attention", [item("a", { ask })]))!.items).toMatchObject([
      { id: "a", ask },
    ]);
  });

  it("shortens only as many items as it must, from the end, and says which", () => {
    const ask: JsonValue = {
      ref: "todo:a@3",
      options: [{ label: "5", description: "é".repeat(300) }, { label: "8" }],
    };
    const items = Array.from({ length: 4 }, (_, i) => item(`t${i}`, { ask }));
    const list = publicList(view("todo.attention", items), 2_000)!.items as Array<{
      shortened?: boolean;
      ask: { ref: string; options: object[] };
    }>;
    expect(list.map(({ shortened }) => shortened ?? false)).toEqual([false, false, true, true]);
    expect(list[0]!.ask).toEqual(ask);
    expect(list[3]!.ask).toEqual({ ref: "todo:a@3", options: [{ label: "5" }, { label: "8" }] });
  });

  it("fits a large list by dropping details, then items, and still counts them all", () => {
    const items = Array.from({ length: 20 }, (_, i) => item(`t${i}`, { detail: "é".repeat(500) }));
    const full = view("todo.attention", items);
    const slim = publicList(full, 2_000)!;
    expect(slim.items).toHaveLength(20);
    expect(JSON.stringify(slim)).not.toContain("é");
    const cut = publicList(full, 500)!;
    expect(Buffer.byteLength(JSON.stringify(cut))).toBeLessThanOrEqual(500);
    expect((cut.items as unknown[]).length).toBeLessThan(20);
    expect(cut.total).toBe(20);
  });

  it("cuts a long detail short", () => {
    const list = publicList(view("todo.attention", [item("a", { detail: "x".repeat(5_000) })]))!;
    expect((list.items as { detail: string }[])[0]!.detail).toHaveLength(MAX_DETAIL);
  });

  it("leaves out the fields that change on every poll", () => {
    const fields = (at: string): JsonValue => [
      {
        fields: [
          ["Status", "failing"],
          ["Observed", at],
        ],
      },
    ];
    expect(plainDetail(fields("10:01 UTC via gh"))).toBe("Status: failing");
    expect(plainDetail(fields("10:02 UTC via gh"))).toBe("Status: failing");
  });
});

describe("metadataPatch", () => {
  it("changes only what differs and removes only its own keys", () => {
    const todo = publicList(view("todo.attention", [item("a")]))!;
    const { items, ...rest } = todo;
    const now = {
      "linear.issue": "X-1",
      // The same list, its keys in another order.
      "attention.todo": { items, ...rest },
      "attention.git": { version: 1, source: "personal-pi", items: [], total: 1 },
      "attention.linear": { version: 1, source: "linear", items: [], total: 1 },
    };
    expect(metadataPatch(now, new Map([["attention.todo", todo]]))).toEqual({
      "attention.git": null,
    });
  });
});

describe("createAttentionPublisher", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("writes what was reported before Paseo's API was there, then each change once", async () => {
    const paseo = fakePaseo();
    const publisher = createAttentionPublisher();
    publisher.report("a1", [view("todo.attention", [item("a")]), view("git.attention", [])]);
    expect(publisher.owed("a1")).toEqual({ blocking: 0, owed: 1 });
    publisher.connect(paseo.api);
    await settle();
    expect(Object.keys(paseo.agents.get("a1")!)).toEqual(["attention.todo"]);

    publisher.report("a1", [view("todo.attention", [item("a")])]);
    await settle();
    expect(paseo.patches).toHaveLength(1);

    publisher.report("a1", []);
    await settle();
    expect(paseo.agents.get("a1")).toEqual({});
    expect(publisher.owed("a1")).toEqual({ blocking: 0, owed: 0 });
  });

  it("writes nothing when an agent reopens owing the same, and clears what it no longer owes", async () => {
    const list = publicList(view("todo.attention", [item("a")]))!;
    const paseo = fakePaseo({ a1: { "attention.todo": list }, a2: { "attention.todo": list } });
    // A new plugin process: it remembers nothing.
    const publisher = createAttentionPublisher();
    publisher.connect(paseo.api);
    publisher.report("a1", [view("todo.attention", [item("a")])]);
    publisher.report("a2", []);
    await settle();
    expect(paseo.patches).toEqual([{ "attention.todo": null }]);
    expect(paseo.agents.get("a2")).toEqual({});
  });

  it("keeps a view's last list when the view fails", async () => {
    const paseo = fakePaseo();
    const publisher = createAttentionPublisher();
    publisher.connect(paseo.api);
    publisher.report("a1", [view("todo.attention", [item("a")])]);
    publisher.report("a1", [view("todo.attention", [], { error: "boom" })]);
    await settle();
    expect(publisher.owed("a1").owed).toBe(1);
    expect(paseo.agents.get("a1")).toHaveProperty(["attention.todo"]);
  });

  it("publishes counts beside what is owed, and drops the live ones when the session ends", async () => {
    const summary = (id: string, counts: JsonValue[]): ChannelView => ({
      id,
      kind: "summary",
      title: id,
      model: { counts },
    });
    const views = [
      view("todo.attention", [item("a")]),
      summary("todo.summary", [{ key: "total", label: "tasks", value: 7 }]),
      summary("job.summary", [{ key: "running", label: "running", value: 1, live: true }]),
    ];
    const entry = { version: 1, source: "personal-pi" };
    const paseo = fakePaseo({ a1: { "counts.linear": { source: "linear" } } });
    const publisher = createAttentionPublisher();
    publisher.connect(paseo.api);
    publisher.report("a1", views);
    await settle();
    expect(paseo.agents.get("a1")).toMatchObject({
      "attention.todo": { total: 1 },
      "counts.todo": { ...entry, counts: { total: 7 } },
      "counts.job": { ...entry, live: { running: 1 } },
    });
    // Counting seven tasks is not owing seven.
    expect(publisher.owed("a1")).toEqual({ blocking: 0, owed: 1 });

    publisher.ended("a1");
    publisher.ended("never reported");
    await settle();
    expect(paseo.patches.slice(1)).toEqual([{ "counts.job": null }]);
    expect(Object.keys(paseo.agents.get("a1")!).sort()).toEqual([
      "attention.todo",
      "counts.linear",
      "counts.todo",
    ]);
    expect(publisher.owed("a1").owed).toBe(1);
  });

  it("waits for an agent Paseo does not have yet, and writes the latest", async () => {
    const paseo = fakePaseo({});
    const publisher = createAttentionPublisher({ retryMs: [1_000, 1_000] });
    publisher.connect(paseo.api);
    publisher.report("a1", [view("todo.attention", [item("a")])]);
    await settle();
    paseo.agents.set("a1", {});
    publisher.report("a1", [view("todo.attention", [item("b")])]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(paseo.patches).toEqual([
      {
        "attention.todo": expect.objectContaining({
          items: [expect.objectContaining({ id: "b" })],
        }),
      },
    ]);
  });

  it("gives up after the last retry, says so once, and tries again at the next change", async () => {
    const warn = vi.fn();
    const paseo = fakePaseo({});
    const publisher = createAttentionPublisher({
      retryMs: [10, 10],
      logger: { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() },
    });
    publisher.connect(paseo.api);
    publisher.report("a1", [view("todo.attention", [item("a")])]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(warn).toHaveBeenCalledTimes(1);
    paseo.agents.set("a1", {});
    publisher.report("a1", [view("todo.attention", [item("b")])]);
    await settle();
    expect(paseo.patches).toHaveLength(1);
  });
});
