// The action a questionnaire's outcome runs: its `submit` with the answer, or
// its `cancel`. Shared by the server's question bridge and the app's pages, so
// it imports no session or server code, only types and pure pi-surface guards.
import { isFormAnswer } from "pi-surface/form";
import type { ActionRequest, FormAnswer, FormQuestionnaire, JsonObject } from "./contract.ts";

/** How a form shown for a questionnaire ended. */
export type FormOutcome =
  | { outcome: "submitted"; value: unknown }
  | { outcome: "cancelled"; reason?: string };

/** Cancellations that mean the user declined; any other (bb stopping, a restart) answers nothing. */
const DECLINED: ReadonlySet<string | undefined> = new Set(["user", "timeout"]);

/**
 * The request a form's outcome sends: the questionnaire's `submit` with the
 * answer, its `cancel` when the user declined, or undefined when the form was
 * withdrawn for another reason. Throws when a submitted value is not an answer.
 */
export function requestFor(
  questionnaire: FormQuestionnaire,
  result: FormOutcome,
): ActionRequest | undefined {
  if (result.outcome === "cancelled") {
    if (!DECLINED.has(result.reason)) return undefined;
    const { action, args } = questionnaire.cancel;
    return args ? { action, args } : { action };
  }
  const answer = readAnswer(result.value);
  if (!isFormAnswer(answer)) throw new Error("The form's answer is not a well-formed answer.");
  const { action, args } = questionnaire.submit;
  return { action, args: { ...args, ...answer } as JsonObject };
}

/** The form's value, narrowed to a `FormAnswer`; the questionnaire's owner checks the rest. */
export function readAnswer(value: unknown): FormAnswer {
  const raw = (value ?? {}) as { answers?: unknown; globalNote?: unknown };
  const answers = Array.isArray(raw.answers)
    ? raw.answers.flatMap((item) => {
        const entry = (item ?? {}) as {
          questionIndex?: unknown;
          optionIndexes?: unknown;
          text?: unknown;
          notes?: unknown;
        };
        if (!Number.isSafeInteger(entry.questionIndex)) return [];
        const optionIndexes = Array.isArray(entry.optionIndexes)
          ? entry.optionIndexes.filter((index): index is number => Number.isSafeInteger(index))
          : [];
        const text = typeof entry.text === "string" ? entry.text.trim() : "";
        const notes = typeof entry.notes === "string" ? entry.notes.trim() : "";
        return [
          {
            questionIndex: entry.questionIndex as number,
            ...(optionIndexes.length ? { optionIndexes } : {}),
            ...(text ? { text } : {}),
            ...(notes ? { notes } : {}),
          },
        ];
      })
    : [];
  const globalNote = typeof raw.globalNote === "string" ? raw.globalNote.trim() : "";
  return { answers, ...(globalNote ? { globalNote } : {}) };
}
