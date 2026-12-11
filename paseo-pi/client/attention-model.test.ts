import type * as SurfaceAttention from "pi-surface/attention";
import { attentionRows } from "pi-surface/attention-rows";
import type * as SurfaceForm from "pi-surface/form";
import { describe, expect, it } from "vitest";

import {
  agentList,
  agentPillText,
  agentRows,
  ago,
  applyAttentionEvent,
  attentionList,
  canAnswer,
  canDismiss,
  canLoadDetail,
  canReply,
  choose,
  complete,
  countText,
  emptyDrafts,
  findItem,
  nextSelection,
  NO_ENTRIES,
  outcomeText,
  panelItem,
  panelSelection,
  replyArgs,
  rowMeta,
  stateText,
  stepSelection,
  toAnswer,
  type AgentEntry,
  type AttentionRow,
  type AttentionView,
} from "./attention-model.js";
import type * as Local from "./attention-model.js";

const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  category: "task",
  title: `Task ${id}`,
  state: "ready",
  since: 10,
  reply: { action: "todo.unblock", args: { key: id } },
  dismiss: { action: "todo.dismiss", args: { key: id } },
  ...extra,
});
const attention = (id: string, items: unknown[], total = items.length): AttentionView => ({
  id,
  kind: "attention",
  title: id,
  model: { items, total },
});
const questionnaire = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  questions: [
    { question: "Which attempt limit?", options: [{ label: "5" }, { label: "8" }] },
    { question: "Anything else?", options: [] },
  ],
  submit: { action: "ask.submit", args: { id } },
  cancel: { action: "ask.cancel", args: { id } },
  ...extra,
});
const form = (...questionnaires: unknown[]): AttentionView => ({
  id: "ask.questions",
  kind: "form",
  title: "Questions",
  model: { questionnaires },
});
const waiting: AttentionView = {
  id: "system.session",
  kind: "session",
  title: "Session",
  model: { status: { kind: "waiting", title: "Allow rm?", since: 5 } },
};
const entry = (agentId: string, views: AttentionView[], extra: Partial<AgentEntry> = {}) =>
  ({ agentId, state: "live", running: true, sessionId: "s", views, ...extra }) as AgentEntry;

describe("the attention rows", () => {
  it("are pi-surface's attentionRows for each agent, keyed by agent", () => {
    const cases: AttentionView[][] = [
      [attention("todo.attention", [item("a"), item("b", { state: "stale", since: 1 })], 5)],
      [form(questionnaire("q1"), questionnaire("q2", { title: "Release", openedAt: 3 })), waiting],
      [
        waiting,
        attention("git.attention", [
          item("pr", { category: "review", link: { url: "https://x.test/1", label: "PR" } }),
        ]),
      ],
      [attention("bad.attention", [item("x", { link: { url: "http://x.test", label: "PR" } })])],
      [{ ...attention("broken.attention", []), error: "too large", model: null }],
    ];
    for (const views of cases) {
      const ours = agentRows(entry("a1", views));
      const theirs = attentionRows({ views: views as never });
      expect({ blocking: ours.blocking, owed: ours.owed, more: ours.more }).toEqual({
        blocking: theirs.blocking,
        owed: theirs.owed,
        more: theirs.more,
      });
      expect(ours.failed.map(({ viewId }) => viewId)).toEqual(theirs.failed);
      expect(
        ours.rows.map(({ key, kind, category, title, reason, state, since, link }) => ({
          key,
          kind,
          category,
          title,
          reason,
          state,
          since,
          link,
        })),
      ).toEqual(
        theirs.rows.map(({ key, kind, category, title, reason, state, since, link }) => ({
          key: `a1/${key}`,
          kind,
          category,
          title,
          reason,
          state,
          since,
          link,
        })),
      );
    }
  });

  it("carry what each row offers, live or saved", () => {
    const live = agentRows(
      entry("a1", [
        form(questionnaire("q1")),
        attention("t.attention", [item("t", { loadDetail: { action: "todo.inspect" } })]),
      ]),
    );
    const [question, task] = live.rows as [AttentionRow, AttentionRow];
    expect(question.questionnaire?.questions).toHaveLength(2);
    expect([canAnswer(question), canReply(question), canDismiss(question)]).toEqual([
      true,
      false,
      false,
    ]);
    expect([canReply(task), canDismiss(task), canLoadDetail(task)]).toEqual([true, true, true]);
    // Saved: replies and dismissals still go (they reopen the agent); details don't load.
    const saved = agentRows(
      entry(
        "a1",
        [attention("t.attention", [item("t", { loadDetail: { action: "todo.inspect" } })])],
        { state: "saved", running: false },
      ),
    );
    const [stopped] = saved.rows as [AttentionRow];
    expect([canReply(stopped), canDismiss(stopped), canLoadDetail(stopped)]).toEqual([
      true,
      true,
      false,
    ]);
    expect(rowMeta(stopped, 10 + 5 * 60_000)).toBe(
      "Raised 5m ago · Pi stopped: acting on it reopens the agent",
    );
    expect(rowMeta(question, 0)).toBe("");
    expect([stateText(question), stateText(task)]).toEqual(["Blocking", "Ready"]);
    expect(replyArgs(task.reply!, "  eight  ")).toEqual({ key: "t", text: "eight" });
  });

  it("merge every agent's in one order, and count them", () => {
    let entries = NO_ENTRIES;
    entries = applyAttentionEvent(entries, {
      type: "agent",
      ...entry("a2", [attention("t.attention", [item("old", { since: 1 })])], {
        state: "saved",
        running: false,
      }),
    });
    entries = applyAttentionEvent(entries, {
      type: "agent",
      ...entry("a1", [
        form(questionnaire("q", { openedAt: 50 })),
        attention("t.attention", [item("new", { since: 20 })], 3),
      ]),
    });
    const list = attentionList(entries);
    expect(list.rows.map(({ key }) => key)).toEqual([
      "a1/ask.questions/q",
      "a2/t.attention/old",
      "a1/t.attention/new",
    ]);
    expect([list.blocking, list.owed, list.more]).toEqual([1, 4, 2]);
    expect(countText(list)).toBe("5");
    expect(countText({ blocking: 0, owed: 0 })).toBeNull();
    expect(countText({ blocking: 100, owed: 1 })).toBe("99+");
    expect(agentPillText(agentRows(entries.get("a1")!))).toBe("4 need you");
    expect(agentPillText(agentRows(entry("a3", [form(questionnaire("q"))])))).toBe("1 question");
    expect(agentPillText(agentRows(entry("a4", [attention("t.attention", [item("x")])])))).toBe(
      "1 needs you",
    );
    expect(agentPillText(agentRows(entry("a5", [])))).toBeNull();
    entries = applyAttentionEvent(entries, { type: "removed", agentId: "a1" });
    expect([...entries.keys()]).toEqual(["a2"]);
  });
});

