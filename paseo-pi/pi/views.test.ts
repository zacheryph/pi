import { MAX_VIEW_BYTES } from "pi-surface/bytes";
import { announceView, defineView, viewRegistry } from "pi-surface/views";
import { describe, expect, it } from "vitest";

import {
  MAX_CHANNEL_VIEW_BYTES,
  type ViewMessage,
  type ViewsMessage,
} from "../shared/channel-protocol.js";
import { manualTimers, testBus } from "./test-utils/bus.js";
import { sendViews, VIEW_DELAY_MS } from "./views.js";

type Message = ViewMessage | ViewsMessage;

const widget = (text: string) => ({ title: "Tasks", rows: [{ left: text }] });

/** A bus with a todo widget and a stash widget whose rows the test sets. */
function session() {
  const bus = testBus();
  const timers = manualTimers();
  const views = viewRegistry(bus);
  const rows = { todo: "write tests", stash: "2 entries" };
  views.define({
    id: "todo.widget",
    kind: "widget",
    title: "Tasks",
    model: () => widget(rows.todo),
  });
  views.define({
    id: "stash.widget",
    kind: "widget",
    title: "Stash",
    model: () => widget(rows.stash),
  });
  const sent: Message[] = [];
  const start = (options: { maxLineBytes?: number; maxViewBytes?: number } = {}) =>
    sendViews({ bus, send: (message) => sent.push(message), timers, ...options });
  return { bus, timers, views, rows, sent, start };
}

