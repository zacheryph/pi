import type { ProviderPermissionRequest } from "@getpaseo/plugin/server/provider";
import { describe, expect, test, vi } from "vitest";

import type { ChannelView, JsonValue } from "../shared/channel-protocol.js";
import type { ActionOutcome } from "../shared/actions-rpc.js";
import type { ActionRouter } from "./actions.js";
import { silentLogger } from "./logger.js";
import {
  nativeQuestionnaire,
  QUESTIONNAIRE_PERMISSION_PREFIX,
  splitMultiSelect,
  watchQuestionnaires,
} from "./questionnaires.js";
import { createViewStore } from "./views.js";

const ref = (action: string, id: string) => ({ action, args: { id } });

/** pi-ask's questionnaire as its form view holds it. */
function questionnaire(id: string, questions: JsonValue[], title?: string): JsonValue {
  return {
    id,
    ...(title ? { title } : {}),
    questions,
    submit: ref("ask.submit", id),
    cancel: ref("ask.cancel", id),
  };
}

const form = (...questionnaires: JsonValue[]): ChannelView => ({
  id: "ask.questions",
  kind: "form",
  title: "Questions",
  model: { questionnaires },
});

const twoQuestions = questionnaire("call-1", [
  {
    question: "Which database?",
    header: "Database",
    options: [{ label: "Postgres", description: "The usual" }, { label: "SQLite" }],
  },
  {
    question: "Which features?",
    header: "Features",
    multiSelect: true,
    options: [{ label: "Auth" }, { label: "Search, full text" }, { label: "Search" }],
  },
]);

describe("a questionnaire as a question card", () => {
  test("carries every question, with unique headers and labels the card can split", () => {
    const native = nativeQuestionnaire(twoQuestions)!;
    expect(native.request).toEqual({
      id: `${QUESTIONNAIRE_PERMISSION_PREFIX}call-1`,
      name: "Pi ask",
      kind: "question",
      title: "Questions (2)",
      input: {
        questions: [
          {
            id: "q0",
            header: "Database",
            question: "Which database?",
            options: [{ label: "Postgres", description: "The usual" }, { label: "SQLite" }],
            multiSelect: false,
            allowOther: true,
            allowEmpty: false,
          },
          {
            id: "q1",
            header: "Features",
            question: "Which features?",
            options: [{ label: "Auth" }, { label: "Search,full text" }, { label: "Search" }],
            multiSelect: true,
            allowOther: true,
            allowEmpty: false,
          },
        ],
      },
      metadata: { questionnaireId: "call-1" },
    });
  });

  test("names questions without headers, and keeps two equal headers apart", () => {
    const native = nativeQuestionnaire(
      questionnaire(
        "call-2",
        [
          { question: "First?", options: [] },
          { question: "Second?", header: "Pick", options: [] },
          { question: "Third?", header: "Pick", options: [] },
        ],
        "A few things",
      ),
    )!;
    expect(native.request.title).toBe("A few things");
    const questions = native.request.input?.questions as Array<{ header: string }>;
    expect(questions.map((question) => question.header)).toEqual([
      "Question 1",
      "Pick",
      "Pick (2)",
    ]);
  });

  test("a lone multi-select is titled by its question", () => {
    const native = nativeQuestionnaire(
      questionnaire("call-3", [
        { question: "Which ones?\nPick any.", multiSelect: true, options: [{ label: "A" }] },
      ]),
    )!;
    expect(native.request.title).toBe("Which ones?");
    expect((native.request.input?.questions as Array<{ header: string }>)[0]!.header).toBe(
      "Response",
    );
  });

  test("is not one without an id or questions", () => {
    expect(nativeQuestionnaire({ id: "", questions: [{ question: "?" }] })).toBeNull();
    expect(nativeQuestionnaire({ id: "x", questions: [] })).toBeNull();
    expect(nativeQuestionnaire({ id: "x", questions: [{ question: "" }] })).toBeNull();
  });

  test("reads the card's answers back as pi-ask's answer", () => {
    const native = nativeQuestionnaire(twoQuestions)!;
    expect(native.read({ Database: "SQLite", Features: "Search,full text, Auth" })).toEqual({
      answers: [
        { questionIndex: 0, optionIndexes: [1] },
        { questionIndex: 1, optionIndexes: [1, 0] },
      ],
    });
    expect(native.read({ Database: "MySQL", Features: "Search, and tags" })).toEqual({
      answers: [
        { questionIndex: 0, text: "MySQL" },
        { questionIndex: 1, optionIndexes: [2], text: "and tags" },
      ],
    });
    // Every question needs an answer.
    expect(native.read({ Database: "SQLite" })).toBeNull();
    expect(native.read(undefined)).toBeNull();
  });
});

describe("splitting a multi-select answer", () => {
  test("takes the longest label first, then leaves the rest as typed text", () => {
    expect(splitMultiSelect("Search,full text, Search", ["Search", "Search,full text"])).toEqual({
      picked: [1, 0],
      typed: "",
    });
    expect(splitMultiSelect("my own words", ["A"])).toEqual({ picked: [], typed: "my own words" });
  });
});

