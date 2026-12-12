/**
 * Every pi-ask questionnaire as one Paseo question request. While the provider's channel is up,
 * the extension advertises itself as the session's form consumer `paseo`, so pi-ask publishes
 * each questionnaire in its `form` view (`ask.questions`) rather than asking question by
 * question through Pi's dialogs. For each questionnaire that opens there, this opens one Pi
 * `input` dialog carrying the whole questionnaire (`shared/questionnaire.ts`); the provider
 * shows it as one `question` request and answers the dialog with a `FormAnswer`, which runs the
 * questionnaire's `submit`, or cancels it, which runs its `cancel`.
 *
 * A questionnaire that closes another way (answered on the Attention screen, aborted, the
 * session ended) closes its dialog and tells the provider, which withdraws the request. An
 * answer pi-ask refuses (a question left blank), or one that is not a form answer at all,
 * leaves the questionnaire open, and it is asked again; after `MAX_REFUSED_ANSWERS` such answers
 * in a row it is cancelled instead, so a client that keeps sending bad answers cannot loop.
 */
import { dispatchAction, type ActionBus } from "pi-surface/actions";
import { isFormAnswer, isFormModel, type FormQuestionnaire } from "pi-surface/form";
import type { JsonObject } from "pi-surface/json";
import { listViews, onViewChanged, readView } from "pi-surface/views";

import {
  questionnaireClosedMessage,
  questionnaireDialogTitle,
  type QuestionnaireRequest,
} from "../shared/questionnaire.js";

/** How many answers in a row one questionnaire may be refused before it is cancelled. */
export const MAX_REFUSED_ANSWERS = 5;

/** The part of Pi's `ExtensionUIContext` the asker uses. */
export interface QuestionDialogs {
  input(
    title: string,
    placeholder?: string,
    opts?: { signal?: AbortSignal },
  ): Promise<string | undefined>;
  notify(message: string, type?: "info" | "warning" | "error"): void;
}

export interface QuestionAsker {
  /** Close every dialog it opened and stop. Idempotent. */
  dispose(): void;
}

/** Every questionnaire open in the session's form views now, by id. */
export function openQuestionnaires(bus: ActionBus): Map<string, FormQuestionnaire> {
  const open = new Map<string, FormQuestionnaire>();
  for (const info of listViews(bus)) {
    if (info.kind !== "form") continue;
    let model: unknown;
    try {
      model = readView(bus, info.id);
    } catch {
      continue;
    }
    if (!isFormModel(model)) continue;
    for (const questionnaire of model.questionnaires)
      if (!open.has(questionnaire.id)) open.set(questionnaire.id, questionnaire);
  }
  return open;
}

/** What the marked dialog carries for `questionnaire`. */
export function questionnaireRequest(questionnaire: FormQuestionnaire): QuestionnaireRequest {
  return {
    questionnaireId: questionnaire.id,
    ...(questionnaire.title ? { title: questionnaire.title } : {}),
    questions: questionnaire.questions.map((question) => ({
      question: question.question,
      ...(question.header ? { header: question.header } : {}),
      options: question.options.map((option) => ({
        label: option.label,
        ...(option.description ? { description: option.description } : {}),
      })),
      ...(question.multiSelect ? { multiSelect: true } : {}),
    })),
  };
}

/** Ask each questionnaire the session's form views hold through `ui`, until disposed. */
export function askQuestionnaires(input: {
  bus: ActionBus;
  ui: QuestionDialogs;
  warn?: (message: string) => void;
}): QuestionAsker {
  const { bus, ui } = input;
  const warn = input.warn ?? (() => undefined);
  /** The questionnaires asked now: their dialog, and whether its answer is being run. */
  const asked = new Map<string, { controller: AbortController; answering: boolean }>();
  /** Answers refused in a row, by questionnaire id. */
  const refused = new Map<string, number>();
  let disposed = false;
  let queued = false;

  const tellClosed = (id: string) => {
    try {
      ui.notify(questionnaireClosedMessage(id), "info");
    } catch {
      // A context Pi has retired has no provider left to tell.
    }
  };

  const settle = async (id: string, answer: JsonObject | null): Promise<void> => {
    const questionnaire = openQuestionnaires(bus).get(id);
    if (!questionnaire) return;
    const { action, args } = answer === null ? questionnaire.cancel : questionnaire.submit;
    // The questionnaire's own arguments, then the answer's fields, as bb's forms send them.
    await dispatchAction(bus, action, { ...args, ...answer });
  };

  const ask = (questionnaire: FormQuestionnaire) => {
    const { id } = questionnaire;
    const controller = new AbortController();
    const entry = { controller, answering: false };
    asked.set(id, entry);
    let dialog: Promise<string | undefined>;
    try {
      dialog = ui.input(questionnaireDialogTitle(questionnaireRequest(questionnaire)), undefined, {
        signal: controller.signal,
      });
    } catch (error) {
      dialog = Promise.reject(error);
    }
    dialog
      .then((value) => {
        // Closed here first: the provider was told, and nothing it sends counts.
        if (controller.signal.aborted || disposed) return;
        entry.answering = true;
        let answer: JsonObject | null = null;
        if (value !== undefined) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(value);
          } catch {
            parsed = undefined;
          }
          if (!isFormAnswer(parsed))
            throw new Error("The answer is not a well-formed form answer.");
          answer = parsed as unknown as JsonObject;
        }
        return settle(id, answer);
      })
      .then(
        () => void refused.delete(id),
        async (error: unknown) => {
          warn(`Personal Pi: the answer to "${id}" was not accepted: ${String(error)}`);
          const count = (refused.get(id) ?? 0) + 1;
          refused.set(id, count);
          if (count < MAX_REFUSED_ANSWERS || disposed) return;
          // Too many bad answers: stop asking and decline the questionnaire for the model.
          refused.delete(id);
          warn(`Personal Pi: "${id}" was cancelled after ${count} answers that were not accepted.`);
          await settle(id, null).catch(() => undefined);
        },
      )
      .finally(() => {
        if (asked.get(id) === entry) asked.delete(id);
        // Still open (pi-ask refused the answer): ask again.
        schedule();
      });
  };

  const sync = () => {
    queued = false;
    if (disposed) return;
    const open = openQuestionnaires(bus);
    for (const [id, entry] of [...asked]) {
      if (open.has(id) || entry.answering) continue;
      asked.delete(id);
      refused.delete(id);
      entry.controller.abort();
      tellClosed(id);
    }
    for (const [id, questionnaire] of open) if (!asked.has(id)) ask(questionnaire);
  };

  function schedule() {
    if (queued || disposed) return;
    queued = true;
    // After the announcing call returns: pi-ask announces from inside its own bookkeeping.
    queueMicrotask(sync);
  }

  const off = onViewChanged(bus, (id) => {
    if (listViews(bus).some((info) => info.id === id && info.kind === "form")) schedule();
    // A removed view is no longer listed: check the questionnaires asked now.
    else if (asked.size) schedule();
  });
  schedule();

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      off();
      for (const [id, entry] of asked) {
        entry.controller.abort();
        if (!entry.answering) tellClosed(id);
      }
      asked.clear();
    },
  };
}