describe("sendViews", () => {
  it("keeps the channel's limit at pi-surface's", () => {
    expect(MAX_CHANNEL_VIEW_BYTES).toBe(MAX_VIEW_BYTES);
  });

  it("sends every view at once, by id, then nothing until one changes", () => {
    const { sent, start, timers } = session();
    start();
    expect(sent).toEqual([
      {
        type: "views",
        views: [
          { id: "stash.widget", kind: "widget", title: "Stash", model: widget("2 entries") },
          { id: "todo.widget", kind: "widget", title: "Tasks", model: widget("write tests") },
        ],
      },
    ]);
    timers.advance(10 * VIEW_DELAY_MS);
    expect(sent).toHaveLength(1);
  });

  it("coalesces each view's announcements into one message for that view", () => {
    const { sent, start, timers, views, rows } = session();
    start();
    sent.length = 0;
    rows.todo = "write more tests";
    for (let i = 0; i < 5; i += 1) views.changed("todo.widget");
    rows.stash = "3 entries";
    views.changed("stash.widget");
    views.changed("stash.widget");
    expect(sent).toEqual([]);
    timers.advance(VIEW_DELAY_MS);
    expect(sent).toEqual([
      {
        type: "view",
        id: "todo.widget",
        view: {
          id: "todo.widget",
          kind: "widget",
          title: "Tasks",
          model: widget("write more tests"),
        },
      },
      {
        type: "view",
        id: "stash.widget",
        view: { id: "stash.widget", kind: "widget", title: "Stash", model: widget("3 entries") },
      },
    ]);
    expect(timers.pending()).toBe(0);
  });

  it("times each view on its own, from its first announcement", () => {
    const { sent, start, timers, views, rows } = session();
    start();
    sent.length = 0;
    rows.todo = "a";
    views.changed("todo.widget");
    timers.advance(200);
    rows.stash = "b";
    views.changed("stash.widget");
    // A view that keeps announcing does not hold back its first message.
    views.changed("todo.widget");
    timers.advance(50);
    expect(sent.map((message) => message.type === "view" && message.id)).toEqual(["todo.widget"]);
    rows.todo = "c";
    views.changed("todo.widget");
    timers.advance(200);
    expect(sent.map((message) => message.type === "view" && message.id)).toEqual([
      "todo.widget",
      "stash.widget",
    ]);
    timers.advance(50);
    expect(sent.map((message) => message.type === "view" && message.id)).toEqual([
      "todo.widget",
      "stash.widget",
      "todo.widget",
    ]);
  });

  it("sends nothing for a view that announces without changing", () => {
    const { sent, start, timers, views, rows } = session();
    start();
    views.changed("todo.widget");
    views.changed("stash.widget");
    timers.advance(VIEW_DELAY_MS);
    expect(sent).toHaveLength(1);
    // And a change back to what was sent before is a change again.
    rows.todo = "x";
    views.changed("todo.widget");
    timers.advance(VIEW_DELAY_MS);
    rows.todo = "write tests";
    views.changed("todo.widget");
    timers.advance(VIEW_DELAY_MS);
    expect(sent.slice(1).map((message) => message.type === "view" && message.view?.model)).toEqual([
      widget("x"),
      widget("write tests"),
    ]);
  });

  it("sends a removed view as null once, and a new view when it is defined", () => {
    const { bus, sent, start, timers } = session();
    const remove = defineView(bus, {
      id: "git.widget",
      kind: "widget",
      title: "Git",
      model: () => undefined,
    });
    start();
    expect((sent[0] as ViewsMessage).views.map((view) => [view.id, view.model])).toEqual([
      ["git.widget", null],
      ["stash.widget", widget("2 entries")],
      ["todo.widget", widget("write tests")],
    ]);
    sent.length = 0;
    remove();
    timers.advance(VIEW_DELAY_MS);
    announceView(bus, "git.widget");
    timers.advance(VIEW_DELAY_MS);
    defineView(bus, { id: "job.widget", kind: "widget", title: "Jobs", model: () => widget("1") });
    timers.advance(VIEW_DELAY_MS);
    expect(sent).toEqual([
      { type: "view", id: "git.widget", view: null },
      {
        type: "view",
        id: "job.widget",
        view: { id: "job.widget", kind: "widget", title: "Jobs", model: widget("1") },
      },
    ]);
  });

  it("sends why a view has no model: it threw, was malformed or too large", () => {
    const { bus, sent, start } = session();
    defineView(bus, {
      id: "a.throws",
      kind: "widget",
      title: "Throws",
      model: () => {
        throw new Error("no state yet");
      },
    });
    defineView(bus, {
      id: "b.malformed",
      kind: "widget",
      title: "Malformed",
      model: () => ({ rows: 3 }) as never,
    });
    defineView(bus, {
      id: "c.large",
      kind: "widget",
      title: "Large",
      model: () => widget("x".repeat(2048)),
    });
    start({ maxViewBytes: 1024 });
    expect((sent[0] as ViewsMessage).views.slice(0, 3)).toEqual([
      { id: "a.throws", kind: "widget", title: "Throws", model: null, error: "no state yet" },
      {
        id: "b.malformed",
        kind: "widget",
        title: "Malformed",
        model: null,
        error: 'View "b.malformed" returned a malformed widget model.',
      },
      {
        id: "c.large",
        kind: "widget",
        title: "Large",
        model: null,
        error: "Too large to send: 3 KB, over 1 KB.",
      },
    ]);
  });

  it("sends the views that do not fit one line on their own, right after", () => {
    const { sent, start } = session();
    start({ maxLineBytes: 140 });
    expect(
      sent.map((message) => [
        message.type,
        message.type === "views" ? message.views.length : message.id,
      ]),
    ).toEqual([
      ["views", 1],
      ["view", "todo.widget"],
    ]);
  });

  it("stops listening and drops pending sends when disposed", () => {
    const { sent, start, timers, views, rows } = session();
    const sender = start();
    rows.todo = "changed";
    views.changed("todo.widget");
    sender.dispose();
    sender.dispose();
    timers.advance(VIEW_DELAY_MS);
    views.changed("todo.widget");
    timers.advance(VIEW_DELAY_MS);
    expect(sent).toHaveLength(1);
    expect(timers.pending()).toBe(0);
  });
});
