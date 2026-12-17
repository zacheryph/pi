import { describe, expect, it } from "vitest";

import {
  ago,
  attentionList,
  countText,
  DONE,
  entryOf,
  nextSelection,
  pillText,
  sessionOf,
  summaryOf,
  type AgentFacts,
} from "./model.ts";

const list = (...items: object[]) => ({ version: 1, items });
const todo = (...items: object[]) => ({ "attention.todo": list(...items) });
const agent = (id: string, extra: Partial<AgentFacts> = {}): AgentFacts => ({
  id,
  title: `Agent ${id}`,
  status: "idle",
  ...extra,
});
const question = (id: string, ...questions: object[]) => ({
  id,
  kind: "question",
  name: "Pi ask",
  title: "Backoff",
  input: { questions },
});
const BACKOFF = {
  header: "Backoff",
  question: "How should jobs back off?",
  options: [{ label: "Exponential", description: "Spreads retries out." }, { label: "Fixed" }],
  allowOther: true,
};
const listOf = (...agents: AgentFacts[]) =>
  attentionList(agents.flatMap((each) => entryOf(each) ?? []));
const session = (extra: Partial<AgentFacts>) => sessionOf(entryOf(agent("a1", extra))!);

describe("entryOf", () => {
  it("is nothing for an agent that needs nothing, or is archived", () => {
    expect(entryOf(agent("a1"))).toBeUndefined();
    expect(
      entryOf(agent("a1", { metadata: { other: 1 }, pendingPermissions: [] })),
    ).toBeUndefined();
    const metadata = todo({ id: "t", title: "T" });
    expect(entryOf(agent("a1", { metadata, archivedAt: "2026-12-01T00:00:00Z" }))).toBeUndefined();
  });

  it("keeps a stopped agent's items, and names an agent with no title by its id", () => {
    const metadata = todo({ id: "t", title: "T" });
    expect(entryOf(agent("0123456789", { title: null, status: "closed", metadata }))).toMatchObject(
      { agent: "Agent 01234567", stopped: true },
    );
  });
});

describe("sessionOf", () => {
  it("reads a request's questions by the rules of Paseo's own card", () => {
    const { requests } = session({
      pendingPermissions: [
        question("q1", BACKOFF, { header: "Pick", question: "One of", options: [{ label: "a" }] }),
      ],
    });
    expect(requests).toMatchObject([
      {
        key: "a1/request/q1",
        id: "q1",
        kind: "question",
        questions: [
          { key: "a1/request/q1/0", options: BACKOFF.options, multiSelect: false, ownWords: true },
          // Nothing but the options offered.
          { key: "a1/request/q1/1", ownWords: false },
        ],
      },
    ]);
  });

  it("leaves a plan, a permission and a question it cannot read to the agent", () => {
    const { requests } = session({
      pendingPermissions: [
        { id: "p", kind: "plan", name: "Plan", description: "Do it" },
        { id: "t", kind: "tool", name: "Bash", title: "Run rm", input: { questions: [BACKOFF] } },
        question("q", BACKOFF, { question: "No header", options: [] }),
      ],
    });
    expect(requests.map(({ kind, questions }) => [kind, questions.length])).toEqual([
      ["plan", 0],
      ["permission", 0],
      ["question", 0],
    ]);
  });

  it("makes an item that asks a question to answer, and any other one to tell the agent about", () => {
    const ask = { ref: "todo:limit@3", options: BACKOFF.options };
    const { asks, owed } = session({
      metadata: {
        ...todo(
          { id: "key", title: "Add the key", detail: "In .env", ask: { ref: "todo:key@9" } },
          { id: "limit", title: "Limit", reason: "5 or 8?", since: 5, ask },
        ),
        "attention.git": list(
          { id: "old", title: "#1", category: "review", state: "stale", since: 1 },
          { id: "new", title: "#2", category: "review", since: 2 },
        ),
      },
    });
    expect(asks).toMatchObject([
      {
        // A new question on the same task is a new key, so it starts with no answer.
        key: "a1/todo/limit@todo:limit@3",
        question: { text: "5 or 8?", options: BACKOFF.options, ownWords: true },
      },
      // Something to do rather than to choose.
      { question: { text: "In .env", options: [{ label: DONE }] } },
    ]);
    expect(owed.map(({ title }) => title)).toEqual(["#2", "#1"]);
  });
});

describe("attentionList", () => {
  it("puts agents stopped for an answer first, then the one waiting longest", () => {
    const { sessions, blocking, owed } = listOf(
      agent("new", { metadata: todo({ id: "t", title: "T", since: 20 }) }),
      agent("old", {
        metadata: { "attention.todo": { ...list({ id: "t", title: "T", since: 5 }), total: 4 } },
      }),
      agent("stuck", { pendingPermissions: [question("q", BACKOFF)] }),
    );
    expect(sessions.map(({ key }) => key)).toEqual(["stuck", "old", "new"]);
    expect({ blocking, owed }).toEqual({ blocking: 1, owed: 5 });
    expect(sessions[1]).toMatchObject({ more: 3, count: 4 });
  });
});

describe("counts", () => {
  it("count everything that needs the user", () => {
    expect(countText({ blocking: 0, owed: 0 })).toBeNull();
    expect(countText({ blocking: 1, owed: 2 })).toBe("3");
    expect(countText({ blocking: 60, owed: 60 })).toBe("99+");
  });

  it("say what one agent needs", () => {
    const pendingPermissions = [question("q", BACKOFF)];
    expect(pillText(undefined)).toBeNull();
    expect(pillText(session({ pendingPermissions }))).toBe("1 question");
    const both = session({ pendingPermissions, metadata: todo({ id: "t", title: "T" }) });
    expect(pillText(both)).toBe("2 need you");
    const mixed = session({
      pendingPermissions: [...pendingPermissions, { id: "p", kind: "plan", name: "Plan" }],
      metadata: {
        ...todo({ id: "t", title: "T", ask: { ref: "todo:t@1" } }, { id: "u", title: "U" }),
        "attention.git": { ...list({ id: "r", title: "R", category: "review" }), total: 3 },
      },
    });
    expect(summaryOf(mixed)).toBe(
      "1 question · 1 approval · 1 task · 1 review · 1 other · 2 not listed",
    );
  });
});

describe("nextSelection", () => {
  const rows = (...keys: string[]) => keys.map((key) => ({ key }));

  it("stays on a session, then takes the one that took its place", () => {
    expect(nextSelection(rows("a", "b"), rows("b", "a"), "a", true)).toBe("a");
    expect(nextSelection(rows("a", "b", "c"), rows("a", "c"), "b", true)).toBe("c");
    expect(nextSelection(rows("a", "b"), rows("a"), "b", true)).toBe("a");
    expect(nextSelection(rows("a"), [], "a", true)).toBeNull();
  });

  it("picks the first only beside the list, and waits for the one asked for", () => {
    expect(nextSelection([], rows("a"), null, true)).toBe("a");
    expect(nextSelection([], rows("a"), null, false)).toBeNull();
    expect(nextSelection([], rows("a"), "z", true, "z")).toBe("z");
  });
});

describe("ago", () => {
  it("rounds down to the largest unit", () => {
    const now = 10 * 86_400_000;
    expect(ago(now - 59_000, now)).toBe("just now");
    expect(ago(now - 61_000, now)).toBe("1m ago");
    expect(ago(now - 3 * 3_600_000, now)).toBe("3h ago");
    expect(ago(now - 49 * 3_600_000, now)).toBe("2d ago");
  });
});
