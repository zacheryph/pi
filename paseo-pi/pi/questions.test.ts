import { actionRegistry } from "pi-surface/actions";
import { viewRegistry } from "pi-surface/views";
import { describe, expect, it, vi } from "vitest";

import { readQuestionnaireClosed, readQuestionnaireDialog } from "../shared/questionnaire.js";
import { askQuestionnaires, MAX_REFUSED_ANSWERS, type QuestionDialogs } from "./questions.js";
import { testBus } from "./test-utils/bus.js";

/**
 * A session with a form like pi-ask's: open questionnaires, a `submit` that refuses an answer
 * leaving a question blank and closes the questionnaire otherwise, and a `cancel`.
 */
function session(open: string[] = []) {
  const bus = testBus();
  const calls: unknown[] = [];
  const views = viewRegistry(bus);
  const close = (id: string) => {
    open.splice(open.indexOf(id), 1);
    views.changed("ask.questions");
  };
  const actions = actionRegistry(bus);
  actions.define({
    id: "ask.submit",
    title: "Answer",
    handler: (args) => {
      const { id, answers } = args as { id: string; answers: unknown[] };
      calls.push(["ask.submit", args]);
      if (answers.length < 2) throw new Error("Answer every question.");
      close(id);
      return { status: "answered" };
    },
  });
  actions.define({
    id: "ask.cancel",
    title: "Decline",
    handler: (args) => {
      calls.push(["ask.cancel", args]);
      close((args as { id: string }).id);
      return { status: "cancelled" };
    },
  });
  views.define({
    id: "ask.questions",
    kind: "form",
    title: "Questions",
    model: () =>
      open.length
        ? {
            questionnaires: open.map((id) => ({
              id,
              questions: [
                { question: "Which scope?", header: "Scope", options: [{ label: "Server" }] },
                { question: "Anything else?", options: [] },
              ],
              submit: { action: "ask.submit", args: { id } },
              cancel: { action: "ask.cancel", args: { id } },
            })),
          }
        : undefined,
  });
  const ask = (id: string) => {
    open.push(id);
    views.changed("ask.questions");
  };
  return { bus, calls, ask, close };
}

/** Pi's dialogs, each `input` waiting until the test answers it. */
function dialogs() {
  const opened: Array<{
    title: string;
    signal: AbortSignal | undefined;
    answer(value: string | undefined): void;
  }> = [];
  const notes: string[] = [];
  const ui: QuestionDialogs = {
    input: (title, _placeholder, opts) =>
      new Promise((resolve) => {
        opened.push({ title, signal: opts?.signal, answer: resolve });
      }),
    notify: (message) => void notes.push(message),
  };
  return { ui, opened, notes };
}

const full = {
  answers: [
    { questionIndex: 0, optionIndexes: [0] },
    { questionIndex: 1, text: "no" },
  ],
};

describe("askQuestionnaires", () => {
  it("asks each questionnaire that opens in one dialog, and runs its submit with the answer", async () => {
    const { bus, calls, ask } = session();
    const { ui, opened, notes } = dialogs();
    askQuestionnaires({ bus, ui });
    ask("call-1");
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    expect(readQuestionnaireDialog(opened[0]!.title)).toEqual({
      questionnaireId: "call-1",
      questions: [
        { question: "Which scope?", header: "Scope", options: [{ label: "Server" }] },
        { question: "Anything else?", options: [] },
      ],
    });

    opened[0]!.answer(JSON.stringify(full));
    await vi.waitFor(() => expect(calls).toEqual([["ask.submit", { id: "call-1", ...full }]]));
    // Closed by its own answer: nothing to withdraw, nothing asked again.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(opened).toHaveLength(1);
    expect(notes).toEqual([]);
  });

  it("asks a questionnaire already open when it starts", async () => {
    const { bus } = session(["call-1"]);
    const { ui, opened } = dialogs();
    askQuestionnaires({ bus, ui });
    await vi.waitFor(() => expect(opened).toHaveLength(1));
  });

  it("runs the questionnaire's cancel when the dialog is cancelled", async () => {
    const { bus, calls } = session(["call-1"]);
    const { ui, opened } = dialogs();
    askQuestionnaires({ bus, ui });
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    opened[0]!.answer(undefined);
    await vi.waitFor(() => expect(calls).toEqual([["ask.cancel", { id: "call-1" }]]));
  });

  it("asks again when pi-ask refuses the answer", async () => {
    const warnings: string[] = [];
    const { bus, calls } = session(["call-1"]);
    const { ui, opened } = dialogs();
    askQuestionnaires({ bus, ui, warn: (message) => warnings.push(message) });
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    const partial = { answers: [{ questionIndex: 0, optionIndexes: [0] }] };
    opened[0]!.answer(JSON.stringify(partial));
    await vi.waitFor(() => expect(opened).toHaveLength(2));
    expect(calls).toEqual([["ask.submit", { id: "call-1", ...partial }]]);
    expect(warnings).toEqual([expect.stringContaining("Answer every question.")]);
  });

  it("cancels the questionnaire after answers that are not form answers keep coming", async () => {
    const warnings: string[] = [];
    const { bus, calls } = session(["call-1"]);
    const opened: string[] = [];
    // A client that answers every dialog at once with text that is no form answer.
    const ui: QuestionDialogs = {
      input: async (title) => {
        opened.push(title);
        return "Log each retry";
      },
      notify: () => undefined,
    };
    askQuestionnaires({ bus, ui, warn: (message) => warnings.push(message) });
    await vi.waitFor(() => expect(calls).toEqual([["ask.cancel", { id: "call-1" }]]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(opened).toHaveLength(MAX_REFUSED_ANSWERS);
    expect(warnings).toHaveLength(MAX_REFUSED_ANSWERS + 1);
    expect(warnings.at(-1)).toContain("cancelled");
  });

  it("closes the dialog and tells the provider when the questionnaire closes elsewhere", async () => {
    const { bus, close } = session(["call-1"]);
    const { ui, opened, notes } = dialogs();
    askQuestionnaires({ bus, ui });
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    close("call-1");
    await vi.waitFor(() => expect(opened[0]!.signal?.aborted).toBe(true));
    expect(notes.map(readQuestionnaireClosed)).toEqual(["call-1"]);
  });

  it("closes its dialogs and tells the provider when disposed", async () => {
    const { bus, calls, ask } = session(["call-1"]);
    const { ui, opened, notes } = dialogs();
    const asker = askQuestionnaires({ bus, ui });
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    asker.dispose();
    expect(opened[0]!.signal?.aborted).toBe(true);
    expect(notes.map(readQuestionnaireClosed)).toEqual(["call-1"]);
    // Nothing more is asked or answered.
    ask("call-2");
    opened[0]!.answer(JSON.stringify(full));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(opened).toHaveLength(1);
    expect(calls).toEqual([]);
  });
});
