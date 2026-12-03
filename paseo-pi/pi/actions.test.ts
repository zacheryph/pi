import { actionRegistry } from "pi-surface/actions";
import { viewRegistry } from "pi-surface/views";
import { describe, expect, it, vi } from "vitest";

import {
  MAX_CHANNEL_LINE_BYTES,
  MAX_CHANNEL_VIEW_BYTES,
  type ActionResultMessage,
} from "../shared/channel-protocol.js";
import {
  MAX_ACTION_ERROR_LENGTH,
  MAX_ACTION_RESULT_BYTES,
  errorText,
  findQuestionnaire,
  serveRequests,
} from "./actions.js";
import { testBus } from "./test-utils/bus.js";

const questionnaire = (id: string) => ({
  id,
  questions: [{ question: "Which limit?", options: [{ label: "5" }, { label: "8" }] }],
  submit: { action: "ask.submit", args: { id } },
  cancel: { action: "ask.cancel", args: { id } },
});

/** A bus with pi-ask's form actions and a form view holding `open`, and what the actions saw. */
function session(open: string[] = ["call-1"]) {
  const bus = testBus();
  const calls: unknown[] = [];
  const actions = actionRegistry(bus);
  actions.define({
    id: "ask.submit",
    title: "Answer",
    handler: (args) => {
      calls.push(["ask.submit", args]);
      return { status: "answered" };
    },
  });
  actions.define({
    id: "ask.cancel",
    title: "Decline",
    handler: (args) => {
      calls.push(["ask.cancel", args]);
    },
  });
  actions.define({
    id: "todo.unblock",
    title: "Reply",
    handler: () => {
      throw new Error("Task limit is no longer waiting on you.");
    },
  });
  const views = viewRegistry(bus);
  views.define({
    id: "ask.questions",
    kind: "form",
    title: "Questions",
    model: () => (open.length ? { questionnaires: open.map(questionnaire) } : undefined),
  });
  const sent: ActionResultMessage[] = [];
  const server = serveRequests({ bus, send: (message) => sent.push(message) });
  const settled = async (count: number) => {
    for (let i = 0; i < 20 && sent.length < count; i += 1)
      await new Promise((resolve) => setImmediate(resolve));
    return sent;
  };
  return { bus, calls, sent, server, settled };
}

