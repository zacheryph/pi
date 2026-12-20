/**
 * What the user has answered but not sent, and what goes to the agent when they do: each request
 * the agent stopped for is answered as Paseo's own card answers it, and everything else is one
 * chat message. Plain functions; `desk.ts` keeps the drafts and does the sending.
 */
import type { Ask, Owed, Question, Request, Session } from "./model.ts";

/** An answer being made: chosen options by index, the user's own words, or both. */
export interface Draft {
  picked: readonly number[];
  text: string;
}

/** A session's unsent answers. */
export interface Drafts {
  /** By question key. */
  answers: ReadonlyMap<string, Draft>;
  /** Keys of the `owed` items the message is about. */
  ticked: ReadonlySet<string>;
  /** What the user wants to say besides. */
  note: string;
}

const NO_DRAFT: Draft = { picked: [], text: "" };
export const draftOf = (drafts: Drafts, question: Question): Draft =>
  drafts.answers.get(question.key) ?? NO_DRAFT;

/** Pick or unpick an option. One answer only: it replaces another option, and typed words. */
export function pick(question: Question, draft: Draft, index: number): Draft {
  const picked = draft.picked.includes(index);
  if (question.multiSelect)
    return {
      ...draft,
      picked: picked
        ? draft.picked.filter((each) => each !== index)
        : [...draft.picked, index].sort((a, b) => a - b),
    };
  return { picked: picked ? [] : [index], text: "" };
}

/** Type an answer. One answer only: words replace the chosen option. */
export const type = (question: Question, draft: Draft, text: string): Draft => ({
  picked: question.multiSelect || !text.trim() ? draft.picked : [],
  text,
});

/** The answer as text: the chosen labels, then typed words; empty while there is none. */
export function answerText(question: Question, draft: Draft): string {
  const labels = draft.picked.flatMap((index) => question.options[index]?.label ?? []);
  const own = question.ownWords ? draft.text.trim() : "";
  return [...labels, ...(own ? [own] : [])].join(", ");
}

/** How a request is answered, as Paseo's clients send it. */
export type Response =
  | { behavior: "allow"; updatedInput: Record<string, unknown> }
  | { behavior: "deny"; message: string };

export const DECLINED: Response = {
  behavior: "deny",
  message: "The user declined to answer.",
};

/** The response to a request, or undefined while one of its questions has no answer. */
export function responseTo(request: Request, drafts: Drafts): Response | undefined {
  if (!request.questions.length) return undefined;
  const answers: Record<string, string> = {};
  for (const question of request.questions) {
    const answer = answerText(question, draftOf(drafts, question));
    if (!answer) return undefined;
    // Providers look an answer up by its question's header or its text; Paseo's card sends both.
    answers[question.header] = answer;
    answers[question.text] = answer;
  }
  return { behavior: "allow", updatedInput: { ...request.input, answers } };
}

/** On one line, without the brackets that mark a ref. */
const title = (text: string) => text.replace(/[[\]]/g, "").replace(/\s+/g, " ").trim();

/** `- Pick the limit [todo:limit@12]: 8`, the answer's further lines indented by two spaces. */
export const answerLine = (ask: Pick<Ask, "title" | "ref">, answer: string): string =>
  `- ${title(ask.title)} [${ask.ref}]: ${answer.split(/\r?\n/).join("\n  ")}`;

const mention = ({ title: name, link }: Owed) =>
  link ? `${title(name)} (${link.url})` : title(name);

/** The chat message: answers to waiting questions, then the note and what it is about. */
export function messageOf(session: Session, drafts: Drafts): string {
  const lines = session.asks.flatMap((ask) => {
    const answer = answerText(ask.question, draftOf(drafts, ask.question));
    return answer ? [answerLine(ask, answer)] : [];
  });
  const note = drafts.note.trim();
  const about = note ? session.owed.filter(({ key }) => drafts.ticked.has(key)) : [];
  return [
    ...(lines.length ? [lines.join("\n")] : []),
    ...(about.length ? [`About ${about.map(mention).join(", ")}:`] : []),
    ...(note ? [note] : []),
  ].join("\n\n");
}

/** What pressing Send would do now. */
export interface Outgoing {
  responses: { request: Request; response: Response }[];
  message: string;
  /** Questions answered, however they go out. */
  answers: number;
  /** Keys of what this deals with: questions answered, and items the note is about. */
  keys: string[];
  /** Why nothing can be sent yet, though something may be written. */
  locked?: string;
}

/**
 * A message makes Paseo decline whatever the agent still waits on, so nothing goes out until
 * every request has its answer.
 */
export function outgoing(session: Session, drafts: Drafts): Outgoing {
  const responses = session.requests.flatMap((request) => {
    const response = responseTo(request, drafts);
    return response ? [{ request, response }] : [];
  });
  const answered = [
    ...responses.flatMap(({ request }) => request.questions),
    ...session.asks.map(({ question }) => question),
  ].filter((question) => answerText(question, draftOf(drafts, question)));
  const inAgent = session.requests.some(({ questions }) => !questions.length);
  const locked = inAgent
    ? "Answer in the agent first"
    : responses.length < session.requests.length
      ? "Answer what the agent stopped for first"
      : undefined;
  return {
    responses,
    message: messageOf(session, drafts),
    answers: answered.length,
    keys: [
      ...answered.map(({ key }) => key),
      ...(drafts.note.trim()
        ? session.owed.flatMap(({ key }) => (drafts.ticked.has(key) ? [key] : []))
        : []),
    ],
    ...(locked === undefined ? {} : { locked }),
  };
}

/** `Send 2 answers`, `Send 1 answer + message`, `Send`. */
export function sendLabel({ answers }: Outgoing, note: string): string {
  if (!answers) return "Send";
  return `Send ${answers} answer${answers === 1 ? "" : "s"}${note.trim() ? " + message" : ""}`;
}
