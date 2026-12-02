import { actionRegistry } from "pi-surface/actions";
import { viewRegistry } from "pi-surface/views";
import { describe, expect, it } from "vitest";

import type { ActionResultMessage } from "../shared/channel-protocol.js";
import { MAX_ACTION_ERROR_LENGTH, errorText, findQuestionnaire, serveRequests } from "./actions.js";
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
