/**
 * A pi-ask questionnaire as one Paseo `question` permission request, and its answer back as
 * pi-surface's `FormAnswer` (`shared/questionnaire.ts` says how it travels).
 *
 * Paseo keys each answer by its question's `header` (`updatedInput.answers[header]`), so every
 * question gets a header of its own: its own when it is unique, `Q<n>` when it has none, and
 * `<header> (<n>)` when it repeats one already taken. A single-select answer is one option's
 * label or the user's own words; a multi-select answer is the chosen labels and then any words
 * of the user's own, joined with `", "`, so it is split by matching the known labels, which may
 * themselves hold `", "`. Notes come through only from clients that send them beside the
 * answers: `notes: { [header]: string }` per question and `note: string` for the whole.
 */
import type { AgentMetadata, AgentPermissionRequest, AgentProvider } from "./agent-types.js";
import type { QuestionnaireQuestion, QuestionnaireRequest } from "../shared/questionnaire.js";

/** The `extensionUiMethod` of a questionnaire's permission request. */
export const QUESTIONNAIRE_METHOD = "questionnaire";

/** pi-surface's `FormQuestionAnswer`. */
export interface QuestionnaireAnswer {
  questionIndex: number;
  optionIndexes?: number[];
  text?: string;
  notes?: string;
}

/** pi-surface's `FormAnswer`. */
export interface QuestionnaireFormAnswer {
  answers: QuestionnaireAnswer[];
  globalNote?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * One header per question, unique within the questionnaire, in question order. A question keeps
 * its own header unless an earlier question has it; the rest get `Q<n>` or `<header> (<n>)`,
 * numbered by question, and never a header another question keeps.
 */
export function uniqueHeaders(
  questions: readonly Pick<QuestionnaireQuestion, "header">[],
): string[] {
  const own = questions.map((question) => question.header?.trim() ?? "");
  const kept = own.map((header, index) => header !== "" && own.indexOf(header) === index);
  const taken = new Set(own.filter((_, index) => kept[index]));
  return own.map((header, index) => {
    if (kept[index]) return header;
    const base = header || `Q${index + 1}`;
    let chosen = header ? `${header} (${index + 1})` : base;
    for (let n = 2; taken.has(chosen); n++) chosen = `${base} (${n})`;
    taken.add(chosen);
    return chosen;
  });
}

/** The question request for a questionnaire raised through Pi's dialog `requestId`. */
export function questionnairePermission(
  requestId: string,
  questionnaire: QuestionnaireRequest,
  input: { provider: AgentProvider; label: string },
): AgentPermissionRequest {
  const headers = uniqueHeaders(questionnaire.questions);
  const count = questionnaire.questions.length;
  const title =
    questionnaire.title ??
    (count === 1 ? questionnaire.questions[0]!.question : `${count} questions`);
  return {
    id: requestId,
    provider: input.provider,
    name: `${input.label} ask`,
    kind: "question",
    title,
    input: {
      questions: questionnaire.questions.map((question, index) => ({
        question: question.question,
        header: headers[index]!,
        options: question.options.map((option) => ({
          label: option.label,
          ...(option.description ? { description: option.description } : {}),
        })),
        multiSelect: question.multiSelect === true,
      })),
    },
    metadata: {
      extensionUiMethod: QUESTIONNAIRE_METHOD,
      questionnaireId: questionnaire.questionnaireId,
      headers,
      questions: questionnaire.questions.map((question) => ({
        options: question.options.map((option) => option.label),
        multiSelect: question.multiSelect === true,
      })),
    },
  };
}

/**
 * A multi-select answer split into the options it names, by index, and the words of the user's
 * own that follow them. Labels are matched whole, each followed by `", "` or the end; of the
 * readings that fit, the one leaving the least unmatched text wins.
 */
export function splitMultiSelect(
  answer: string,
  labels: readonly string[],
): { optionIndexes: number[]; text?: string } {
  type Reading = { indexes: number[]; rest: number };
  const memo = new Map<number, Reading>();
  const read = (at: number): Reading => {
    const known = memo.get(at);
    if (known) return known;
    let best: Reading = { indexes: [], rest: answer.length - at };
    labels.forEach((label, index) => {
      if (!label || !answer.startsWith(label, at)) return;
      const end = at + label.length;
      let reading: Reading | undefined;
      if (end === answer.length) reading = { indexes: [index], rest: 0 };
      else if (answer.startsWith(", ", end)) {
        const next = read(end + 2);
        reading = { indexes: [index, ...next.indexes], rest: next.rest };
      }
      if (reading && reading.rest < best.rest) best = reading;
    });
    memo.set(at, best);
    return best;
  };
  const reading = read(0);
  const optionIndexes = [...new Set(reading.indexes)].sort((a, b) => a - b);
  const text = answer.slice(answer.length - reading.rest).trim();
  return { optionIndexes, ...(text ? { text } : {}) };
}

/**
 * The `FormAnswer` for a questionnaire request's `updatedInput`. A question with no answer is
 * left out, and pi-ask refuses the answer as incomplete.
 */
export function questionnaireAnswer(
  request: AgentPermissionRequest,
  updatedInput: AgentMetadata | undefined,
): QuestionnaireFormAnswer {
  const metadata = request.metadata ?? {};
  const headers = Array.isArray(metadata.headers) ? (metadata.headers as unknown[]) : [];
  const questions = Array.isArray(metadata.questions) ? (metadata.questions as unknown[]) : [];
  const answers = isRecord(updatedInput?.answers) ? updatedInput.answers : {};
  const notes = isRecord(updatedInput?.notes) ? updatedInput.notes : {};
  const result: QuestionnaireAnswer[] = [];
  headers.forEach((header, questionIndex) => {
    if (typeof header !== "string") return;
    const question = isRecord(questions[questionIndex]) ? questions[questionIndex] : {};
    const labels = Array.isArray(question.options)
      ? question.options.filter((label): label is string => typeof label === "string")
      : [];
    const raw = typeof answers[header] === "string" ? answers[header].trim() : "";
    const note = typeof notes[header] === "string" ? notes[header].trim() : "";
    const answer: QuestionnaireAnswer = { questionIndex };
    if (raw) {
      if (question.multiSelect === true) {
        const { optionIndexes, text } = splitMultiSelect(raw, labels);
        if (optionIndexes.length) answer.optionIndexes = optionIndexes;
        if (text) answer.text = text;
      } else {
        const chosen = labels.indexOf(raw);
        if (chosen >= 0) answer.optionIndexes = [chosen];
        else answer.text = raw;
      }
    }
    if (note) answer.notes = note;
    if (answer.optionIndexes || answer.text || answer.notes) result.push(answer);
  });
  const globalNote = typeof updatedInput?.note === "string" ? updatedInput.note.trim() : "";
  return { answers: result, ...(globalNote ? { globalNote } : {}) };
}
