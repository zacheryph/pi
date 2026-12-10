import { describe, expect, it } from "vitest";
import type * as Surface from "pi-surface/model";

import {
  applyViewsEvent,
  detailArgs,
  detailBlocks,
  emptyText,
  explorerStatus,
  explorerTabs,
  firstLineNumber,
  initialTab,
  itemDetail,
  itemLink,
  lineText,
  loadedDetail,
  NO_VIEWS,
  stoppable,
  stopResult,
  SUBAGENT_EXPLORER,
  tabItems,
  titleText,
  toneColor,
  viewRows,
  type ExplorerItem,
  type ExplorerModel,
  type PanelView,
} from "./model.js";
import type * as Local from "./model.js";

const todos: ExplorerModel = {
  title: "Todos",
  noun: ["task", "tasks"],
  items: [
    { id: "a", label: "a: First", badge: { text: "done", tone: "success" } },
    { id: "b", label: [{ text: "b", tone: "accent" }, ": Second"] },
    { id: "c", label: "c: Third", marked: true },
  ],
  tabs: [
    { label: "All", ids: ["a", "b", "c"] },
    { label: "Recent", ids: ["c", "gone", "a"], emptyText: "Nothing recent" },
    { label: "None", ids: [] },
  ],
  initialTab: 1,
  marker: { label: "flagged" },
  loadDetail: { action: "todo.inspect", args: { scope: "all" } },
};

const view = (id: string, kind: string, title: string, model: unknown, error?: string) =>
  ({ id, kind, title, model, ...(error ? { error } : {}) }) satisfies PanelView;

describe("viewRows", () => {
  it("lists explorers, known ones first, then detail views, and skips other kinds", () => {
    const rows = viewRows([
      view("zeta.explorer", "explorer", "Zeta", { title: "Zeta", items: [] }),
      view("help.detail", "detail", "Help", {
        title: { label: "Help", detail: "keys" },
        content: "x",
      }),
      view("todo.widget", "widget", "Todos", { title: "Todos", rows: [] }),
      view("stash.explorer", "explorer", "Stash", {
        title: "Stash",
        noun: ["entry", "entries"],
        items: [{ id: "s", label: "s" }],
      }),
      view("todo.explorer", "explorer", "Todos", todos),
      view("alpha.explorer", "explorer", "Alpha", null),
    ]);
    expect(rows.map((row) => [row.id, row.meta])).toEqual([
      ["todo.explorer", "3 tasks"],
      ["stash.explorer", "1 entry"],
      ["alpha.explorer", "Nothing to show"],
      ["zeta.explorer", "No items"],
      ["help.detail", "Help / keys"],
    ]);
  });

  it("leaves pi-git's explorers to the Git panel", () => {
    const rows = viewRows([
      view("git.prs", "explorer", "Pull requests", { title: "PRs", items: [] }),
      view("git.worktrees", "explorer", "Worktrees", { title: "Worktrees", items: [] }),
      view("stash.explorer", "explorer", "Stash", { title: "Stash", items: [] }),
    ]);
    expect(rows.map((row) => row.id)).toEqual(["stash.explorer"]);
  });

  it("lists a view that failed or cannot be read with why", () => {
    const rows = viewRows([
      view("big.explorer", "explorer", "Big", null, "Too large to keep: 300 KB, over 256 KB."),
      view("odd.explorer", "explorer", "Odd", { title: "Odd", items: [{ label: "no id" }] }),
      view("odd.detail", "detail", "Odd detail", { content: 3 }),
    ]);
    expect(rows.map((row) => [row.id, row.failed, row.meta])).toEqual([
      ["big.explorer", true, "Too large to keep: 300 KB, over 256 KB."],
      ["odd.explorer", true, "Unreadable view"],
      ["odd.detail", true, "Unreadable view"],
    ]);
  });
});

