import { describe, expect, it } from "vitest";
import type { ThreadAttentionRow } from "../contract.ts";
import {
  canAnswer,
  canDismiss,
  canLoadDetail,
  canReply,
  categoryIcon,
  categoryLabel,
  categoryName,
  detailKey,
  meta,
  owedText,
} from "../ui/attention-rules.ts";

const NOW = Date.UTC(2026, 11, 1, 12);
const MINUTE = 60_000;

/** An owed task row from a running Pi, with a reply and a dismiss action. */
const row = (overrides: Partial<ThreadAttentionRow> = {}): ThreadAttentionRow => ({
  key: "todo.attention/task-1",
  kind: "owed",
  viewId: "todo.attention",
  itemId: "task-1",
  category: "task",
  title: { text: "Fix the login" },
  state: "ready",
  threadId: "thr_live",
  source: "live",
  connected: true,
  reply: { action: "todo.reply", args: { id: "task-1" } },
  dismiss: { action: "todo.dismiss", args: { id: "task-1" } },
  ...overrides,
});

describe("canReply", () => {
  it("offers a reply on an owed row with a reply action whose Pi runs", () => {
    expect(canReply(row())).toBe(true);
    expect(canReply(row({ source: "fixture" }))).toBe(true);
  });

  it("offers none without a reply action, while reconnecting, or once Pi stopped", () => {
    expect(canReply(row({ reply: undefined }))).toBe(false);
    expect(canReply(row({ connected: false }))).toBe(false);
    expect(canReply(row({ source: "saved" }))).toBe(false);
  });

  it("offers none on a blocking row, whose questions are answered in their form", () => {
    expect(canReply(row({ kind: "blocking", category: "question" }))).toBe(false);
  });
});

describe("canLoadDetail", () => {
  const loadable = (overrides: Partial<ThreadAttentionRow> = {}) =>
    row({ loadDetail: { action: "todo.inspect", args: { id: "task-1" } }, ...overrides });

  it("loads a row's detail when it has loadDetail and its Pi runs", () => {
    expect(canLoadDetail(loadable())).toBe(true);
    expect(canLoadDetail(loadable({ source: "fixture" }))).toBe(true);
    expect(canLoadDetail(loadable({ kind: "blocking", reply: undefined }))).toBe(true);
  });

  it("loads nothing without loadDetail, while reconnecting, or once Pi stopped", () => {
    expect(canLoadDetail(row())).toBe(false);
    expect(canLoadDetail(loadable({ connected: false }))).toBe(false);
    expect(canLoadDetail(loadable({ source: "saved", connected: false }))).toBe(false);
    expect(canLoadDetail(loadable({ source: "saved" }))).toBe(false);
  });
});

describe("detailKey", () => {
  it("tells rows apart by thread, key and revision", () => {
    const one = detailKey(row({ rev: "1" }));
    expect(detailKey(row({ rev: "1" }))).toBe(one);
    expect(detailKey(row({ rev: "2" }))).not.toBe(one);
    expect(detailKey(row({ rev: undefined }))).not.toBe(one);
    expect(detailKey(row({ rev: "1", threadId: "thr_other" }))).not.toBe(one);
    expect(detailKey(row({ rev: "1", key: "todo.attention/task-2" }))).not.toBe(one);
  });

  it("keeps ids with separators apart", () => {
    expect(detailKey({ threadId: "a/b", key: "c", rev: "d" })).not.toBe(
      detailKey({ threadId: "a", key: "b/c", rev: "d" }),
    );
  });
});

describe("canAnswer", () => {
  const blocking = (overrides: Partial<ThreadAttentionRow> = {}) =>
    row({
      kind: "blocking",
      category: "question",
      reply: undefined,
      dismiss: undefined,
      ...overrides,
    });

  it("answers a blocking row whose Pi runs", () => {
    expect(canAnswer(blocking())).toBe(true);
    expect(canAnswer(blocking({ source: "fixture" }))).toBe(true);
  });

  it("shows the questions read-only while reconnecting or once Pi stopped", () => {
    expect(canAnswer(blocking({ connected: false }))).toBe(false);
    expect(canAnswer(blocking({ source: "saved", connected: false }))).toBe(false);
  });

  it("answers no owed row", () => {
    expect(canAnswer(row())).toBe(false);
  });
});

