import { describe, expect, it } from "vitest";
import { fakeEventBus } from "#test-helpers";
import {
  collectViews,
  defineView,
  MAX_VIEW_BYTES,
  MAX_VIEW_ERROR,
  utf8Bytes,
  VIEWS_CHANNEL,
  VIEWS_VERSION,
  type ActionBus,
  type SessionModel,
  type WidgetModel,
} from "#src/index";

const widget = (rows: number, text = "x"): WidgetModel => ({
  title: "W",
  rows: Array.from({ length: rows }, () => ({ left: text })),
});
const session: SessionModel = {
  sessionId: "s1",
  cwd: "/repo",
  status: { kind: "idle", since: 1 },
  startedAt: 1,
};
describe("collectViews", () => {
  it("collects every registered view, sorted, leaving out views with nothing to show", () => {
    const bus = fakeEventBus();
    defineView(bus, { id: "todo.widget", kind: "widget", title: "Tasks", model: () => widget(1) });
    defineView(bus, { id: "system.session", kind: "session", title: "S", model: () => session });
    defineView(bus, { id: "ask.questions", kind: "form", title: "Q", model: () => undefined });
    const before = bus.emitted.length;
    const views = collectViews(bus);
    expect(views).toEqual([
      { id: "system.session", kind: "session", title: "S", model: session },
      { id: "todo.widget", kind: "widget", title: "Tasks", model: widget(1) },
    ]);
    // Reading announces nothing: it only asks on the views channel.
    expect(bus.emitted.length).toBeGreaterThan(before);
    expect(bus.emitted.slice(before).every(([channel]) => channel === VIEWS_CHANNEL)).toBe(true);
  });

  it("reads providers at collection time, keeping no copy", () => {
    const bus = fakeEventBus();
    let rows = 1;
    defineView(bus, { id: "todo.widget", kind: "widget", title: "T", model: () => widget(rows) });
    expect(collectViews(bus)[0]!.model).toEqual(widget(1));
    rows = 2;
    expect(collectViews(bus)[0]!.model).toEqual(widget(2));
  });

  it("isolates failing providers: throwing, non-JSON and wrong-kind models become error entries", () => {
    const bus = fakeEventBus();
    defineView(bus, {
      id: "demo.throws",
      kind: "widget",
      title: "Throws",
      model: () => {
        throw new Error("state not loaded");
      },
    });
    defineView(bus, {
      id: "demo.date",
      kind: "detail",
      title: "Date",
      model: () => ({ title: "x", content: "y", at: new Date() }) as never,
    });
    defineView(bus, {
      id: "demo.wrong",
      kind: "summary",
      title: "Wrong",
      model: () => widget(1) as never,
    });
    defineView(bus, {
      id: "demo.long",
      kind: "widget",
      title: "Long",
      model: () => {
        throw new Error("é".repeat(MAX_VIEW_ERROR * 2));
      },
    });
    defineView(bus, {
      id: "demo.blank",
      kind: "widget",
      title: "Blank",
      model: () => {
        throw new Error("   ");
      },
    });
    defineView(bus, { id: "demo.fine", kind: "widget", title: "Fine", model: () => widget(1) });
    const views = collectViews(bus);
    const errors = Object.fromEntries(views.map((view) => [view.id, view.error]));
    expect(errors).toEqual({
      "demo.blank": 'View "demo.blank" failed.',
      "demo.date": 'View "demo.date" returned a model that is not JSON.',
      "demo.fine": undefined,
      "demo.long": "é".repeat(MAX_VIEW_ERROR),
      "demo.throws": "state not loaded",
      "demo.wrong": 'View "demo.wrong" returned a malformed summary model.',
    });
    expect(views.find((view) => view.id === "demo.fine")!.model).toEqual(widget(1));
  });

  it("works without a system view, and with no views at all", () => {
    const bus = fakeEventBus();
    expect(collectViews(bus)).toEqual([]);
    defineView(bus, { id: "todo.widget", kind: "widget", title: "T", model: () => widget(1) });
    expect(collectViews(bus).map((view) => view.id)).toEqual(["todo.widget"]);
  });

  it("refuses a model over the per-view limit, measured in UTF-8 bytes", () => {
    const bus = fakeEventBus();
    // Under the limit in UTF-16 units, over it in UTF-8 bytes.
    const text = "€".repeat(Math.ceil(MAX_VIEW_BYTES / 3));
    expect(text.length).toBeLessThan(MAX_VIEW_BYTES);
    defineView(bus, { id: "demo.euro", kind: "widget", title: "E", model: () => widget(1, text) });
    defineView(bus, {
      id: "demo.small",
      kind: "widget",
      title: "S",
      model: () => widget(1, "€".repeat(1000)),
    });
    const [euro, small] = collectViews(bus);
    expect(euro).toEqual({
      id: "demo.euro",
      kind: "widget",
      title: "E",
      error: "Too large to send: 257 KB, over 256 KB.",
    });
    expect(small!.model).toBeDefined();
    expect(collectViews(bus, { maxViewBytes: 1000 })[1]!.error).toBe(
      "Too large to send: 3 KB, over 1 KB.",
    );
  });

  it("skips what another library copy lists badly, and throws only when the bus does", () => {
    const bus = fakeEventBus();
    defineView(bus, { id: "todo.widget", kind: "widget", title: "T", model: () => widget(1) });
    bus.on(VIEWS_CHANNEL, (data) => {
      const req = data as { version: number; kind: string; add?: (info: unknown) => void };
      if (req.version !== VIEWS_VERSION || req.kind !== "list") return;
      req.add!({ id: "Bad id", kind: "widget", title: "x" });
      req.add!({ id: "newer.view", kind: "chart", title: "Newer" });
      req.add!({ id: "todo.widget", kind: "widget", title: "Duplicate" });
    });
    expect(collectViews(bus).map((view) => view.title)).toEqual(["T"]);
    const retired: ActionBus = {
      emit: () => {
        throw new Error("ctx is stale");
      },
      on: () => () => {},
    };
    expect(() => collectViews(retired)).toThrow("ctx is stale");
  });
});

describe("byte counts", () => {
  it("counts UTF-8 bytes as TextEncoder does", () => {
    for (const text of ["", "abc", "é", "€", "😀", "a\u{10ffff}b", "\ud800", "x\udc00y", "\ud83d"])
      expect(utf8Bytes(text), JSON.stringify(text)).toBe(new TextEncoder().encode(text).byteLength);
  });
});
