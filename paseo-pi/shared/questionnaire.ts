/**
 * How a pi-ask questionnaire travels from the internal extension (`pi/questions.ts`) to the
 * provider (`server/questionnaire.ts`), in band on Pi's RPC, so it becomes one Paseo question
 * request:
 *
 * - The extension opens one Pi `input` dialog whose title is `QUESTIONNAIRE_MARKER`, a space and
 *   a `QuestionnaireRequest` as JSON. The provider raises it as a `question` permission request
 *   rather than as a text prompt.
 * - The provider answers the dialog with a pi-surface `FormAnswer` as JSON (`value`), or
 *   cancels it (`cancelled: true`) when the request is denied or dismissed.
 * - When the questionnaire closes without that dialog (answered elsewhere, aborted, the
 *   session ended), the extension sends a Pi `notify` whose message is
 *   `QUESTIONNAIRE_CLOSED_MARKER`, a space and `{ questionnaireId }` as JSON, and the provider
 *   withdraws the request.
 */

/** The prefix of the `input` dialog title that carries a questionnaire. */
export const QUESTIONNAIRE_MARKER = "PASEO_PI_QUESTIONNAIRE";
/** The prefix of the `notify` message that says a questionnaire closed. */
export const QUESTIONNAIRE_CLOSED_MARKER = "PASEO_PI_QUESTIONNAIRE_CLOSED";

/** One question as pi-surface's form describes it. */
export interface QuestionnaireQuestion {
  question: string;
  header?: string;
  options: Array<{ label: string; description?: string }>;
  multiSelect?: boolean;
}

/** What the marked `input` dialog carries: one open questionnaire. */
export interface QuestionnaireRequest {
  questionnaireId: string;
  title?: string;
  questions: QuestionnaireQuestion[];
}

/** The `input` dialog title that carries `request`. */
export function questionnaireDialogTitle(request: QuestionnaireRequest): string {
  return `${QUESTIONNAIRE_MARKER} ${JSON.stringify(request)}`;
}

/** The `notify` message that says the questionnaire `questionnaireId` closed. */
export function questionnaireClosedMessage(questionnaireId: string): string {
  return `${QUESTIONNAIRE_CLOSED_MARKER} ${JSON.stringify({ questionnaireId })}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function readMarked(text: string, marker: string): Record<string, unknown> | undefined {
  const prefix = `${marker} `;
  if (!text.startsWith(prefix)) return undefined;
  try {
    const parsed: unknown = JSON.parse(text.slice(prefix.length));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function readQuestion(value: unknown): QuestionnaireQuestion | undefined {
  if (!isRecord(value) || typeof value.question !== "string") return undefined;
  if (!Array.isArray(value.options)) return undefined;
  const options: QuestionnaireQuestion["options"] = [];
  for (const option of value.options) {
    if (!isRecord(option) || typeof option.label !== "string") return undefined;
    options.push({
      label: option.label,
      ...(typeof option.description === "string" && option.description
        ? { description: option.description }
        : {}),
    });
  }
  return {
    question: value.question,
    ...(typeof value.header === "string" ? { header: value.header } : {}),
    options,
    ...(value.multiSelect === true ? { multiSelect: true } : {}),
  };
}

/** The questionnaire a marked `input` dialog title carries, or undefined for any other title. */
export function readQuestionnaireDialog(title: string): QuestionnaireRequest | undefined {
  const payload = readMarked(title, QUESTIONNAIRE_MARKER);
  if (!payload || typeof payload.questionnaireId !== "string" || !payload.questionnaireId)
    return undefined;
  if (!Array.isArray(payload.questions) || payload.questions.length === 0) return undefined;
  const questions: QuestionnaireQuestion[] = [];
  for (const raw of payload.questions) {
    const question = readQuestion(raw);
    if (!question) return undefined;
    questions.push(question);
  }
  return {
    questionnaireId: payload.questionnaireId,
    ...(typeof payload.title === "string" && payload.title ? { title: payload.title } : {}),
    questions,
  };
}

/** The questionnaire id a marked `notify` message names, or undefined for any other message. */
export function readQuestionnaireClosed(message: string): string | undefined {
  const payload = readMarked(message, QUESTIONNAIRE_CLOSED_MARKER);
  return typeof payload?.questionnaireId === "string" ? payload.questionnaireId : undefined;
}
