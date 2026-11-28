import { describe, expect, it } from "vitest";
import { MAX_TASK_HOLDERS, TODO_CLAIMS_TYPE } from "#src/claims";
import { replayTaskState, replayTodoSession, TODO_JOURNAL_TYPE } from "#src/replay";
import { createEmptyTodoState, writeTodoSnapshot } from "#src/state";

const one = writeTodoSnapshot(createEmptyTodoState(), {
  tasks: [{ key: "first", subject: "First", status: "pending" }],
});
const two = writeTodoSnapshot(one, { tasks: [] });
const local = (data: unknown) => ({ type: "custom", customType: TODO_JOURNAL_TYPE, data });
const result = (details: unknown) => ({
  type: "message",
  message: { role: "toolResult", toolName: "todo_upsert", details },
});
const replay = (branch: unknown[]) =>
  replayTaskState({ sessionManager: { getBranch: () => branch } });

describe("authoritative local checkpoint replay", () => {
  it("uses current branch's last local journal even when old direct result arrives last", () => {
    expect(replay([local(one), local(two), result(one)])).toMatchObject({ revision: 2, tasks: [] });
  });
  it("reads no state from tool results or todo:state entries", () => {
    expect(replay([result(one)])).toEqual(createEmptyTodoState());
    expect(replay([{ type: "custom", customType: "todo:state", data: one }])).toEqual(
      createEmptyTodoState(),
    );
  });
  it("ignores malformed local snapshots without discarding earlier valid checkpoint", () => {
    for (const invalid of [
      null,
      { ...two, revision: -1 },
      { ...one, tasks: [{ key: "broken" }] },
      {
        ...one,
        revision: 0,
        tasks: [{ key: "x", subject: "X", status: "pending", dependsOn: ["x"] }],
      },
    ]) {
      expect(replay([local(one), local(invalid)])).toMatchObject({ revision: 1, tasks: one.tasks });
    }
  });
  it("accepts zero/empty checkpoint and isolates restored snapshots", () => {
    expect(replay([local(createEmptyTodoState()), result(one)])).toMatchObject({
      revision: 0,
      tasks: [],
    });
    const restored = replay([local(one)]);
    restored.tasks[0].subject = "Changed";
    expect(one.tasks[0].subject).toBe("First");
  });
  it("does not recover abandoned state outside supplied branch", () => {
    expect(replay([])).toEqual(createEmptyTodoState());
    expect(replay([local(one)])).toMatchObject({ revision: 1 });
    expect(replay([local(two)])).toMatchObject({ revision: 2, tasks: [] });
  });
});

describe("activity replay", () => {
  const activity = {
    first: { createdAt: 5, updates: [{ revision: 1, at: 5, status: "pending", message: "Note" }] },
  };

  it("restores history from the authoritative journal", () => {
    const restored = replayTodoSession({
      sessionManager: { getBranch: () => [local({ ...one, activity })] },
    });
    expect(restored.state).toMatchObject({ revision: 1, tasks: one.tasks });
    expect(restored.activity).toEqual(new Map([["first", activity.first]]));
  });

  it("loads a session with review entries an older pi-todo wrote, and ignores them", () => {
    // Review tracking was removed; its entries stay in old session files.
    const review = (data: unknown) => ({ type: "custom", customType: "todo:review", data });
    const restored = replayTodoSession({
      sessionManager: {
        getBranch: () => [
          review({ at: 1, tasks: { first: 1 } }),
          local({ ...one, activity }),
          review({ at: 9, tasks: { other: 4 } }),
          review(null),
        ],
      },
    });
    expect(restored).toEqual(
      replayTodoSession({ sessionManager: { getBranch: () => [local({ ...one, activity })] } }),
    );
    expect(Object.keys(restored).toSorted()).toEqual([
      "activity",
      "archive",
      "claims",
      "holders",
      "links",
      "outcomes",
      "state",
    ]);
  });

  it("replays a journal without history with empty history", () => {
    const restored = replayTodoSession({ sessionManager: { getBranch: () => [local(one)] } });
    expect(restored.state).toMatchObject({ revision: 1 });
    expect(restored.activity.size).toBe(0);
  });

  it("does not let a later invalid snapshot or a stale journal's history leak forward", () => {
    const restored = replayTodoSession({
      sessionManager: {
        getBranch: () => [local({ ...one, activity }), local({ ...two, activity })],
      },
    });
    expect(restored.state.tasks).toEqual([]);
    expect(restored.activity.size).toBe(0);
    const kept = replayTodoSession({
      sessionManager: {
        getBranch: () => [local({ ...one, activity }), local({ ...one, revision: -1 })],
      },
    });
    expect(kept.activity.get("first")).toEqual(activity.first);
  });
});

describe("task holders replay", () => {
  const claimEntry = (agent: string, keys: string[], at = 1) => ({
    type: "custom",
    customType: TODO_CLAIMS_TYPE,
    data: { op: "claim", agent, session: `session-${agent}`, scope: "assigned", keys, at },
  });
  const releaseEntry = (agent: string, at = 2) => ({
    type: "custom",
    customType: TODO_CLAIMS_TYPE,
    data: { op: "release", agent, at },
  });
  const holders = (branch: unknown[]) =>
    replayTodoSession({ sessionManager: { getBranch: () => branch } }).holders;

  it("keeps every agent that held a task, oldest first, after its claim is released", () => {
    const restored = replayTodoSession({
      sessionManager: {
        getBranch: () => [
          local(one),
          claimEntry("worker", ["first", "second"]),
          releaseEntry("worker"),
          claimEntry("reviewer", ["first"], 3),
        ],
      },
    });
    expect(restored.claims.has("worker")).toBe(false);
    expect(restored.holders).toEqual(
      new Map([
        ["first", ["worker", "reviewer"]],
        ["second", ["worker"]],
      ]),
    );
  });

  it("lists an agent once however often it claims the same task", () => {
    expect(
      holders([
        claimEntry("worker", ["first"]),
        releaseEntry("worker"),
        claimEntry("worker", ["first"], 3),
      ]),
    ).toEqual(new Map([["first", ["worker"]]]));
  });

  it("follows the branch it replays, so /tree drops a claim made on another branch", () => {
    expect(holders([claimEntry("worker", ["first"])])).toEqual(new Map([["first", ["worker"]]]));
    expect(holders([])).toEqual(new Map());
  });

  it("keeps the newest agents of a task held very often", () => {
    const branch = Array.from({ length: MAX_TASK_HOLDERS + 5 }, (_, n) =>
      claimEntry(`agent-${n}`, ["first"], n),
    );
    const agents = holders(branch).get("first")!;
    expect(agents).toHaveLength(MAX_TASK_HOLDERS);
    expect(agents.at(0)).toBe("agent-5");
    expect(agents.at(-1)).toBe(`agent-${MAX_TASK_HOLDERS + 4}`);
  });

  it("skips malformed claim entries", () => {
    const broken = {
      type: "custom",
      customType: TODO_CLAIMS_TYPE,
      data: { op: "claim", agent: "x" },
    };
    expect(holders([broken, claimEntry("worker", ["first"])])).toEqual(
      new Map([["first", ["worker"]]]),
    );
  });
});
