/**
 * The user's unsent answers, by session, and sending them. Drafts live here rather than in the
 * screen, so they survive moving between sessions, closing the screen and a phone's rotation.
 * Plain code with no React; components read it through `useSyncExternalStore`.
 */
import {
  DECLINED,
  draftOf,
  outgoing,
  pick,
  type,
  type Draft,
  type Drafts,
  type Response,
} from "./compose.ts";
import type { AttentionList, Question, Request, Session } from "./model.ts";

export interface Work extends Drafts {
  /** The question last touched: it stays open once answered, until another one is. */
  active: string | null;
  /** What has gone out and still shows until the agent deals with it, by key. */
  sent: ReadonlySet<string>;
  sending: boolean;
  error: string | null;
}

export const NO_WORK: Work = {
  answers: new Map(),
  ticked: new Set(),
  note: "",
  active: null,
  sent: new Set(),
  sending: false,
  error: null,
};

/** What the desk does to agents; `index.client.tsx` gives it Paseo's. */
export interface AgentActions {
  respond(agentId: string, requestId: string, response: Response): Promise<void>;
  /** Into the running turn when there is one, never in its place. */
  send(agentId: string, text: string): Promise<void>;
}

export interface Desk {
  /** A session's work; the same object until it changes. */
  get: (agentId: string) => Work;
  listen: (listener: () => void) => () => void;
  pick: (session: Session, question: Question, index: number) => void;
  type: (session: Session, question: Question, text: string) => void;
  /** Open an answered question again. */
  change: (session: Session, question: Question) => void;
  tick: (session: Session, key: string) => void;
  note: (session: Session, text: string) => void;
  send: (session: Session) => Promise<void>;
  decline: (session: Session, request: Request) => Promise<void>;
  /** Forget work on what is no longer asked. */
  keep: (list: AttentionList) => void;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const without = <T>(set: ReadonlySet<T>, gone: T) =>
  new Set([...set].filter((each) => each !== gone));

/**
 * Paseo's refusal when the turn a message was to join ended first; nothing was delivered. Likely
 * right here: an answer can be all an agent needed to finish.
 */
const TURN_ENDED = /turn changed before steering/i;

export function createDesk(actions: AgentActions): Desk {
  const work = new Map<string, Work>();
  const listeners = new Set<() => void>();
  const get = (agentId: string) => work.get(agentId) ?? NO_WORK;
  const set = (agentId: string, change: Partial<Work>) => {
    work.set(agentId, { ...get(agentId), ...change });
    for (const listener of listeners) listener();
  };
  const answer = (session: Session, question: Question, draft: Draft) => {
    const was = get(session.key);
    set(session.key, {
      answers: new Map(was.answers).set(question.key, draft),
      active: question.key,
      // Answered again: it goes out again.
      sent: without(was.sent, question.key),
    });
  };
  /** Run one sending step at a time, and keep what is unsent when it fails. */
  const sending = async (session: Session, run: () => Promise<void>) => {
    if (get(session.key).sending) return;
    set(session.key, { sending: true, error: null });
    try {
      await run();
      set(session.key, { sending: false });
    } catch (error) {
      set(session.key, { sending: false, error: errorText(error) });
    }
  };
  /** These are with the agent now: their drafts are done with. */
  const sent = (session: Session, keys: readonly string[], change: Partial<Work> = {}) => {
    const was = get(session.key);
    const gone = new Set(keys);
    set(session.key, {
      answers: new Map([...was.answers].filter(([key]) => !gone.has(key))),
      ticked: new Set([...was.ticked].filter((key) => !gone.has(key))),
      sent: new Set([...was.sent, ...keys]),
      active: null,
      ...change,
    });
  };

  const sendMessage = async (agentId: string, message: string) => {
    try {
      await actions.send(agentId, message);
    } catch (error) {
      if (!TURN_ENDED.test(errorText(error))) throw error;
      await actions.send(agentId, message);
    }
  };

  return {
    get,
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    pick: (session, question, index) =>
      answer(session, question, pick(question, draftOf(get(session.key), question), index)),
    type: (session, question, text) =>
      answer(session, question, type(question, draftOf(get(session.key), question), text)),
    change: (session, question) =>
      set(session.key, {
        active: question.key,
        sent: without(get(session.key).sent, question.key),
      }),
    tick(session, key) {
      const { ticked } = get(session.key);
      set(session.key, {
        ticked: ticked.has(key) ? without(ticked, key) : new Set([...ticked, key]),
      });
    },
    note: (session, note) => set(session.key, { note }),
    send: (session) =>
      sending(session, async () => {
        const { responses, message, keys, locked } = outgoing(session, get(session.key));
        if (locked !== undefined || (!responses.length && !message)) return;
        // The agent's own questions first: they are what it is stopped for.
        for (const { request, response } of responses) {
          await actions.respond(session.key, request.id, response);
          sent(
            session,
            request.questions.map(({ key }) => key),
          );
        }
        if (!message) return;
        const note = get(session.key).note;
        await sendMessage(session.key, message);
        // Anything typed since stays.
        sent(session, keys, get(session.key).note === note ? { note: "" } : {});
      }),
    decline: (session, request) =>
      sending(session, async () => {
        await actions.respond(session.key, request.id, DECLINED);
        sent(
          session,
          request.questions.map(({ key }) => key),
        );
      }),
    keep({ sessions }) {
      const listed = new Map(sessions.map((session) => [session.key, session]));
      for (const [agentId, was] of work) {
        const session = listed.get(agentId);
        if (!session) {
          // A send in flight still has something to report; what the user typed is theirs.
          if (!was.sending && !was.note.trim()) work.delete(agentId);
          else work.set(agentId, { ...NO_WORK, sending: was.sending, note: was.note });
          continue;
        }
        const asked = new Set([
          ...session.requests.flatMap(({ questions }) => questions.map(({ key }) => key)),
          ...session.asks.map(({ key }) => key),
          ...session.owed.map(({ key }) => key),
        ]);
        const gone = [...was.answers.keys(), ...was.ticked, ...was.sent].some((k) => !asked.has(k));
        if (!gone) continue;
        work.set(agentId, {
          ...was,
          answers: new Map([...was.answers].filter(([key]) => asked.has(key))),
          ticked: new Set([...was.ticked].filter((key) => asked.has(key))),
          sent: new Set([...was.sent].filter((key) => asked.has(key))),
        });
      }
    },
  };
}