describe("the provider's requests", () => {
  it("runs an action and answers with its result or its error", async () => {
    const { server, settled } = session();
    server.handle({ type: "action", requestId: "r1", action: "ask.submit", args: { id: "x" } });
    server.handle({ type: "action", requestId: "r2", action: "todo.unblock" });
    server.handle({ type: "action", requestId: "r3", action: "todo.nope" });
    const byId = (a: ActionResultMessage, b: ActionResultMessage) =>
      a.requestId.localeCompare(b.requestId);
    expect((await settled(3)).sort(byId)).toEqual([
      { type: "action.result", requestId: "r1", ok: true, result: { status: "answered" } },
      {
        type: "action.result",
        requestId: "r2",
        ok: false,
        error: "Task limit is no longer waiting on you.",
      },
      { type: "action.result", requestId: "r3", ok: false, error: 'Unknown action "todo.nope".' },
    ]);
  });

  it("answers a questionnaire through its submit, and declines it through its cancel", async () => {
    const { server, settled, calls } = session(["call-1", "call-2"]);
    const answer = { answers: [{ questionIndex: 0, optionIndexes: [1] }], globalNote: "thanks" };
    server.handle({ type: "form.answer", requestId: "r1", questionnaireId: "call-2", answer });
    server.handle({
      type: "form.answer",
      requestId: "r2",
      questionnaireId: "call-1",
      answer: null,
    });
    expect((await settled(2)).sort((a, b) => a.requestId.localeCompare(b.requestId))).toEqual([
      { type: "action.result", requestId: "r1", ok: true, result: { status: "answered" } },
      { type: "action.result", requestId: "r2", ok: true },
    ]);
    // The questionnaire's own arguments, then the answer's fields.
    expect(calls).toEqual([
      ["ask.submit", { id: "call-2", ...answer }],
      ["ask.cancel", { id: "call-1" }],
    ]);
  });

  it("refuses an answer to a questionnaire that is not open, and a malformed answer", async () => {
    const { server, settled, calls } = session(["call-1"]);
    server.handle({
      type: "form.answer",
      requestId: "r1",
      questionnaireId: "call-9",
      answer: { answers: [] },
    });
    server.handle({
      type: "form.answer",
      requestId: "r2",
      questionnaireId: "call-1",
      answer: { answers: "8" },
    });
    expect((await settled(2)).sort((a, b) => a.requestId.localeCompare(b.requestId))).toEqual([
      {
        type: "action.result",
        requestId: "r1",
        ok: false,
        error: 'Questionnaire "call-9" is no longer open.',
      },
      {
        type: "action.result",
        requestId: "r2",
        ok: false,
        error: "The answer is not a well-formed form answer.",
      },
    ]);
    expect(calls).toEqual([]);
  });

  it("answers a result too large to send with an error, not silence", async () => {
    const bus = testBus();
    actionRegistry(bus).define({ id: "big.read", title: "Read", handler: () => "x".repeat(2048) });
    actionRegistry(bus).define({ id: "small.read", title: "Read", handler: () => "x".repeat(10) });
    const sent: ActionResultMessage[] = [];
    const server = serveRequests({ bus, send: (m) => sent.push(m), maxResultBytes: 1024 });
    server.handle({ type: "action", requestId: "r1", action: "big.read" });
    server.handle({ type: "action", requestId: "r2", action: "small.read" });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.sort((a, b) => a.requestId.localeCompare(b.requestId))).toEqual([
      {
        type: "action.result",
        requestId: "r1",
        ok: false,
        error: "The action ran, but its result is too large to send: 3 KB, over 1 KB.",
      },
      { type: "action.result", requestId: "r2", ok: true, result: "x".repeat(10) },
    ]);
    // By default, a view's limit: far under the channel's line limit.
    expect(MAX_ACTION_RESULT_BYTES).toBe(MAX_CHANNEL_VIEW_BYTES);
    expect(MAX_ACTION_RESULT_BYTES * 4).toBeLessThan(MAX_CHANNEL_LINE_BYTES);
  });

  it("answers nothing once disposed", async () => {
    const { server, sent } = session();
    server.handle({ type: "action", requestId: "r1", action: "ask.submit" });
    server.dispose();
    server.handle({ type: "action", requestId: "r2", action: "ask.submit" });
    await new Promise((resolve) => setImmediate(resolve));
    expect(sent).toEqual([]);
  });

  it("finds questionnaires in every form view, and skips one that throws or is malformed", () => {
    const { bus } = session([]);
    const views = viewRegistry(bus);
    views.define({
      id: "broken.form",
      kind: "form",
      title: "Broken",
      model: () => {
        throw new Error("no");
      },
    });
    views.define({
      id: "odd.form",
      kind: "form",
      title: "Odd",
      model: () => ({ nope: 1 }) as never,
    });
    views.define({
      id: "other.form",
      kind: "form",
      title: "Other",
      model: () => ({ questionnaires: [questionnaire("q-9")] }),
    });
    expect(findQuestionnaire(bus, "q-9")?.id).toBe("q-9");
    expect(findQuestionnaire(bus, "call-1")).toBeUndefined();
  });
});

describe("errorText", () => {
  it("is one bounded, non-blank text, never ending in half a surrogate pair", () => {
    expect(errorText(new Error("  "))).toBe("The action failed.");
    expect(errorText("plain")).toBe("plain");
    const long = `${"a".repeat(MAX_ACTION_ERROR_LENGTH - 1)}😀tail`;
    expect(errorText(new Error(long))).toBe("a".repeat(MAX_ACTION_ERROR_LENGTH - 1));
    expect(errorText(new Error("b".repeat(900)))).toHaveLength(MAX_ACTION_ERROR_LENGTH);
  });
});
