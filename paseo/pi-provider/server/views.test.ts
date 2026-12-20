import { describe, expect, it } from "vitest";

import { MAX_CHANNEL_VIEW_BYTES, type ChannelView } from "../shared/channel-protocol.js";
import { viewsEventSchema, viewsList, viewsWatch } from "../shared/views-rpc.js";
import type { Logger } from "./logger.js";
import {
  channelViews,
  createViewStore,
  serveViews,
  type ViewsEvent,
  type ViewsRpcServer,
} from "./views.js";

const view = (id: string, text: string): ChannelView => ({
  id,
  kind: "widget",
  title: id,
  model: { title: id, rows: [{ left: text }] },
});

function recording() {
  const lines: Array<{ level: string; message?: string; context: object }> = [];
  const record = (level: string) => (context: object, message?: string) =>
    void lines.push({ level, message, context });
  const logger: Logger = {
    debug: record("debug"),
    info: record("info"),
    warn: record("warn"),
    error: record("error"),
  };
  return { logger, lines };
}

describe("the view store", () => {
  it("holds the latest views of each session, replaced, changed and removed", () => {
    const store = createViewStore();
    store.open("s1", "agent-1");
    store.open("s2", null);
    store.replace("s1", [view("todo.widget", "a"), view("stash.widget", "b")]);
    store.set("s1", "todo.widget", view("todo.widget", "c"));
    store.set("s2", "git.widget", view("git.widget", "d"));
    expect(store.list()).toEqual([
      {
        sessionId: "s1",
        agentId: "agent-1",
        views: [view("stash.widget", "b"), view("todo.widget", "c")],
      },
      { sessionId: "s2", agentId: null, views: [view("git.widget", "d")] },
    ]);
    store.set("s1", "stash.widget", null);
    expect(store.list({ agentId: "agent-1" })).toEqual([
      { sessionId: "s1", agentId: "agent-1", views: [view("todo.widget", "c")] },
    ]);
    expect(store.list({ sessionId: "s2" }).map((session) => session.sessionId)).toEqual(["s2"]);
    store.close("s1");
    expect(store.list({ agentId: "agent-1" })).toEqual([]);
    // What arrives for a session it does not hold is dropped.
    store.set("s1", "todo.widget", view("todo.widget", "late"));
    store.replace("s3", [view("todo.widget", "late")]);
    expect(store.list().map((session) => session.sessionId)).toEqual(["s2"]);
  });

  it("tells a watcher what each session holds, then each change, for the sessions it asked for", () => {
    const store = createViewStore();
    store.open("s1", "agent-1");
    store.replace("s1", [view("todo.widget", "a")]);
    store.open("s2", "agent-2");
    const heard: ViewsEvent[] = [];
    const off = store.watch({ agentId: "agent-1" }, (event) => heard.push(event));
    store.set("s1", "todo.widget", view("todo.widget", "b"));
    store.set("s2", "todo.widget", view("todo.widget", "other agent"));
    store.set("s1", "missing.widget", null);
    store.replace("s1", []);
    store.close("s1");
    off();
    store.open("s1", "agent-1");
    expect(heard).toEqual([
      { type: "views", sessionId: "s1", agentId: "agent-1", views: [view("todo.widget", "a")] },
      {
        type: "view",
        sessionId: "s1",
        agentId: "agent-1",
        id: "todo.widget",
        view: view("todo.widget", "b"),
      },
      { type: "views", sessionId: "s1", agentId: "agent-1", views: [] },
      { type: "closed", sessionId: "s1", agentId: "agent-1" },
    ]);
    for (const event of heard) expect(viewsEventSchema.parse(event)).toEqual(event);
  });

  it("gives a reader that names views only those, in lists, snapshots and changes", () => {
    const store = createViewStore();
    store.open("s1", "agent-1");
    store.replace("s1", [view("git.summary", "a"), view("todo.widget", "b")]);
    const filter = { ids: ["git.summary"] };
    expect(store.list(filter)).toEqual([
      { sessionId: "s1", agentId: "agent-1", views: [view("git.summary", "a")] },
    ]);
    const heard: ViewsEvent[] = [];
    const off = store.watch(filter, (event) => heard.push(event));
    store.set("s1", "todo.widget", view("todo.widget", "c"));
    store.set("s1", "todo.widget", null);
    store.set("s1", "git.summary", view("git.summary", "d"));
    store.replace("s1", [view("todo.widget", "e")]);
    store.close("s1");
    off();
    expect(heard).toEqual([
      { type: "views", sessionId: "s1", agentId: "agent-1", views: [view("git.summary", "a")] },
      {
        type: "view",
        sessionId: "s1",
        agentId: "agent-1",
        id: "git.summary",
        view: view("git.summary", "d"),
      },
      { type: "views", sessionId: "s1", agentId: "agent-1", views: [] },
      { type: "closed", sessionId: "s1", agentId: "agent-1" },
    ]);
    expect(viewsWatch.input.parse(filter)).toEqual(filter);
    expect(() => viewsWatch.input.parse({ ids: [] })).toThrow();
  });
});