function fakeActions(outcomes: ActionOutcome[] = []) {
  const answers: Array<[string, JsonValue]> = [];
  const actions = {
    answerForms: () => () => undefined,
    answer: vi.fn(async (_target, questionnaireId: string, answer: JsonValue) => {
      answers.push([questionnaireId, answer]);
      return outcomes.shift() ?? { ok: true, result: { status: "answered" } };
    }),
  } as unknown as ActionRouter;
  return { actions, answers };
}

function watched(outcomes?: ActionOutcome[]) {
  const views = createViewStore();
  views.open("session-1", "agent-1");
  const { actions, answers } = fakeActions(outcomes);
  const raised: ProviderPermissionRequest[] = [];
  const resolved: string[] = [];
  const questionnaires = watchQuestionnaires({
    sessionId: "session-1",
    views,
    actions,
    logger: silentLogger,
    raised: (request) => raised.push(request),
    resolved: (permissionId) => resolved.push(permissionId),
  });
  return { views, answers, raised, resolved, questionnaires };
}

const ID = `${QUESTIONNAIRE_PERMISSION_PREFIX}call-1`;

describe("following a session's questionnaires", () => {
  test("raises each once, and resolves it when it leaves the form", () => {
    const { views, raised, resolved } = watched();
    views.replace("session-1", [form(twoQuestions)]);
    views.set("session-1", "todo.summary", {
      id: "todo.summary",
      kind: "summary",
      title: "T",
      model: null,
    });
    views.set("session-1", "ask.questions", form(twoQuestions));
    expect(raised.map((request) => request.id)).toEqual([ID]);
    views.set("session-1", "ask.questions", null);
    expect(resolved).toEqual([ID]);
  });

  test("resolves every card when the session's connection ends", () => {
    const { views, resolved } = watched();
    views.replace("session-1", [form(twoQuestions)]);
    views.ended("session-1");
    expect(resolved).toEqual([ID]);
  });

  test("answers from the card, resolves it, and does not raise it while the form catches up", async () => {
    const { views, answers, raised, resolved, questionnaires } = watched();
    views.replace("session-1", [form(twoQuestions)]);
    expect(
      questionnaires.respond(ID, {
        behavior: "allow",
        updatedInput: { answers: { Database: "Postgres", Features: "Auth" } },
      }),
    ).toBe(true);
    await vi.waitFor(() => expect(resolved).toEqual([ID]));
    expect(answers).toEqual([
      [
        "call-1",
        {
          answers: [
            { questionIndex: 0, optionIndexes: [0] },
            { questionIndex: 1, optionIndexes: [0] },
          ],
        },
      ],
    ]);
    // The form still holds it for a moment: no second card.
    views.set("session-1", "ask.questions", form(twoQuestions));
    expect(raised).toHaveLength(1);
    views.set("session-1", "ask.questions", null);
    expect(resolved).toEqual([ID]);
  });

  test("declines on deny, and leaves other permissions to Pi's dialogs", async () => {
    const { views, answers, questionnaires } = watched();
    views.replace("session-1", [form(twoQuestions)]);
    expect(questionnaires.respond("dialog-1", { behavior: "deny" })).toBe(false);
    expect(questionnaires.respond(ID, { behavior: "deny" })).toBe(true);
    await vi.waitFor(() => expect(answers).toEqual([["call-1", null]]));
  });

  test("shows the card again when Pi refuses the answer or a question has none", async () => {
    const { views, answers, raised, resolved, questionnaires } = watched([
      { ok: false, code: "failed", error: "Question 1 has no answer." },
    ]);
    views.replace("session-1", [form(twoQuestions)]);
    questionnaires.respond(ID, {
      behavior: "allow",
      updatedInput: { answers: { Database: "Postgres", Features: "Auth" } },
    });
    await vi.waitFor(() => expect(raised).toHaveLength(2));
    questionnaires.respond(ID, { behavior: "allow", updatedInput: { answers: {} } });
    expect(raised).toHaveLength(3);
    expect(answers).toHaveLength(1);
    expect(resolved).toEqual([]);
  });

  test("declines every open questionnaire for a message", async () => {
    const { views, answers, resolved, questionnaires } = watched();
    views.replace("session-1", [
      form(twoQuestions, questionnaire("call-2", [{ question: "?", options: [] }])),
    ]);
    await questionnaires.declineAll();
    expect(answers).toEqual([
      ["call-1", null],
      ["call-2", null],
    ]);
    expect(resolved).toEqual([ID, `${QUESTIONNAIRE_PERMISSION_PREFIX}call-2`]);
  });

  test("hears nothing once stopped", () => {
    const { views, raised, questionnaires } = watched();
    questionnaires.stop();
    views.replace("session-1", [form(twoQuestions)]);
    expect(raised).toEqual([]);
  });
});
