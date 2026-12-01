import { describe, expect, it } from "vitest";
import type { FormQuestionnaire } from "../contract.ts";
import { readAnswer, requestFor } from "../form-request.ts";

const questionnaire = (cancelArgs = true): FormQuestionnaire => ({
  id: "toolu_1",
  title: "Retry policy",
  questions: [
    { question: "Retry on 429?", options: [{ label: "Yes" }, { label: "No" }] },
    { question: "Anything else?", options: [] },
  ],
  submit: { action: "ask.submit", args: { id: "toolu_1" } },
  cancel: cancelArgs ? { action: "ask.cancel", args: { id: "toolu_1" } } : { action: "ask.cancel" },
});

describe("requestFor", () => {
  it("submits the trimmed answer with the submit reference's arguments", () => {
    const request = requestFor(questionnaire(), {
      outcome: "submitted",
      value: {
        answers: [
          { questionIndex: 0, optionIndexes: [0] },
          { questionIndex: 1, text: " back off ", notes: "" },
        ],
        globalNote: " thanks ",
      },
    });
    expect(request).toEqual({
      action: "ask.submit",
      args: {
        id: "toolu_1",
        answers: [
          { questionIndex: 0, optionIndexes: [0] },
          { questionIndex: 1, text: "back off" },
        ],
        globalNote: "thanks",
      },
    });
  });

  it("declines through the cancel reference when the user or a timeout cancelled", () => {
    for (const reason of ["user", "timeout"]) {
      expect(requestFor(questionnaire(), { outcome: "cancelled", reason })).toEqual({
        action: "ask.cancel",
        args: { id: "toolu_1" },
      });
    }
    expect(requestFor(questionnaire(false), { outcome: "cancelled", reason: "user" })).toEqual({
      action: "ask.cancel",
    });
  });

  it("sends nothing when the form was withdrawn for another reason", () => {
    expect(requestFor(questionnaire(), { outcome: "cancelled" })).toBeUndefined();
    expect(requestFor(questionnaire(), { outcome: "cancelled", reason: "shutdown" })).toBe(
      undefined,
    );
  });

  it("throws when the submitted value cannot be an answer", () => {
    const value = { answers: [{ questionIndex: -1 }] };
    expect(() => requestFor(questionnaire(), { outcome: "submitted", value })).toThrow(
      "The form's answer is not a well-formed answer.",
    );
  });
});

describe("readAnswer", () => {
  it("keeps only well-typed fields and drops empty ones", () => {
    expect(
      readAnswer({
        answers: [
          { questionIndex: 0, optionIndexes: [1, "2", 1.5], text: "  ", notes: " why " },
          { questionIndex: "1", text: "dropped" },
          null,
        ],
        globalNote: 7,
      }),
    ).toEqual({ answers: [{ questionIndex: 0, optionIndexes: [1], notes: "why" }] });
  });

  it("reads a missing or malformed value as no answers", () => {
    expect(readAnswer(undefined)).toEqual({ answers: [] });
    expect(readAnswer({ answers: "none" })).toEqual({ answers: [] });
  });
});