describe("the selection", () => {
  const rows = (...keys: string[]) => keys.map((key) => ({ key }) as AttentionRow);

  it("keeps a notification target through the initial empty and partial agent lists", () => {
    for (const wide of [false, true]) {
      const target = "a2/ask.questions/q1";
      let selected = nextSelection([], [], target, wide, target);
      expect(selected).toBe(target);
      selected = nextSelection([], rows("other"), selected, wide, target);
      expect(selected).toBe(target);
      selected = nextSelection(rows("other"), rows("other", target), selected, wide, target);
      expect(selected).toBe(target);
      // Once found, normal selection resumes: answering it moves to the remaining row.
      expect(nextSelection(rows("other", target), rows("other"), selected, wide)).toBe("other");
      // Choosing a different row or Back overrides the pending notification target.
      expect(nextSelection([], rows("other"), "other", wide)).toBe("other");
      expect(nextSelection([], rows("other"), null, false)).toBeNull();
    }
  });

  it("keeps its row, moves to the next when it goes, and starts on the first only when asked", () => {
    const before = rows("a", "b", "c");
    expect(nextSelection(before, rows("a", "b", "c"), "b", false)).toBe("b");
    expect(nextSelection(before, rows("a", "c"), "b", false)).toBe("c");
    expect(nextSelection(before, rows("a"), "c", false)).toBe("a");
    expect(nextSelection(before, rows(), "a", true)).toBeNull();
    expect(nextSelection(before, rows("x", "y"), null, true)).toBe("x");
    expect(nextSelection(before, rows("x", "y"), null, false)).toBeNull();
    // A key from a notification, for a row not there (yet): the first, on a wide screen.
    expect(nextSelection([], rows("x"), "gone", true)).toBe("x");
  });
});

