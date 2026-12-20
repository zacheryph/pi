import { describe, expect, it } from "vitest";

import {
  addCounts,
  ageText,
  agentCounts,
  badgesOf,
  isListed,
  NO_COUNTS,
  rowOf,
  rowsIn,
  sortRows,
  stopsText,
  workspaceFacts,
  type Counts,
  type WorkspaceFacts,
} from "./model.ts";

const facts = (key: string, over: Partial<WorkspaceFacts> = {}): WorkspaceFacts => ({
  key,
  id: key,
  host: "here",
  title: key,
  project: "Storefront",
  directory: "/base/projects/storefront",
  indicator: "done",
  at: 1_000,
  ...over,
});
const row = (key: string, over: Partial<WorkspaceFacts> = {}, counts: Partial<Counts> = {}) =>
  rowOf(facts(key, over), { ...NO_COUNTS, ...counts });

const agent = (metadata: object, over: object = {}) =>
  agentCounts({
    status: "idle",
    backgroundWork: { count: 0 },
    metadata: metadata as never,
    ...over,
  });

const METADATA = {
  "counts.todo": { version: 1, counts: { total: 7, completed: 3 } },
  "counts.git": { version: 1, counts: { worktrees: 3, missing: 1, "prs-open": 2 } },
  "counts.subagent": { version: 1, live: { running: 1, queued: 1 } },
  "counts.job": { version: 1, live: { running: 1, watching: 1 } },
  "counts.ask": { version: 1, live: { questions: 1 } },
  "attention.todo": { version: 1, items: [{ id: "a", title: "Pick" }] },
  "attention.git": { version: 1, items: [{ id: "b", title: "Review" }], total: 2 },
};

describe("agentCounts", () => {
  it("reads every count Personal Pi saves", () => {
    expect(agent(METADATA)).toEqual({
      questions: 2,
      openPrs: 2,
      owedPrs: 2,
      subagents: 2,
      jobs: 2,
      worktrees: 2,
      tasks: 7,
      tasksDone: 3,
    });
  });

  it("drops what was running once the agent stopped", () => {
    const stopped = agent(METADATA, { status: "closed", backgroundWork: { count: 4 } });
    expect(stopped).toMatchObject({ questions: 1, subagents: 0, jobs: 0, worktrees: 2, tasks: 7 });
  });

  it("does not count Paseo's background work twice", () => {
    expect(agent(METADATA, { backgroundWork: { count: 2 } }).jobs).toBe(2);
    expect(agent({}, { backgroundWork: { count: 3 } }).jobs).toBe(3);
  });

  it("counts nothing it cannot read", () => {
    const broken = {
      "counts.todo": { version: 2, counts: { total: 7 } },
      "counts.git": { version: 1, counts: { worktrees: "3", "prs-open": -1 } },
      "counts.job": [],
      "attention.todo": { version: 1, items: "many" },
      "attention.git": null,
    };
    expect(agent(broken)).toEqual(NO_COUNTS);
    expect(
      agentCounts({ status: "idle", backgroundWork: { count: 0 }, metadata: null as never }),
    ).toEqual(NO_COUNTS);
  });

  it("adds up the agents of a workspace", () => {
    expect(addCounts(agent(METADATA), agent(METADATA))).toMatchObject({ tasks: 14, questions: 4 });
  });
});

