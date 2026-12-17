import { describe, expect, it } from "vitest";

import {
  ago,
  attentionList,
  categoryIcon,
  categoryLabel,
  countText,
  entryOf,
  nextSelection,
  pillText,
  type AgentFacts,
  type AttentionRow,
} from "./model.ts";

const todo = (...items: object[]) => ({ "attention.todo": { version: 1, items } });
const agent = (id: string, extra: Partial<AgentFacts> = {}): AgentFacts => ({
  id,
  title: `Agent ${id}`,
  status: "idle",
  ...extra,
});
const listOf = (...agents: AgentFacts[]) =>
  attentionList(agents.flatMap((each) => entryOf(each) ?? []));

describe("entryOf", () => {
  it("is nothing for an agent that needs nothing, or is archived", () => {
    expect(entryOf(agent("a1"))).toBeUndefined();
    expect(
      entryOf(agent("a1", { metadata: { other: 1 }, pendingPermissions: [] })),
    ).toBeUndefined();
    expect(
      entryOf(
        agent("a1", {
          metadata: todo({ id: "t", title: "T" }),
          archivedAt: "2026-12-01T00:00:00Z",
        }),
      ),
    ).toBeUndefined();
  });

  it("keeps a stopped agent's items, and names an agent with no title by its id", () => {
    const metadata = todo({ id: "t", title: "T" });
    expect(entryOf(agent("0123456789", { title: null, status: "closed", metadata }))).toMatchObject(
      {
        agent: "Agent 01234567",
        stopped: true,
      },
    );
  });
});

describe("attentionList", () => {
  it("puts requests first, then ready items, then stale ones, oldest first, across agents", () => {
    const list = listOf(
      agent("a1", {
        metadata: {
          ...todo({ id: "new", title: "New", since: 20 }, { id: "old", title: "Old", since: 5 }),
          "attention.git": {
            version: 1,
            total: 3,
            items: [{ id: "pr", title: "Review", state: "stale", since: 1 }],
          },
        },
      }),
      agent("a2", {
        metadata: todo({ id: "mid", title: "Mid", since: 10 }),
        pendingPermissions: [{ id: "p1", kind: "tool", name: "bash", title: "Run bash" }],
      }),
    );
    expect(list.rows.map((row) => row.key)).toEqual([
      "a2/request/p1",
      "a1/todo/old",
      "a2/todo/mid",
      "a1/todo/new",
      "a1/git/pr",
    ]);
    expect(list).toMatchObject({ blocking: 1, owed: 6, more: 2 });
    expect(countText(list)).toBe("7");
  });

  it("shows a question card's questions, whichever provider asks", () => {
    const ask = (title: string | undefined, ...questions: string[]) =>
      listOf(
        agent("a1", {
          pendingPermissions: [
            {
              id: "q",
              kind: "question",
              name: "AskUserQuestion",
              title,
              input: { questions: questions.map((question) => ({ question })) },
            },
          ],
        }),
      ).rows[0]!;
    expect(ask(undefined, "Which limit?")).toMatchObject({
      category: "question",
      title: "Which limit?",
    });
    expect(ask(undefined, "Which limit?").reason).toBeUndefined();
    expect(ask("Retries", "Which limit?").reason).toBe("Which limit?");
    expect(ask("Retries", "Which limit?", "Alert whom?")).toMatchObject({
      title: "Retries",
      reason: "2 questions",
      detail: "• Which limit?\n• Alert whom?",
    });
  });

  it("names plans and permissions, with whatever the request says", () => {
    const row = (kind: string, extra: object = {}) =>
      listOf(agent("a1", { pendingPermissions: [{ id: "p", kind, name: "bash", ...extra }] }))
        .rows[0]!;
    expect(row("plan", { title: "Plan" }).category).toBe("plan");
    expect(row("tool")).toMatchObject({ category: "permission", title: "bash" });
    expect(row("tool", { title: "Run", description: "rm x" }).reason).toBe("rm x");
  });
});

describe("counts", () => {
  const question = { id: "q", kind: "question", name: "ask" };
  it("labels a pill by what the agent needs", () => {
    expect(pillText(listOf())).toBeNull();
    expect(pillText(listOf(agent("a", { pendingPermissions: [question] })))).toBe("1 question");
    expect(pillText(listOf(agent("a", { metadata: todo({ id: "t", title: "T" }) })))).toBe(
      "1 needs you",
    );
    expect(
      pillText(
        listOf(
          agent("a", { pendingPermissions: [question], metadata: todo({ id: "t", title: "T" }) }),
        ),
      ),
    ).toBe("2 need you");
  });

  it("caps the sidebar's count", () => {
    expect(countText({ blocking: 0, owed: 0 })).toBeNull();
    expect(countText({ blocking: 1, owed: 99 })).toBe("99+");
  });
});

describe("nextSelection", () => {
  const rows = (...keys: string[]) => keys.map((key) => ({ key })) as AttentionRow[];
  it("keeps a row while it is there, then takes the one in its place", () => {
    expect(nextSelection(rows("a", "b", "c"), rows("a", "b", "c"), "b", true)).toBe("b");
    expect(nextSelection(rows("a", "b", "c"), rows("a", "c"), "b", true)).toBe("c");
    expect(nextSelection(rows("a", "b"), rows("a"), "b", true)).toBe("a");
    expect(nextSelection(rows("a"), rows(), "a", true)).toBeNull();
  });
  it("starts on the first row only where the pane shows beside the list", () => {
    expect(nextSelection([], rows("a"), null, true)).toBe("a");
    expect(nextSelection([], rows("a"), null, false)).toBeNull();
  });
  it("waits for a requested row", () => {
    expect(nextSelection([], rows("a"), null, true, "z")).toBe("z");
  });
});

describe("wording", () => {
  it("gives an unknown category a generic icon and its own name", () => {
    expect(categoryIcon("review")).toBe("GitPullRequest");
    expect(categoryIcon("invoice")).toBe("CircleAlert");
    expect(categoryLabel("invoice")).toBe("Invoice");
  });
  it("says how long ago", () => {
    expect(ago(0, 30_000)).toBe("just now");
    expect(ago(0, 5 * 60_000)).toBe("5m ago");
    expect(ago(0, 3 * 3_600_000)).toBe("3h ago");
    expect(ago(0, 50 * 3_600_000)).toBe("2d ago");
  });
});
