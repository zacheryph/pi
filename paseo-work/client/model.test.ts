import { describe, expect, it } from "vitest";

import type { WorkQuestion, WorkRow } from "../shared/rows.ts";
import {
  ago,
  answerText,
  applyWorkEvent,
  choose,
  complete,
  countText,
  emptyDrafts,
  kindLabel,
  NO_ROWS,
  nextSelection,
  outcomeText,
  permissionButtons,
  rowIcon,
  rowMeta,
  stateText,
  summaryText,
  toResponse,
  workList,
} from "./model.ts";

const row = (key: string, extra: Partial<WorkRow> = {}): WorkRow => ({
  key,
  agentId: "a",
  workspaceId: "ws",
  source: "paseo",
  kind: "question",
  title: key,
  since: 1,
  blocking: true,
  capabilities: ["answer"],
  ...extra,
});
const owed = (key: string, extra: Partial<WorkRow> = {}) =>
  row(key, { source: "pi", kind: "owed", blocking: false, capabilities: [], ...extra });

describe("the rows work.watch sends", () => {
  it("replaces them on a snapshot and patches them on a change", () => {
    let rows = applyWorkEvent(NO_ROWS, { type: "snapshot", rows: [row("q"), owed("o")] });
    expect([...rows.keys()]).toEqual(["q", "o"]);
    rows = applyWorkEvent(rows, {
      type: "changed",
      upsert: [row("q", { title: "Changed" }), row("p", { kind: "permission" })],
      remove: ["o"],
    });
    expect([...rows.values()].map((each) => each.title)).toEqual(["Changed", "p"]);
  });

  it("lists blocking rows first, then by kind, oldest first, and counts them", () => {
    const rows = applyWorkEvent(NO_ROWS, {
      type: "snapshot",
      rows: [
        owed("o1", { since: 1 }),
        row("e", { kind: "error", blocking: false, since: 0 }),
        row("p", { kind: "permission", since: 0 }),
        row("q2", { since: 5 }),
        row("q1", { since: 3 }),
        owed("o0", { since: 0, stale: true }),
      ],
    });
    const list = workList(rows);
    expect(list.rows.map((each) => each.key)).toEqual(["q1", "q2", "p", "e", "o1", "o0"]);
    expect([list.blocking, list.other]).toEqual([3, 3]);
    expect(countText(list)).toBe("6");
    expect(countText(workList(NO_ROWS))).toBeNull();
    expect(summaryText(list.rows)).toBe("3 waiting · 1 error · 2 owed");
    expect(summaryText([])).toBeNull();
  });
});

describe("selection", () => {
  const a = row("a");
  const b = row("b");
  const c = row("c");
  it("keeps the selected row, or takes the next when it goes", () => {
    expect(nextSelection([a, b, c], [a, b, c], "b", true)).toBe("b");
    expect(nextSelection([a, b, c], [a, c], "b", true)).toBe("c");
    expect(nextSelection([a, b, c], [a, b], "c", true)).toBe("b");
    expect(nextSelection([], [a, b], null, true)).toBe("a");
    expect(nextSelection([], [a, b], null, false)).toBeNull();
    expect(nextSelection([], [], null, true, "later")).toBe("later");
  });
});

describe("how a row reads", () => {
  it("names its kind, state, icon and age", () => {
    expect(kindLabel(row("q"))).toBe("Question");
    expect(kindLabel(owed("o", { category: "review" }))).toBe("Review");
    expect(kindLabel(owed("o", { category: "deploy" }))).toBe("Deploy");
    expect(stateText(row("q"))).toBe("Blocking");
    expect(stateText(row("e", { kind: "error", blocking: false }))).toBe("Error");
    expect(stateText(owed("o", { stale: true }))).toBe("Stale");
    expect(stateText(owed("o"))).toBe("Ready");
    expect(rowIcon(owed("o", { category: "review" }))).toBe("GitPullRequest");
    expect(rowIcon(owed("o", { category: "new" }))).toBe("CircleAlert");
    expect(ago(0, 30_000)).toBe("just now");
    expect(ago(0, 5 * 60_000)).toBe("5m ago");
    expect(ago(0, 3 * 3_600_000)).toBe("3h ago");
    expect(ago(0, 2 * 86_400_000)).toBe("2d ago");
    expect(rowMeta(row("q", { since: 0 }), 120_000)).toBe("Asked 2m ago");
    expect(rowMeta(owed("o", { since: 0 }), 0)).toBe("Raised just now");
  });

  it("offers a permission's own buttons, or Allow and Deny", () => {
    const actions = [{ id: "x", label: "Allow once", behavior: "allow" as const }];
    expect(permissionButtons(row("p", { kind: "permission", actions }))).toEqual(actions);
    expect(permissionButtons(row("p", { kind: "permission" })).map((b) => b.label)).toEqual([
      "Allow",
      "Deny",
    ]);
  });

  it("says why an answer was refused", () => {
    expect(outcomeText({ ok: true })).toBeNull();
    expect(outcomeText({ ok: false, code: "gone", error: "" })).toMatch(/no longer needs you/);
    expect(outcomeText({ ok: false, code: "failed", error: "boom" })).toBe("Paseo refused: boom");
  });
});

describe("answering questions", () => {
  const questions: WorkQuestion[] = [
    {
      question: "Which queue?",
      header: "Queue",
      options: [{ label: "worker" }, { label: "dead-letter" }],
      multiSelect: false,
    },
    {
      question: "Which environments?",
      header: "Envs",
      options: [{ label: "dev" }, { label: "staging" }, { label: "prod" }],
      multiSelect: true,
    },
    { question: "Anything else?", header: "Details", options: [], multiSelect: false },
  ];

  it("chooses one option, or several for a multi-select question", () => {
    const [draft] = emptyDrafts(questions);
    expect(choose(choose(draft!, 1, false), 0, false).options).toEqual([0]);
    expect(choose(choose(draft!, 1, false), 1, false).options).toEqual([]);
    expect(choose(choose(draft!, 2, true), 0, true).options).toEqual([0, 2]);
    expect(choose(choose(draft!, 2, true), 2, true).options).toEqual([]);
  });

  it("is complete once every question has a choice or words", () => {
    const drafts = emptyDrafts(questions);
    expect(complete(drafts)).toBe(false);
    expect(
      complete([
        { options: [0], text: "", note: "" },
        { options: [], text: "all", note: "" },
        { options: [], text: "no", note: "" },
      ]),
    ).toBe(true);
    expect(complete([])).toBe(false);
  });

  it("writes answers as Paseo's chat does: typed words replace or follow the choices", () => {
    expect(answerText(questions[0]!, { options: [1], text: "", note: "" })).toBe("dead-letter");
    expect(answerText(questions[0]!, { options: [1], text: " mine ", note: "" })).toBe("mine");
    expect(answerText(questions[1]!, { options: [0, 2], text: "qa", note: "" })).toBe(
      "dev, prod, qa",
    );
  });

  it("sends answers and notes keyed by header, and the note for the whole", () => {
    expect(
      toResponse(
        questions,
        [
          { options: [0], text: "", note: " small first " },
          { options: [1, 2], text: "", note: " " },
          { options: [], text: "Nothing", note: "" },
        ],
        "  thanks ",
      ),
    ).toEqual({
      type: "answers",
      answers: { Queue: "worker", Envs: "staging, prod", Details: "Nothing" },
      notes: { Queue: "small first" },
      note: "thanks",
    });
    expect(toResponse(questions.slice(0, 1), [{ options: [1], text: "", note: "" }])).toEqual({
      type: "answers",
      answers: { Queue: "dead-letter" },
    });
  });
});