describe("a channel's views", () => {
  it("stores what the extension sends and empties the session when its connection ends", () => {
    const store = createViewStore();
    const { logger, lines } = recording();
    store.open("s1", "agent-1");
    const views = channelViews({ store, sessionId: "s1", logger });
    views.message({ type: "views", views: [view("todo.widget", "a"), view("stash.widget", "b")] });
    views.message({ type: "view", id: "todo.widget", view: view("todo.widget", "c") });
    views.message({ type: "view", id: "stash.widget", view: null });
    views.message({ type: "action.result", requestId: "r", ok: true });
    expect(store.list()[0]?.views).toEqual([view("todo.widget", "c")]);
    expect(lines.map((line) => [line.level, line.message])).toEqual([
      ["debug", "Pi channel: views"],
      ["debug", "Pi channel: view"],
      ["debug", "Pi channel: view"],
    ]);
    views.ended();
    expect(store.list()[0]?.views).toEqual([]);
  });

  it("keeps a model over the limit as an error, and logs each view's error once", () => {
    const store = createViewStore();
    const { logger, lines } = recording();
    store.open("s1", null);
    const views = channelViews({ store, sessionId: "s1", logger });
    const huge = view("todo.widget", "x".repeat(MAX_CHANNEL_VIEW_BYTES));
    const failed = { ...view("git.widget", ""), model: null, error: "no state yet" };
    views.message({ type: "views", views: [huge, failed] });
    views.message({ type: "view", id: "git.widget", view: failed });
    expect(store.list()[0]?.views).toEqual([
      failed,
      {
        id: "todo.widget",
        kind: "widget",
        title: "todo.widget",
        model: null,
        error: "Too large to keep: 257 KB, over 256 KB.",
      },
    ]);
    expect(lines.filter((line) => line.level === "warn").map((line) => line.context)).toEqual([
      { sessionId: "s1", id: "todo.widget", error: "Too large to keep: 257 KB, over 256 KB." },
      { sessionId: "s1", id: "git.widget", error: "no state yet" },
    ]);
  });
});

describe("the views RPC", () => {
  function serve() {
    const handlers = new Map<string, (input: never, context: never) => unknown>();
    const server = {
      handle(contract: { name: string }, handler: never) {
        handlers.set(contract.name, handler);
      },
    } as unknown as ViewsRpcServer;
    const store = createViewStore();
    serveViews(server, store);
    return { store, handlers };
  }

  it("lists the views of the sessions asked for", async () => {
    const { store, handlers } = serve();
    store.open("s1", "agent-1");
    store.replace("s1", [view("todo.widget", "a")]);
    store.open("s2", "agent-2");
    const list = handlers.get(viewsList.name)!;
    const output = await list(viewsList.input.parse({ agentId: "agent-1" }) as never, {} as never);
    expect(viewsList.output.parse(output)).toEqual({
      sessions: [{ sessionId: "s1", agentId: "agent-1", views: [view("todo.widget", "a")] }],
    });
  });

  it("pushes each change to a watcher until it leaves", async () => {
    const { store, handlers } = serve();
    store.open("s1", "agent-1");
    const pushed: unknown[] = [];
    const abort = new AbortController();
    const watch = handlers.get(viewsWatch.name)!;
    await watch(
      viewsWatch.input.parse({}) as never,
      {
        signal: abort.signal,
        push: async (event: unknown) => void pushed.push(event),
      } as never,
    );
    store.set("s1", "todo.widget", view("todo.widget", "a"));
    abort.abort();
    store.set("s1", "todo.widget", view("todo.widget", "b"));
    expect(pushed).toEqual([
      { type: "views", sessionId: "s1", agentId: "agent-1", views: [] },
      {
        type: "view",
        sessionId: "s1",
        agentId: "agent-1",
        id: "todo.widget",
        view: view("todo.widget", "a"),
      },
    ]);
  });
});