describe("canDismiss", () => {
  it("offers a dismissal on an owed row with a dismiss action", () => {
    expect(canDismiss(row())).toBe(true);
    expect(canDismiss(row({ dismiss: undefined }))).toBe(false);
  });

  it("offers one on a saved row, which queues it for when Pi is back", () => {
    expect(canDismiss(row({ source: "saved", dismiss: undefined, connected: false }))).toBe(true);
  });

  it("offers none on a blocking row", () => {
    expect(canDismiss(row({ kind: "blocking", category: "question" }))).toBe(false);
    expect(canDismiss(row({ kind: "blocking", source: "saved" }))).toBe(false);
  });
});

describe("categories", () => {
  it("gives each known category its icon and any other a generic one", () => {
    expect(categoryIcon("question")).toBe("MessageQuestion");
    expect(categoryIcon("waiting")).toBe("Info");
    expect(categoryIcon("review")).toBe("GitPullRequest");
    expect(categoryIcon("findings")).toBe("ListTodo");
    expect(categoryIcon("task")).toBe("Pause");
    expect(categoryIcon("deploy")).toBe("AlertCircle");
  });

  it("names a known category in the singular and the plural", () => {
    expect(categoryName("review")).toEqual(["review", "reviews"]);
    expect(categoryName("waiting")).toEqual(["dialog", "dialogs"]);
    expect(categoryName("deploy")).toBeUndefined();
    expect(categoryLabel("review", 1)).toBe("review");
    expect(categoryLabel("review", 2)).toBe("reviews");
    expect(categoryLabel("findings", 1)).toBe("finding");
  });

  it("lets a category the plugin does not know name itself", () => {
    expect(categoryLabel("deploy", 1)).toBe("deploy");
    expect(categoryLabel("deploy", 3)).toBe("deploy");
  });
});

describe("owedText", () => {
  it("counts owed rows of one known kind by their name", () => {
    expect(owedText([row({ category: "review" })])).toBe("1 review");
    expect(owedText([row({ category: "review" }), row({ category: "review" })])).toBe("2 reviews");
  });

  it("says how many need you when the kinds are mixed or unknown", () => {
    expect(owedText([row({ category: "review" }), row()])).toBe("2 need you");
    expect(owedText([row({ category: "deploy" })])).toBe("1 need you");
  });

  it("counts only owed rows, and nothing without one", () => {
    expect(owedText([row({ kind: "blocking", category: "question" }), row()])).toBe("1 task");
    expect(owedText([row({ kind: "blocking", category: "question" })])).toBeUndefined();
    expect(owedText([])).toBeUndefined();
  });
});

describe("meta", () => {
  it("says when an owed row was raised and a blocking one asked", () => {
    expect(meta(row({ since: NOW - 6 * MINUTE }), NOW)).toBe("Raised 6m ago");
    expect(meta(row({ kind: "blocking", since: NOW - 42_000 }), NOW)).toBe("Asked 42s ago");
  });

  it("adds the state of the row's Pi", () => {
    expect(meta(row({ since: NOW - MINUTE, source: "saved", connected: false }), NOW)).toBe(
      "Raised 1m ago · Pi stopped, no updates since",
    );
    expect(meta(row({ connected: false }), NOW)).toBe("reconnecting");
    expect(meta(row({ source: "fixture" }), NOW)).toBe("fixture");
    expect(meta(row({ source: "fixture", connected: false }), NOW)).toBe("reconnecting");
  });

  it("is empty for a live row with no time", () => {
    expect(meta(row(), NOW)).toBe("");
  });
});
