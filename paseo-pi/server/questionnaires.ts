/**
 * pi-ask's questionnaires as Paseo's own question card, in the agent that asks them.
 *
 * A questionnaire (one `ask`, of one question or several) reaches the provider as a pi-ask form
 * view (`ask.questions`); the core maps Pi's own dialogs to questions itself, but they carry no
 * descriptions and no free text. This has pi-ask send every question of the session here, whether
 * or not a Paseo client is open, and raises each open questionnaire as a `session.permission`
 * with every question in it, so the agent shows the card, its status says it waits on you, and
 * Paseo alerts as it does for a dialog. An answer from the card goes to Pi as `form.answer`, and
 * a questionnaire that leaves the form (answered by another client, cancelled, or its Pi gone)
 * resolves the card.
 *
 * The card keys each answer by its question's header and joins a multi-select's checked labels,
 * then any typed text, with ", " (as Paseo's own ACP elicitation reads it), so headers are made
 * unique within a questionnaire and a multi-select's labels lose ", ".
 */
import type {
  ProviderPermissionRequest,
  ProviderPermissionResponse,
} from "@getpaseo/plugin/server/provider";

import type { ChannelView, JsonValue } from "../shared/channel-protocol.js";
import type { ActionRouter } from "./actions.js";
import { formsOf } from "./actions.js";
import type { Logger } from "./logger.js";
import type { ViewStore } from "./views.js";

/** The permission id of a questionnaire: never one of Pi's dialog ids. */
export const QUESTIONNAIRE_PERMISSION_PREFIX = "pi-ask:";
/** The header of a questionnaire's only question, when it has none of its own. */
const SINGLE_HEADER = "Response";
/** The longest header and title the card shows whole. */
const MAX_HEADER = 48;
const MAX_TITLE = 120;

type JsonObject = { [key: string]: JsonValue };
const record = (value: JsonValue | undefined): JsonObject | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
const text = (value: JsonValue | undefined) => (typeof value === "string" ? value.trim() : "");
const clip = (value: string, max: number) =>
  value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;

/** A pi-surface `FormAnswer`: per question, chosen options by index, typed text, or both. */
export interface QuestionnaireAnswer {
  answers: Array<{ questionIndex: number; optionIndexes?: number[]; text?: string }>;
}

interface CardQuestion {
  header: string;
  multiSelect: boolean;
  /** The card's label of each of the question's options, by the option's index. */
  labels: string[];
}

/** One open questionnaire as the card shows it, and how to read the card's answer back. */
export interface NativeQuestionnaire {
  questionnaireId: string;
  request: ProviderPermissionRequest;
  /** The answer the card sent, as pi-ask takes it, or null when a question has none. */
  read(answers: Readonly<Record<string, JsonValue>> | undefined): QuestionnaireAnswer | null;
}

function unique(wanted: string, used: Set<string>): string {
  let value = wanted;
  for (let suffix = 2; used.has(value); suffix += 1) value = `${wanted} (${suffix})`;
  used.add(value);
  return value;
}

/**
 * The checked labels from the front of a multi-select's answer, longest first, and the typed
 * text that follows them, as Paseo's card joins them.
 */
export function splitMultiSelect(
  answer: string,
  labels: readonly string[],
): { picked: number[]; typed: string } {
  let remaining = answer;
  const picked: number[] = [];
  const byLength = labels
    .map((label, index) => ({ label, index }))
    .sort((a, b) => b.label.length - a.label.length);
  while (remaining.length > 0) {
    const next = byLength.find(
      ({ label, index }) =>
        !picked.includes(index) && (remaining === label || remaining.startsWith(`${label}, `)),
    );
    if (!next) break;
    picked.push(next.index);
    remaining = remaining === next.label ? "" : remaining.slice(next.label.length + 2);
  }
  return { picked, typed: remaining.trim() };
}