describe("rows", () => {
  it("takes the latest of created, prompted and changed as the age", () => {
    const at = (value: string | null) => value;
    const { at: latest, title } = workspaceFacts({
      ref: { key: "k" } as never,
      id: "w",
      hostId: "here",
      title: null,
      name: "main",
      projectDisplayName: "Storefront",
      directory: "/x",
      indicator: "done",
      createdAt: at("2026-01-01T00:00:00Z"),
      lastPromptAt: at("2026-01-03T00:00:00Z"),
      statusEnteredAt: at(null),
      background: false,
      archivingAt: null,
    });
    expect(latest).toBe(Date.parse("2026-01-03T00:00:00Z"));
    expect(title).toBe("main");
  });

  it("leaves out hidden workspaces and those being archived", () => {
    expect(isListed({ background: false, archivingAt: null })).toBe(true);
    expect(isListed({ background: true, archivingAt: null })).toBe(false);
    expect(isListed({ background: false, archivingAt: "2026-01-01T00:00:00Z" })).toBe(false);
  });

  it("needs you for anything owed, working or not", () => {
    expect(row("a", { indicator: "running" }, { owedPrs: 1 }).state).toBe("needs-you");
    expect(row("a", {}, { questions: 1 }).state).toBe("needs-you");
    expect(row("a", { indicator: "failed" }, { questions: 1 }).state).toBe("failed");
    expect(row("a", { indicator: "needs_input" }).counts.questions).toBe(1);
    expect(row("a", { indicator: "needs_input" }, { questions: 3 }).counts.questions).toBe(3);
  });

  const all = [
    row("idle", { at: 9 }),
    row("unread", { at: 5, indicator: "attention" }),
    row("working", { at: 2, indicator: "running" }),
    row("waiting", { at: 4, indicator: "waiting" }),
    row("asks", { at: 1, indicator: "needs_input" }),
    row("failed", { at: 3, indicator: "failed" }),
  ];

  it("sorts by attention, newest first in each group", () => {
    expect(sortRows(all, "attention").map(({ key }) => key)).toEqual([
      "failed",
      "asks",
      "waiting",
      "working",
      "idle",
      "unread",
    ]);
  });

  it("sorts by age whatever the state", () => {
    expect(sortRows(all, "age").map(({ at }) => at)).toEqual([9, 5, 4, 3, 2, 1]);
  });

  it("finds a project's rows by directory, on its host", () => {
    const rows = [
      row("in", { directory: "/base/projects/shop" }),
      row("below", { directory: "/base/projects/shop/notes" }),
      row("beside", { directory: "/base/projects/shop-two" }),
      row("away", { directory: "/base/projects/shop", host: "there" }),
    ];
    expect(rowsIn(rows, "here", "/base/projects/shop").map(({ key }) => key)).toEqual([
      "in",
      "below",
    ]);
  });
});

describe("badges", () => {
  it("shows each count in order, and nothing for zeros", () => {
    const counts = agent(METADATA);
    expect(badgesOf(counts).map(({ id, text, tone }) => `${id} ${text} ${tone}`)).toEqual([
      "questions 2 need",
      "prs 2 need",
      "subagents 2 run",
      "jobs 2 run",
      "worktrees 2 muted",
      "tasks 3/7 muted",
    ]);
    expect(badgesOf(NO_COUNTS)).toEqual([]);
    expect(badgesOf({ ...NO_COUNTS, tasks: 1 })[0]).toMatchObject({
      text: "0/1",
      label: "0 of 1 task done",
    });
  });
});

describe("text", () => {
  it("says what archiving stops", () => {
    const running = { indicator: "running" } as const;
    expect(stopsText(row("a", running, { subagents: 2, jobs: 1 }))).toBe(
      "2 subagents and 1 background job are still running. Archiving stops them.",
    );
    expect(stopsText(row("a", running, { jobs: 1 }))).toBe(
      "1 background job is still running. Archiving stops it.",
    );
    expect(stopsText(row("a", running))).toMatch(/still working/);
    expect(stopsText(row("a", { indicator: "needs_input" }))).toMatch(/waits for your answer/);
    expect(stopsText(row("a", {}, { questions: 1 }))).toBeUndefined();
  });

  it("shortens ages", () => {
    const now = 100 * 24 * 3_600_000;
    const ago = (minutes: number) => ageText(now - minutes * 60_000, now);
    expect([0, 12, 180, 2 * 1440, 13 * 1440, 35 * 1440].map(ago)).toEqual([
      "now",
      "12m",
      "3h",
      "2d",
      "13d",
      "5w",
    ]);
    expect(ageText(now + 5_000, now)).toBe("now");
    expect(ageText(0, now)).toBe("");
  });
});