describe("applyViewsEvent", () => {
  const one = view("todo.explorer", "explorer", "Todos", todos);
  const two = view("stash.explorer", "explorer", "Stash", { title: "Stash", items: [] });

  it("takes a session's views, then changes and removals of one view", () => {
    let state = applyViewsEvent(NO_VIEWS, { type: "views", sessionId: "s1", views: [one] });
    state = applyViewsEvent(state, { type: "view", sessionId: "s1", id: two.id, view: two });
    expect(state.views.map((v) => v.id)).toEqual(["todo.explorer", "stash.explorer"]);
    state = applyViewsEvent(state, { type: "view", sessionId: "s1", id: one.id, view: null });
    expect(state).toEqual({ sessionId: "s1", views: [two] });
  });

  it("follows the newest session and ignores the others' events", () => {
    let state = applyViewsEvent(NO_VIEWS, { type: "views", sessionId: "old", views: [one] });
    state = applyViewsEvent(state, { type: "views", sessionId: "new", views: [two] });
    state = applyViewsEvent(state, { type: "view", sessionId: "old", id: one.id, view: one });
    state = applyViewsEvent(state, { type: "closed", sessionId: "old" });
    expect(state).toEqual({ sessionId: "new", views: [two] });
    expect(applyViewsEvent(state, { type: "closed", sessionId: "new" })).toBe(NO_VIEWS);
  });
});

describe("explorers", () => {
  it("opens on the model's tab and lists a tab's items in its order", () => {
    expect(initialTab(todos)).toBe(1);
    expect(initialTab({ ...todos, initialTab: 9 })).toBe(2);
    expect(tabItems(todos, 1).map((item) => item.id)).toEqual(["c", "a"]);
    expect(tabItems(todos, 2)).toEqual([]);
  });

  it("gives an explorer without tabs one tab of every item", () => {
    const plain: ExplorerModel = { title: "Plain", items: todos.items };
    expect(explorerTabs(plain)).toEqual([{ label: "All", ids: ["a", "b", "c"] }]);
    expect(initialTab(plain)).toBe(0);
    expect(tabItems(plain, 0)).toBe(plain.items);
  });

  it("counts what a tab shows and what is marked", () => {
    expect(explorerStatus(todos, 0)).toBe("3 tasks · 1 flagged");
    expect(explorerStatus(todos, 1)).toBe("2 of 3 tasks · 1 flagged");
    expect(explorerStatus({ title: "One", items: [todos.items[0]!] }, 0)).toBe("1 item");
  });

  it("says why a tab is empty", () => {
    expect(emptyText(todos, 1)).toBe("Nothing recent");
    expect(emptyText(todos, 2)).toBe("No tasks");
    expect(emptyText({ ...todos, emptyText: "Nothing yet" }, 2)).toBe("Nothing yet");
  });

  it("opens an item through the view's action only when the panel can run one", () => {
    const item = { id: "a", label: "a", detail: "Inline" };
    expect(itemDetail(todos, item, true)).toEqual({ kind: "action", action: todos.loadDetail });
    expect(itemDetail(todos, item, false)).toEqual({
      kind: "blocks",
      blocks: [{ text: "Inline" }],
    });
    expect(itemDetail(todos, { id: "b", label: "b" }, false)).toEqual({ kind: "unavailable" });
    expect(itemDetail({ title: "x", items: [] }, { id: "b", label: "b" }, true)).toEqual({
      kind: "none",
    });
    expect(detailArgs(todos.loadDetail!, "a")).toEqual({ scope: "all", id: "a" });
    expect(detailArgs({ action: "stash.inspect" }, "s")).toEqual({ id: "s" });
  });
});