/** A questionnaire from a form view as a question card, or null when it is not one. */
export function nativeQuestionnaire(value: JsonValue): NativeQuestionnaire | null {
  const questionnaire = record(value);
  const questionnaireId = text(questionnaire?.id);
  const raw = Array.isArray(questionnaire?.questions) ? questionnaire.questions : [];
  if (!questionnaire || !questionnaireId || raw.length === 0) return null;
  const headers = new Set<string>();
  const card: CardQuestion[] = [];
  const questions: JsonObject[] = [];
  for (const [index, entry] of raw.entries()) {
    const question = record(entry);
    const asked = text(question?.question);
    if (!question || !asked) return null;
    const multiSelect = question.multiSelect === true;
    const header = unique(
      clip(
        text(question.header) || (raw.length === 1 ? SINGLE_HEADER : `Question ${index + 1}`),
        MAX_HEADER,
      ),
      headers,
    );
    const used = new Set<string>();
    const options: JsonObject[] = [];
    const labels: string[] = [];
    for (const optionEntry of Array.isArray(question.options) ? question.options : []) {
      const option = record(optionEntry);
      const label = text(option?.label);
      if (!label) return null;
      // The card joins checked labels with ", ": a label holding one would read as two.
      const shown = unique(multiSelect ? label.replace(/,\s+/g, ",") : label, used);
      const description = text(option?.description);
      labels.push(shown);
      options.push({ label: shown, ...(description ? { description } : {}) });
    }
    card.push({ header, multiSelect, labels });
    questions.push({
      id: `q${index}`,
      header,
      question: asked,
      options,
      multiSelect,
      // pi-ask takes an answer in the user's own words for every question.
      allowOther: true,
      allowEmpty: false,
    });
  }
  const first = text(questions[0]?.question as JsonValue).split("\n", 1)[0] ?? "";
  const title = clip(
    text(questionnaire.title) ||
      (questions.length === 1 ? first : `Questions (${questions.length})`),
    MAX_TITLE,
  );
  return {
    questionnaireId,
    request: {
      id: `${QUESTIONNAIRE_PERMISSION_PREFIX}${questionnaireId}`,
      name: "Pi ask",
      kind: "question",
      title,
      input: { questions },
      metadata: { questionnaireId },
    },
    read(answers) {
      const result: QuestionnaireAnswer = { answers: [] };
      for (const [questionIndex, question] of card.entries()) {
        const answer = text(answers?.[question.header]);
        if (!answer) return null;
        if (question.multiSelect) {
          const { picked, typed } = splitMultiSelect(answer, question.labels);
          result.answers.push({
            questionIndex,
            ...(picked.length ? { optionIndexes: picked } : {}),
            ...(typed ? { text: typed } : {}),
          });
          continue;
        }
        const option = question.labels.indexOf(answer);
        result.answers.push(
          option >= 0
            ? { questionIndex, optionIndexes: [option] }
            : { questionIndex, text: answer },
        );
      }
      return result;
    },
  };
}

/** The open questionnaires in a session's views, as question cards, by permission id. */
export function nativeQuestionnaires(
  views: readonly ChannelView[],
): Map<string, NativeQuestionnaire> {
  const found = new Map<string, NativeQuestionnaire>();
  for (const value of formsOf(views).questionnaires) {
    const native = nativeQuestionnaire(value);
    if (native) found.set(native.request.id, native);
  }
  return found;
}

export interface SessionQuestionnaires {
  /**
   * Answer a questionnaire's card. False when the permission is not a questionnaire's, so the
   * caller hands it to Pi's dialogs.
   */
  respond(permissionId: string, response: ProviderPermissionResponse): boolean;
  /** Decline every open questionnaire: the user sent a message instead of answering. */
  declineAll(): Promise<void>;
  /** Stop following the session; its cards stay with the session, which is closing. */
  stop(): void;
}

