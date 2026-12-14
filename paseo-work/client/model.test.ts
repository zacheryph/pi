import { describe, expect, it } from "vitest";

import type { WorkQuestion, WorkRow } from "../shared/rows.ts";
import {
  agentPillText,
  agentRows,
  ago,
  answerText,
  applyWorkEvent,
  choose,
  complete,
  checksText,
  countText,
  detailText,
  emptyDrafts,
  foldedInto,
  kindLabel,
  prName,
  prSections,
  reviewText,
  NO_ROWS,
  nextSelection,
  notificationTarget,
  outcomeText,
  permissionButtons,
  pillParams,
  replyArgs,
  rowControls,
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

describe("an agent's composer pill", () => {
  const rows = [
    owed("o1", { agentId: "a" }),
    row("q1", { agentId: "a" }),
    row("q2", { agentId: "b" }),
    row("p1", { agentId: "a", kind: "permission" }),
  ];

  it("lists the agent's rows in list order, blocking first", () => {
    expect(agentRows(rows, "a").map((each) => each.key)).toEqual(["q1", "p1", "o1"]);
    expect(agentRows(rows, "b").map((each) => each.key)).toEqual(["q2"]);
    expect(agentRows(rows, "none")).toEqual([]);
  });

  it("says how much the agent needs, and shows nothing with no row", () => {
    expect(agentPillText([])).toBeNull();
    expect(agentPillText(agentRows(rows, "b"))).toBe("1 question");
    expect(agentPillText([row("q1"), row("q2")])).toBe("2 questions");
    expect(agentPillText([owed("o1")])).toBe("1 needs you");
    expect(agentPillText(agentRows(rows, "a"))).toBe("3 need you");
  });

  it("opens the Work screen at the agent's first row", () => {
    expect(pillParams(agentRows(rows, "a"), "p1")).toEqual({ item: "q1", press: "p1" });
    expect(pillParams(agentRows(rows, "a")).press).not.toBe(pillParams(agentRows(rows, "a")).press);
    expect(pillParams([])).toEqual({});
  });

  it("reads a push: the row it names, else its agent, else nothing", () => {
    expect(notificationTarget({ kind: "work", agentId: "a", key: "a/permission/q1" })).toEqual({
      type: "row",
      key: "a/permission/q1",
    });
    expect(notificationTarget({ agentId: "a" })).toEqual({ type: "agent", agentId: "a" });
    expect(notificationTarget({ kind: "work", key: 3 })).toBeNull();
    expect(notificationTarget(undefined)).toBeNull();
  });
});

describe("what a row's capabilities draw", () => {
  const link = { panelId: "personal-pi/attention", params: { agentId: "a", item: "1" } };

  it("draws a control for each capability the row declares, and nothing else", () => {
    expect(rowControls(row("q"))).toEqual({
      answer: true,
      reply: false,
      dismiss: false,
      open: false,
      loadDetail: false,
      deepLink: false,
    });
    expect(
      rowControls(
        owed("o", { capabilities: ["reply", "dismiss", "open", "loadDetail"], deepLink: link }),
      ),
    ).toEqual({
      answer: false,
      reply: true,
      dismiss: true,
      open: true,
      loadDetail: true,
      deepLink: false,
    });
  });

  it("falls back to the deep link for an owed row whose source cannot reply and dismiss", () => {
    expect(rowControls(owed("o", { deepLink: link })).deepLink).toBe(true);
    expect(rowControls(owed("o", { capabilities: ["reply"], deepLink: link })).deepLink).toBe(true);
    expect(rowControls(owed("o", { capabilities: ["dismiss"], deepLink: link })).deepLink).toBe(
      true,
    );
    expect(rowControls(owed("o", { deepLink: link, workspaceId: "" })).deepLink).toBe(false);
  });

  it("builds a reply's arguments and a loaded detail's text", () => {
    expect(replyArgs("  yes, go  ")).toEqual({ text: "yes, go" });
    expect(detailText("  the diff ")).toBe("the diff");
    expect(detailText({ lines: 2 })).toBe('{\n  "lines": 2\n}');
    expect(detailText(undefined)).toBe("");
    expect(detailText("x".repeat(5_000))).toHaveLength(4_000);
  });
});

describe("pull request rows", () => {
  const pr = (key: string, group: NonNullable<WorkRow["pr"]>["group"], extra = {}): WorkRow =>
    row(key, {
      agentId: "",
      source: "pr",
      kind: "pr",
      blocking: false,
      capabilities: [],
      pr: {
        group,
        state: group === "draft" ? "draft" : group === "merged" ? "merged" : "open",
        workspaceIds: ["w"],
        number: 7,
        repo: "acme/repo",
        workspaceName: "feature",
        draft: false,
        conflicting: false,
        agentIds: [],
        reviews: [],
        ...extra,
      },
    });
  const snapshot = (...rows: WorkRow[]) => applyWorkEvent(NO_ROWS, { type: "snapshot", rows });

  it("lists them last by group, and counts none of them as needing you", () => {
    const rows = snapshot(pr("d", "draft"), pr("f", "failing"), owed("o"), pr("r", "ready"));
    const list = workList(rows);
    expect(list.rows.map((each) => each.key)).toEqual(["o", "f", "r", "d"]);
    expect(list.needs.map((each) => each.key)).toEqual(["o"]);
    expect(list.blocking).toBe(0);
    expect(countText(list)).toBe("1");
    expect(countText(workList(snapshot(pr("f", "failing"))))).toBeNull();
    expect(summaryText(list.rows)).toBe("1 owed · 3 pull requests");
    expect(prSections(list.prs).map((section) => section.heading)).toEqual([
      "Failing checks",
      "Ready to merge",
      "Draft",
    ]);
  });

  it("gives an agent's pill no pull request, and folds a review request into its row", () => {
    const review = owed("a/pi/git.attention/42", { category: "review" });
    const rows = snapshot(
      review,
      pr("w/pr", "waiting", {
        reviews: [{ key: review.key, agentId: "a", workspaceId: "ws", title: "Review" }],
      }),
    );
    expect(agentRows(rows.values(), "a").map((each) => each.key)).toEqual([review.key]);
    expect(workList(rows).rows.map((each) => each.key)).toEqual(["w/pr"]);
    expect(foldedInto(rows, review.key)).toBe("w/pr");
    expect(foldedInto(rows, "w/pr")).toBeNull();
    // The review is still owed, so the sidebar counts it (not blocking), though its row is hidden.
    expect(workList(rows).blocking).toBe(0);
    expect(workList(rows).other).toBe(1);
    expect(countText(workList(rows))).toBe("1");
  });

  it("says how a pull request reads", () => {
    const failing = pr("f", "failing", {
      checks: { passed: 3, failed: 1, pending: 1 },
      review: "changes_requested",
    });
    expect(stateText(failing)).toBe("Failing");
    expect(kindLabel(failing)).toBe("Pull request");
    expect(rowIcon(failing)).toBe("GitPullRequest");
    expect(prName(failing.pr!)).toBe("#7 · acme/repo · feature");
    expect(checksText(failing.pr!)).toBe("3 of 5 checks passed · 1 failed · 1 running");
    expect(checksText(pr("n", "waiting").pr!)).toBe("No checks");
    // A merged pull request says so, not how its checks ended.
    const merged = pr("m", "merged", {
      checksStatus: "failure",
      checks: { passed: 1, failed: 2, pending: 0 },
    });
    expect(checksText(merged.pr!)).toBe("Merged");
    expect(checksText(pr("s", "ready", { checksStatus: "success" }).pr!)).toBe("Checks passed");
    expect(reviewText(failing.pr!)).toBe("Changes requested");
    expect(reviewText(pr("w", "waiting", { review: "pending" }).pr!)).toBe("Waiting on review");
    // No review decision: the repository requires none, so nothing is waited on.
    expect(reviewText(pr("n", "ready", { checksStatus: "success" }).pr!)).toBeNull();
    expect(reviewText(pr("a", "ready", { review: "approved" }).pr!)).toBe("Approved");
    expect(reviewText(pr("d", "draft", { draft: true }).pr!)).toBeNull();
  });
});
