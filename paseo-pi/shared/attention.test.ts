import { attentionRows } from "pi-surface/attention-rows";
import { describe, expect, it } from "vitest";

import { owedIn } from "./attention.js";
import type { ChannelView } from "./channel-protocol.js";

const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  category: "review",
  title: `Review ${id}`,
  state: "ready",
  since: 1,
  ...extra,
});
const attention = (id: string, items: unknown[], total = items.length): ChannelView => ({
  id,
  kind: "attention",
  title: id,
  model: { items, total } as never,
});
const form = (ids: string[]): ChannelView => ({
  id: "ask.questions",
  kind: "form",
  title: "Questions",
  model: {
    questionnaires: ids.map((id) => ({
      id,
      questions: [{ question: "Which?", options: [{ label: "a" }] }],
      submit: { action: "ask.submit" },
      cancel: { action: "ask.cancel" },
    })),
  },
});
const session = (kind: string): ChannelView => ({
  id: "system.session",
  kind: "session",
  title: "Session",
  model: { status: { kind, since: 1 } } as never,
});
const widget: ChannelView = {
  id: "todo.widget",
  kind: "widget",
  title: "T",
  model: { items: [1] },
};

/** What pi-surface's own `attentionRows` counts for the same views. */
const rows = (views: ChannelView[]) => {
  const list = attentionRows({ views: views as never });
  return { blocking: list.blocking, owed: list.owed };
};

describe("what a session owes", () => {
  const cases: Array<[string, ChannelView[]]> = [
    ["nothing", []],
    ["other kinds only", [widget]],
    ["an idle session", [session("idle")]],
    ["a waiting task", [attention("todo.attention", [item("task:limit")])]],
    ["items beyond the list", [attention("git.attention", [item("pr:1")], 12)]],
    ["a count with no list", [attention("git.attention", [], 3)]],
    [
      "two producers",
      [attention("a.attention", [item("x")]), attention("b.attention", [item("y")])],
    ],
    ["an open questionnaire", [form(["call-1", "call-2"]), session("waiting")]],
    ["a dialog", [session("waiting")]],
    ["an empty form", [form([])]],
  ];
  it.each(cases)("counts %s as pi-surface's attentionRows does", (_name, views) => {
    expect(owedIn(views)).toEqual(rows(views));
  });

  it("counts a blocking row or an owed item, and nothing for idle views", () => {
    expect(owedIn([])).toEqual({ blocking: 0, owed: 0 });
    expect(owedIn([session("idle"), widget])).toEqual({ blocking: 0, owed: 0 });
    expect(owedIn([attention("todo.attention", [item("t")])])).toEqual({ blocking: 0, owed: 1 });
    expect(owedIn([session("waiting")])).toEqual({ blocking: 1, owed: 0 });
    expect(owedIn([form(["q"])])).toEqual({ blocking: 1, owed: 0 });
  });

  it("counts nothing for a view that failed or holds nothing", () => {
    expect(
      owedIn([
        { ...attention("git.attention", [item("pr:1")]), error: "Too large" },
        { id: "todo.attention", kind: "attention", title: "T", model: null },
        { id: "x.attention", kind: "attention", title: "X", model: [1, 2] },
        { ...form(["q"]), error: "Too large" },
      ]),
    ).toEqual({ blocking: 0, owed: 0 });
  });
});