/** Raise each open questionnaire of the session as a question card, and resolve it once it goes. */
export function watchQuestionnaires(input: {
  sessionId: string;
  views: ViewStore;
  actions: ActionRouter;
  logger: Logger;
  raised(request: ProviderPermissionRequest): void;
  resolved(permissionId: string): void;
}): SessionQuestionnaires {
  const { sessionId, views, actions, logger, raised, resolved } = input;
  /** The cards raised and not yet resolved, by permission id. */
  const open = new Map<string, NativeQuestionnaire>();
  /**
   * Cards resolved by an answer while their questionnaire may still be in the form, which sends
   * its change a moment later: kept until it leaves, so it is not raised again.
   */
  const settled = new Set<string>();
  let stopped = false;
  /** The ids of the session's form views, so a removed one still counts as a form's change. */
  const forms = new Set<string>();
  const isForm = (id: string) => forms.has(id);

  const resolve = (permissionId: string) => {
    if (!open.delete(permissionId)) return;
    resolved(permissionId);
  };

  const sync = () => {
    const held = views.list({ sessionId })[0]?.views ?? [];
    forms.clear();
    for (const view of held) if (view.kind === "form") forms.add(view.id);
    const current = nativeQuestionnaires(held);
    for (const permissionId of open.keys()) if (!current.has(permissionId)) resolve(permissionId);
    for (const permissionId of settled)
      if (!current.has(permissionId)) settled.delete(permissionId);
    for (const [permissionId, native] of current) {
      if (open.has(permissionId) || settled.has(permissionId)) continue;
      open.set(permissionId, native);
      raised(native.request);
    }
  };

  const send = (native: NativeQuestionnaire, answer: QuestionnaireAnswer | null) => {
    const permissionId = native.request.id;
    void actions
      .answer({ sessionId }, native.questionnaireId, answer as unknown as JsonValue)
      .then((outcome) => {
        if (stopped || !open.has(permissionId)) return;
        if (outcome.ok) {
          settled.add(permissionId);
          resolve(permissionId);
          return;
        }
        logger.warn(
          {
            sessionId,
            questionnaireId: native.questionnaireId,
            code: outcome.code,
            error: outcome.error,
          },
          "Personal Pi could not answer a question",
        );
        // Still open in Pi: show the card again, so the question is not left unseen.
        raised(native.request);
      });
  };

  const stopWatching = views.watch({ sessionId }, (event) => {
    if (event.type === "closed") return;
    // Only form views hold questionnaires; a view that is not one changes nothing here.
    if (event.type === "views" || event.view?.kind === "form" || isForm(event.id)) sync();
  });

  // Paseo keeps the card until a client answers it, so none has to be open when Pi asks.
  const stopAnswering = actions.answerForms({ sessionId });

  return {
    respond(permissionId, response) {
      if (!permissionId.startsWith(QUESTIONNAIRE_PERMISSION_PREFIX)) return false;
      const native = open.get(permissionId);
      // Already settled elsewhere: nothing to send, and nothing for Pi's dialogs either.
      if (!native) return true;
      if (response.behavior === "deny") {
        send(native, null);
        return true;
      }
      const answer = native.read(record(response.updatedInput?.answers as JsonValue));
      if (!answer) {
        logger.warn(
          { sessionId, questionnaireId: native.questionnaireId },
          "Personal Pi heard an answer that leaves a question unanswered",
        );
        raised(native.request);
        return true;
      }
      send(native, answer);
      return true;
    },
    async declineAll() {
      await Promise.all(
        [...open.values()].map(async (native) => {
          const outcome = await actions.answer({ sessionId }, native.questionnaireId, null);
          if (outcome.ok && open.has(native.request.id)) {
            settled.add(native.request.id);
            resolve(native.request.id);
          } else if (!outcome.ok) {
            logger.warn(
              { sessionId, questionnaireId: native.questionnaireId, code: outcome.code },
              "Personal Pi could not decline a question for a message",
            );
          }
        }),
      );
    },
    stop() {
      stopped = true;
      stopWatching();
      stopAnswering();
    },
  };
}