describe("text", () => {
  it("reads lines and titles as text", () => {
    expect(lineText([{ text: "b", tone: "accent" }, ": Second"])).toBe("b: Second");
    expect(lineText("plain")).toBe("plain");
    expect(titleText({ label: "Git", detail: "main" })).toBe("Git / main");
    expect(titleText({ label: "Git" })).toBe("Git");
  });

  it("colors a tone from the theme", () => {
    const colors = {
      foreground: "fg",
      foregroundMuted: "muted",
      accent: "accent",
      statusSuccess: "ok",
      statusWarning: "warn",
      statusDanger: "bad",
    };
    expect(
      (
        ["default", "accent", "muted", "dim", "success", "warning", "error", undefined] as const
      ).map((tone) => toneColor(tone, colors)),
    ).toEqual(["fg", "accent", "muted", "muted", "ok", "warn", "bad", "fg"]);
  });
});

describe("loadedDetail", () => {
  it("shows what the action resolved to as blocks", () => {
    expect(loadedDetail({ ok: true, result: [{ heading: "Task" }, { text: "Body" }] })).toEqual({
      kind: "blocks",
      blocks: [{ heading: "Task" }, { text: "Body" }],
    });
    expect(loadedDetail({ ok: true, result: "Plain" })).toEqual({
      kind: "blocks",
      blocks: [{ text: "Plain" }],
    });
    expect(loadedDetail({ ok: true })).toEqual({ kind: "blocks", blocks: [] });
  });

  it("says what went wrong, and offers a retry only when one may help", () => {
    const read = (code: string) => loadedDetail({ ok: false, code, error: "No stash entry x." });
    expect(read("not-running")).toMatchObject({ kind: "error", retry: false });
    expect(read("not-running")).toHaveProperty("text", expect.stringMatching(/isn't running/));
    for (const code of ["unavailable", "timeout", "lost", "failed"])
      expect(read(code)).toMatchObject({ kind: "error", retry: true });
    expect(read("failed")).toEqual({
      kind: "error",
      text: "Pi couldn't load the details: No stash entry x.",
      retry: true,
    });
  });
});

describe("detailBlocks", () => {
  it("keeps the blocks it knows and drops malformed ones", () => {
    expect(detailBlocks("Just text")).toEqual([{ text: "Just text" }]);
    expect(
      detailBlocks([
        { heading: "Task" },
        { fields: [["Status", { text: "done", tone: "success" }]] },
        { fields: [["Broken"]] },
        { bullets: ["one", "two"] },
        { lines: ["a", "b"], numbered: 10 },
        { text: "Note", tone: "muted" },
        { image: "x" },
        "loose",
      ]),
    ).toEqual([
      { heading: "Task" },
      { fields: [["Status", { text: "done", tone: "success" }]] },
      { bullets: ["one", "two"] },
      { lines: ["a", "b"], numbered: 10 },
      { text: "Note", tone: "muted" },
    ]);
    expect(detailBlocks(42)).toEqual([]);
  });

  it("numbers preformatted lines from where the block says", () => {
    expect(firstLineNumber({ numbered: true })).toBe(1);
    expect(firstLineNumber({ numbered: 12 })).toBe(12);
    expect(firstLineNumber({ numbered: false })).toBeNull();
    expect(firstLineNumber({})).toBeNull();
  });
});

describe("stopping a subagent", () => {
  const item = (badge?: ExplorerItem["badge"]): ExplorerItem => ({
    id: "a1",
    label: "Explore",
    ...(badge ? { badge } : {}),
  });

  it("offers Stop on pi-subagent's items that run in this Pi, and nowhere else", () => {
    const live = item({ text: "running", tone: "accent", live: { text: "stopped" } });
    expect(stoppable(SUBAGENT_EXPLORER, live)).toBe(true);
    expect(stoppable(SUBAGENT_EXPLORER, item({ text: "done", tone: "success" }))).toBe(false);
    expect(stoppable(SUBAGENT_EXPLORER, item())).toBe(false);
    expect(stoppable("todo.explorer", live)).toBe(false);
  });

  it("reads what subagent.stop answered, and says what went wrong as other actions do", () => {
    expect(stopResult({ ok: true, result: { id: "a1", stopped: true } })).toEqual({
      kind: "stopped",
    });
    expect(stopResult({ ok: true, result: { id: "a1", stopped: false } })).toEqual({
      kind: "done",
      text: "It had already finished.",
    });
    expect(stopResult({ ok: false, code: "failed", error: "No subagent a1." })).toEqual({
      kind: "error",
      text: "Pi couldn't stop the subagent: No subagent a1.",
    });
    expect(stopResult({ ok: false, code: "not-running", error: "" })).toEqual({
      kind: "error",
      text: "Pi isn't running for this agent. Send it a message or open it again to stop it.",
    });
    expect(stopResult({ ok: false, code: "timeout", error: "" })).toEqual({
      kind: "error",
      text: "Pi didn't answer in time.",
    });
  });
});

// ---------------------------------------------------------------------------------------------
// The local copies of pi-surface's model types, checked against the real ones at compile time
// (`npm run typecheck` compiles this file with pi-surface in reach; the client bundle can't).
// ---------------------------------------------------------------------------------------------

/** `true` when every `From` is a `To`; anything else fails to compile where it is asserted. */
type Fits<From, To> = [From] extends [To] ? true : false;
/** Both ways: the copy reads every real value, and a value it builds is a real one. */
type Same<A, B> = Fits<A, B> extends true ? Fits<B, A> : false;

describe("the local model types", () => {
  it("stay in step with pi-surface's", () => {
    const sameWay: [
      Same<Surface.Tone, Local.Tone>,
      Same<Surface.StateIcon, Local.StateIcon>,
      Same<Surface.Span, Local.Span>,
      Same<Surface.Line, Local.Line>,
      Same<Surface.Badge, Local.Badge>,
      Same<Surface.Title, Local.Title>,
      Same<Surface.Block, Local.Block>,
      Same<Surface.DetailContent, Local.DetailContent>,
      Same<Surface.DetailModel, Local.DetailModel>,
      Same<Surface.ExplorerItem, Local.ExplorerItem>,
      Same<Surface.ExplorerTab, Local.ExplorerTab>,
    ] = [true, true, true, true, true, true, true, true, true, true, true];
    // Models with action references are only read: their arguments are pi-surface's JSON, which
    // the panel passes back untouched, so a real model must fit the copy, not the reverse.
    const readOnly: [
      Fits<Surface.ActionRef, Local.ActionRef>,
      Fits<Surface.ExplorerModel, Local.ExplorerModel>,
    ] = [true, true];
    expect([...sameWay, ...readOnly].every(Boolean)).toBe(true);
  });
});

describe("itemLink", () => {
  it("is the first field of an item's own detail that is a bare https URL", () => {
    const pr: ExplorerItem = {
      id: "pr",
      label: "#1",
      detail: [
        { text: "https://example.com/not-a-field" },
        { fields: [["Note", "see https://example.com/inline"]] },
        {
          fields: [
            ["URL", [{ text: "https://github.com/o/r/pull/1", tone: "accent" }]],
            ["Other", "https://github.com/o/r/pull/2"],
          ],
        },
      ],
    };
    expect(itemLink(pr)).toBe("https://github.com/o/r/pull/1");
  });

  it("is none for other schemes, detail loaded on request or no detail", () => {
    const with_ = (value: string): ExplorerItem => ({
      id: "x",
      label: "x",
      detail: [{ fields: [["URL", value]] }],
    });
    expect(itemLink(with_("http://example.com"))).toBeUndefined();
    expect(itemLink(with_("javascript:alert(1)"))).toBeUndefined();
    expect(itemLink(with_("https://example.com/a b"))).toBeUndefined();
    expect(itemLink({ id: "x", label: "x", detail: "https://example.com" })).toBeUndefined();
    expect(itemLink({ id: "x", label: "x" })).toBeUndefined();
  });
});