describe("the agent panel's items", () => {
  const entries = applyAttentionEvent(
    applyAttentionEvent(NO_ENTRIES, {
      type: "agent",
      ...entry("a1", [
        attention("todo.attention", [item("t1", { since: 30 }), item("t2", { since: 20 })]),
        attention("git.attention", [item("t1", { category: "review", since: 40 })]),
      ]),
    }),
    { type: "agent", ...entry("a2", [attention("todo.attention", [item("other")])]) },
  );
  const rows = agentList(entries, "a1").rows;

  it("lists only that agent's rows, and none for an agent that owes nothing", () => {
    expect(rows.map((row) => row.key)).toEqual([
      "a1/todo.attention/t2",
      "a1/todo.attention/t1",
      "a1/git.attention/t1",
    ]);
    expect(agentList(entries, "a3")).toEqual({
      rows: [],
      blocking: 0,
      owed: 0,
      more: 0,
      failed: [],
    });
  });

  it("reads the item parameter, trimmed, and none when it is missing or blank", () => {
    expect(panelItem(" a1/todo.attention/t1 ")).toBe("a1/todo.attention/t1");
    expect(panelItem(undefined)).toBeNull();
    expect(panelItem("")).toBeNull();
    expect(panelItem("  ")).toBeNull();
  });

  it("finds a named item by its key, its view and id, or its id alone", () => {
    expect(findItem(rows, "a1/git.attention/t1")).toBe("a1/git.attention/t1");
    expect(findItem(rows, "git.attention/t1")).toBe("a1/git.attention/t1");
    // A bare id two views share: the first in the list's order.
    expect(findItem(rows, "t1")).toBe("a1/todo.attention/t1");
    expect(findItem(rows, "a2/todo.attention/other")).toBeNull();
  });

  it("opens on the named item, even when it is not the first", () => {
    expect(panelSelection([], rows, null, "a1/git.attention/t1", true)).toBe("a1/git.attention/t1");
    expect(panelSelection([], rows, "a1/todo.attention/t2", "git.attention/t1", true)).toBe(
      "a1/git.attention/t1",
    );
  });

  it("waits for a named item while the subscription is still sending, then falls back", () => {
    expect(panelSelection([], [], null, "a1/todo.attention/t1", false)).toBeNull();
    expect(panelSelection([], rows, null, "a1/todo.attention/gone", false)).toBeNull();
    // Once settled, an item that is not there (answered, dismissed) opens the agent's first.
    expect(panelSelection([], rows, null, "a1/todo.attention/gone", true)).toBe(
      "a1/todo.attention/t2",
    );
    expect(panelSelection([], rows, null, null, true)).toBe("a1/todo.attention/t2");
  });

  it("selects nothing for an agent with no items", () => {
    expect(panelSelection([], [], null, "a1/todo.attention/t1", true)).toBeNull();
    expect(panelSelection([], [], null, null, true)).toBeNull();
    // Its last item went: nothing left to show.
    expect(panelSelection(rows.slice(0, 1), [], rows[0]!.key, null, true)).toBeNull();
  });

  it("keeps its row as the list changes, and moves to the next when it goes", () => {
    const [, second, third] = rows.map((row) => row.key);
    expect(panelSelection(rows, rows, second!, null, true)).toBe(second);
    expect(panelSelection(rows, [rows[0]!, rows[2]!], second!, null, true)).toBe(third);
  });

  it("steps to the item before or after, and stops at either end", () => {
    const [first, second, third] = rows.map((row) => row.key);
    expect(stepSelection(rows, second!, 1)).toBe(third);
    expect(stepSelection(rows, second!, -1)).toBe(first);
    expect(stepSelection(rows, third!, 1)).toBeNull();
    expect(stepSelection(rows, first!, -1)).toBeNull();
    expect(stepSelection(rows, null, 1)).toBeNull();
  });
});

describe("answering a questionnaire", () => {
  it("builds the answer pi-ask takes from each question's choices and text", () => {
    const [question] = agentRows(entry("a1", [form(questionnaire("q1"))])).rows as [AttentionRow];
    let drafts = emptyDrafts(question.questionnaire!);
    expect(complete(drafts)).toBe(false);
    drafts = [choose(drafts[0]!, 1, false), { options: [], text: "  no  " }];
    expect(complete(drafts)).toBe(true);
    expect(choose(drafts[0]!, 0, false).options).toEqual([0]);
    expect(choose(drafts[0]!, 1, false).options).toEqual([]);
    expect(choose(choose({ options: [], text: "" }, 2, true), 0, true).options).toEqual([0, 2]);
    expect(toAnswer(drafts, " thanks ")).toEqual({
      answers: [
        { questionIndex: 0, optionIndexes: [1] },
        { questionIndex: 1, text: "no" },
      ],
      globalNote: "thanks",
    });
  });

  it("says why an action was refused", () => {
    expect(outcomeText({ ok: true })).toBeNull();
    expect(outcomeText({ ok: false, code: "unavailable", error: "x" })).toMatch(/connected yet/);
    expect(outcomeText({ ok: false, code: "failed", error: "no such item" })).toBe(
      "Pi refused: no such item",
    );
    expect(ago(0, 3 * 3_600_000)).toBe("3h ago");
  });
});

// The local copies, checked against pi-surface's own types at compile time.
type Fits<From, To> = [From] extends [To] ? true : false;
type Same<A, B> = Fits<A, B> extends true ? Fits<B, A> : false;

describe("the local attention and form types", () => {
  it("stay in step with pi-surface's", () => {
    const sameWay: [
      Same<SurfaceAttention.AttentionLink, Local.AttentionLink>,
      Same<SurfaceForm.FormOption, Local.FormOption>,
      Same<SurfaceForm.FormQuestion, Local.FormQuestion>,
      Same<SurfaceForm.FormQuestionAnswer, Local.FormQuestionAnswer>,
      Same<SurfaceForm.FormAnswer, Local.FormAnswer>,
    ] = [true, true, true, true, true];
    // Read only: their action references carry pi-surface's JSON, passed back untouched.
    const readOnly: [
      Fits<SurfaceAttention.AttentionItem, Local.AttentionItem>,
      Fits<SurfaceAttention.AttentionModel, Local.AttentionModel>,
      Fits<SurfaceForm.FormQuestionnaire, Local.FormQuestionnaire>,
    ] = [true, true, true];
    expect([...sameWay, ...readOnly].every(Boolean)).toBe(true);
  });
});
