/**
 * The question a waiting task puts to the user: its message, with choices to pick from when the
 * agent gave some. Answers come back inside an ordinary chat message, one list item each, so
 * several tasks can be answered at once, with anything else the user wants to say below them:
 *
 *     - Pick the attempt limit [todo:limit@12]: 8
 *     - Keep failed jobs [todo:retention@12]: 30 days
 *       but payments for good
 *
 *     Merge both once CI is green.
 *
 * The part in brackets is the question's `ref`: the task's key and the revision that asked, so
 * an answer to a question that has since changed is not taken for an answer to the new one.
 */
import { isRecord } from "#foundations/guards";
import { TodoValidationError } from "#src/state";

/** The most choices one question offers. */
export const MAX_TODO_OPTIONS = 4;
/** The longest label, in UTF-16 units. */
export const MAX_TODO_OPTION_LABEL = 60;

export interface TodoOption {
  label: string;
  /** What the choice means or costs. */
  description?: string;
}

/** The choices of a patch or a history update. */
export interface TodoChoices {
  options: TodoOption[];
  multiSelect?: true;
}

const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();

/** The choices of `tasks[index]` in a write, checked; undefined when it has none. */
export function patchChoices(
  patch: { options?: unknown; multiSelect?: unknown },
  index: number,
): TodoChoices | undefined {
  const { options, multiSelect } = patch;
  if (options === undefined || (Array.isArray(options) && !options.length)) return undefined;
  const at = `tasks[${index}].options`;
  if (!Array.isArray(options)) throw new TodoValidationError(`${at} must be an array`);
  if (options.length > MAX_TODO_OPTIONS)
    throw new TodoValidationError(`${at} supports at most ${MAX_TODO_OPTIONS} choices`);
  const read = options.map((option): TodoOption => {
    const label = isRecord(option) && typeof option.label === "string" ? oneLine(option.label) : "";
    if (!label || label.length > MAX_TODO_OPTION_LABEL)
      throw new TodoValidationError(
        `${at} need a label of 1 to ${MAX_TODO_OPTION_LABEL} characters each`,
      );
    const description =
      isRecord(option) && typeof option.description === "string" ? option.description.trim() : "";
    return { label, ...(description ? { description } : {}) };
  });
  if (new Set(read.map(({ label }) => label)).size !== read.length)
    throw new TodoValidationError(`${at} must have distinct labels`);
  return { options: read, ...(multiSelect === true ? { multiSelect } : {}) };
}

/** Choices as a journal holds them; undefined when they cannot be read. */
export function readChoices(value: Record<string, unknown>): TodoChoices | undefined {
  try {
    return patchChoices(value, 0);
  } catch {
    return undefined;
  }
}

/** The question's `ref`, as an answer names it. */
export const askRef = (key: string, rev: number) => `todo:${key}@${rev}`;

/** One answer found in a message. */
export interface TodoAnswer {
  key: string;
  /** The revision of the question it answers. */
  rev: number;
  text: string;
}

const ANSWER = /^- [^[\]]*\[todo:([a-z0-9][a-z0-9._-]{0,39})@(\d{1,15})\]: ?(.*)$/;

/** Every answer in a message, in order; the last one wins when a question is answered twice. */
export function readAnswers(message: string): TodoAnswer[] {
  const answers = new Map<string, TodoAnswer>();
  let current: TodoAnswer | undefined;
  for (const line of message.split(/\r?\n/)) {
    const [, key, rev, text] = ANSWER.exec(line) ?? [];
    if (key !== undefined) {
      current = { key, rev: Number(rev), text: text! };
      answers.set(key, current);
    } else if (current && line.startsWith("  ")) current.text += `\n${line.slice(2)}`;
    else current = undefined;
  }
  return [...answers.values()]
    .map((answer) => ({ ...answer, text: answer.text.trim() }))
    .filter((answer) => answer.text);
}
