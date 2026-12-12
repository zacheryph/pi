import { describe, expect, it } from "vitest";

import type { WorkRow } from "../../shared/rows.ts";
import { createAgentFeed } from "../agents.ts";
import { agent, fakePaseo, question } from "../test-paseo.ts";
import {
  nativeRows,
  paseoNativeSource,
  permissionResponse,
  readQuestions,
} from "./paseo-native.ts";

const at = (_key: string, fallback: number) => fallback;
const UPDATED = Date.parse("2026-12-11T10:00:00.000Z");
const tool = {
  id: "p1",
  provider: "claude",
  name: "Bash",
  kind: "tool",
  title: "Run npm test",
  description: "In the repository",
  actions: [
    { id: "once", label: "Allow once", behavior: "allow", variant: "primary" },
    { id: "no", label: "Deny", behavior: "deny" },
  ],
} as const;

describe("rows from Paseo's own signals", () => {
  it("makes a question row from a question request, for any provider", () => {
    const rows = nativeRows(agent("a", { pendingPermissions: [question("q1")] }), at);
    expect(rows).toEqual([
      {
        key: "a/permission/q1",
        agentId: "a",
        workspaceId: "ws-a",
        source: "paseo",
        kind: "question",
        title: "Two questions",
        since: UPDATED,
        blocking: true,
        requestId: "q1",
        capabilities: ["answer"],
        questions: [
          {
            question: "Which queue?",
            header: "Queue",
            options: [{ label: "worker", description: "The worker" }, { label: "dead-letter" }],
            multiSelect: false,
          },
          {
            question: "Which environments?",
            header: "Envs",
            options: [{ label: "dev" }, { label: "prod" }],
            multiSelect: true,
          },
        ],
      },
    ]);
  });

  it("titles a question request without a title by its question", () => {
    const single = question("q1", {
      title: undefined,
      input: { questions: [{ question: "Ship it?", options: [] }] },
    });
    const [row] = nativeRows(agent("a", { pendingPermissions: [single] }), at);
    expect(row?.title).toBe("Ship it?");
    expect(row?.questions?.[0]).toEqual({
      question: "Ship it?",
      header: "Ship it?",
      options: [],
      multiSelect: false,
    });
  });

  it("makes a permission row from any other request, and from a question it cannot read", () => {
    const rows = nativeRows(
      agent("a", {
        pendingPermissions: [tool, question("q2", { input: { questions: "nope" } })] as never,
      }),
      at,
    );
    expect(rows.map((row) => [row.kind, row.title, row.reason])).toEqual([
      ["permission", "Run npm test", "In the repository"],
      ["permission", "Two questions", undefined],
    ]);
    expect(rows[0]?.actions).toEqual([
      { id: "once", label: "Allow once", behavior: "allow", variant: "primary" },
      { id: "no", label: "Deny", behavior: "deny" },
    ]);
  });

  it("makes an error row from requiresAttention with an error, and none from other reasons", () => {
    const failed = agent("a", {
      requiresAttention: true,
      attentionReason: "error",
      attentionTimestamp: "2026-12-11T09:00:00.000Z",
      lastError: "Provider exited",
    });
    expect(nativeRows(failed, at)).toEqual([
      {
        key: "a/error",
        agentId: "a",
        workspaceId: "ws-a",
        source: "paseo",
        kind: "error",
        title: "Stopped on an error",
        reason: "Provider exited",
        since: Date.parse("2026-12-11T09:00:00.000Z"),
        blocking: false,
        capabilities: [],
      },
    ]);
    const finished = agent("b", { requiresAttention: true, attentionReason: "finished" });
    const asked = agent("c", { requiresAttention: true, attentionReason: "permission" });
    expect(nativeRows(finished, at)).toEqual([]);
    expect(nativeRows(asked, at)).toEqual([]);
  });

  it("reads no questions from input that holds none", () => {
    expect(readQuestions(undefined)).toBeNull();
    expect(readQuestions({ questions: [] })).toBeNull();
    expect(readQuestions({ questions: [{ header: "x" }] })).toBeNull();
  });
});

describe("answering a request", () => {
  const row = (kind: WorkRow["kind"]) => ({ kind }) as WorkRow;

  it("sends answers as updatedInput, on top of the request's input, with notes", () => {
    const request = question("q1");
    expect(
      permissionResponse(row("question"), request, {
        type: "answers",
        answers: { Queue: "worker", Envs: "dev, prod, staging too" },
        notes: { Queue: "  keep it small ", Envs: "  " },
        note: " thanks ",
      }),
    ).toEqual({
      behavior: "allow",
      updatedInput: {
        ...request.input,
        answers: { Queue: "worker", Envs: "dev, prod, staging too" },
        notes: { Queue: "  keep it small " },
        note: "thanks",
      },
    });
  });

  it("leaves notes out when there are none", () => {
    const sent = permissionResponse(row("question"), question("q1"), {
      type: "answers",
      answers: { Queue: "worker" },
    });
    expect(sent).toMatchObject({ behavior: "allow" });
    expect(Object.keys((sent as { updatedInput: object }).updatedInput)).toEqual([
      "questions",
      "answers",
    ]);
  });

  it("allows or denies through a request's own actions, and checks them", () => {
    const request = tool as never;
    expect(
      permissionResponse(row("permission"), request, {
        type: "decision",
        behavior: "allow",
        actionId: "once",
      }),
    ).toEqual({ behavior: "allow", selectedActionId: "once" });
    expect(
      permissionResponse(row("permission"), request, {
        type: "decision",
        behavior: "deny",
        message: "Not now",
      }),
    ).toEqual({ behavior: "deny", message: "Not now" });
    expect(
      permissionResponse(row("permission"), request, {
        type: "decision",
        behavior: "allow",
        actionId: "missing",
      }),
    ).toBe("The request has no action missing.");
    expect(
      permissionResponse(row("permission"), request, {
        type: "decision",
        behavior: "allow",
        actionId: "no",
      }),
    ).toBe("Deny does not allow.");
    expect(permissionResponse(row("permission"), request, { type: "answers", answers: {} })).toBe(
      "Only a question takes answers.",
    );
  });

  it("answers through respondToPermission, and refuses a request that went", async () => {
    const paseo = fakePaseo([agent("a", { pendingPermissions: [question("q1")] })]);
    const feed = createAgentFeed();
    const source = paseoNativeSource(feed);
    await feed.start(paseo.api);
    let rows: readonly WorkRow[] = [];
    source.watch((next) => (rows = next));
    const [first] = rows;
    expect(first?.kind).toBe("question");

    expect(
      await source.answer!(first!, { type: "answers", answers: { Queue: "worker", Envs: "dev" } }),
    ).toEqual({ ok: true });
    expect(paseo.responses).toEqual([
      {
        agentId: "a",
        requestId: "q1",
        response: {
          behavior: "allow",
          updatedInput: expect.objectContaining({ answers: { Queue: "worker", Envs: "dev" } }),
        },
      },
    ]);

    paseo.failRespond(new Error("daemon said no"));
    expect(await source.answer!(first!, { type: "decision", behavior: "deny" })).toEqual({
      ok: false,
      code: "failed",
      error: "daemon said no",
    });

    paseo.upsert(agent("a"));
    expect(rows).toEqual([]);
    expect(await source.answer!(first!, { type: "decision", behavior: "deny" })).toMatchObject({
      ok: false,
      code: "gone",
    });
  });

  it("keeps a request's age while it waits", async () => {
    let now = 5_000;
    const paseo = fakePaseo([agent("a", { pendingPermissions: [question("q1")], updatedAt: "" })]);
    const feed = createAgentFeed();
    const source = paseoNativeSource(feed, { now: () => now });
    await feed.start(paseo.api);
    let rows: readonly WorkRow[] = [];
    source.watch((next) => (rows = next));
    expect(rows[0]?.since).toBe(5_000);
    now = 9_000;
    paseo.upsert(
      agent("a", { pendingPermissions: [question("q1"), tool as never], updatedAt: "" }),
    );
    expect(rows.map((row) => row.since)).toEqual([5_000, 9_000]);
  });
});
