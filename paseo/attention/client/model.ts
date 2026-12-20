/**
 * What the Attention screen shows, worked out from Paseo's agents: each one's waiting requests
 * (a question, a plan or a permission: `pendingPermissions`) and the lists plugins keep in its
 * metadata (`items.ts`), as one session each. Plain functions with no React, so tests run them
 * directly; `screen.tsx` draws the result.
 */
import {
  isRecord,
  readAttention,
  type AttentionItem,
  type Choice,
  type NamedItems,
} from "./items.ts";

/** The parts of a request an agent waits on that the screen reads. */
export interface RequestFacts {
  id: string;
  kind: string;
  name: string;
  title?: string | undefined;
  description?: string | undefined;
  input?: unknown;
}

/** The parts of an agent's snapshot the screen reads. */
export interface AgentFacts {
  id: string;
  title: string | null;
  status: string;
  archivedAt?: string | null | undefined;
  metadata?: unknown;
  pendingPermissions?: readonly RequestFacts[] | undefined;
}

/** One agent that needs something. */
export interface AgentEntry {
  agentId: string;
  /** Its title, or a short id while it has none. */
  agent: string;
  /** Its runtime is stopped; what it owes still stands. */
  stopped: boolean;
  requests: readonly RequestFacts[];
  lists: readonly NamedItems[];
}

/** Every agent that needs something, by id. */
export type Entries = ReadonlyMap<string, AgentEntry>;
export const NO_ENTRIES: Entries = new Map();

/** What the agent needs, or undefined when it needs nothing or is archived. */
export function entryOf(agent: AgentFacts): AgentEntry | undefined {
  if (agent.archivedAt) return undefined;
  const requests = agent.pendingPermissions ?? [];
  const lists = readAttention(agent.metadata);
  if (!requests.length && !lists.length) return undefined;
  return {
    agentId: agent.id,
    agent: agent.title || `Agent ${agent.id.slice(0, 8)}`,
    stopped: agent.status === "closed",
    requests,
    lists,
  };
}

// ---------------------------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------------------------

/** One question, however it was asked. */
export interface Question {
  /** Unique across agents; the draft of its answer is kept under it. */
  key: string;
  /** A short name for it. */
  header: string;
  text: string;
  options: readonly Choice[];
  multiSelect: boolean;
  /** Takes an answer in the user's own words. */
  ownWords: boolean;
  placeholder?: string;
}

/** Something the agent has stopped for. */
export interface Request {
  key: string;
  id: string;
  kind: "question" | "plan" | "permission";
  title: string;
  detail?: string;
  /** What to answer here. Empty when it has to be answered in the agent. */
  questions: readonly Question[];
  /** The request's input: an answer goes back with it. */
  input: Readonly<Record<string, unknown>>;
}

/** A question the agent goes on without, until it is answered. */
export interface Ask {
  key: string;
  ref: string;
  title: string;
  question: Question;
  since?: number;
  stale: boolean;
  shortened: boolean;
  link?: { url: string; label: string };
}

/** Anything else that is owed, such as a review: something to tell the agent about. */
export interface Owed {
  key: string;
  category: string;
  title: string;
  reason?: string;
  detail?: string;
  since?: number;
  stale: boolean;
  shortened: boolean;
  link?: { url: string; label: string };
}

/** One agent and everything it needs. */
export interface Session {
  /** The agent's id, and the key `openScreen`'s `agent` names. */
  key: string;
  agent: string;
  stopped: boolean;
  requests: readonly Request[];
  asks: readonly Ask[];
  owed: readonly Owed[];
  /** Items counted beyond the ones listed. */
  more: number;
  /** Everything it needs, `more` included. */
  count: number;
}

export interface AttentionList {
  /** Stopped-for-an-answer sessions first, then the one that has waited longest. */
  sessions: Session[];
  /** Requests agents have stopped for. */
  blocking: number;
  /** Everything else, listed or not. */
  owed: number;
}

/** The answer offered when a task asks for something to be done and lists no choices. */
export const DONE = "Done";

const string = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

const choices = (value: unknown): Choice[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const read = value.map((option): Choice | undefined => {
    const label = isRecord(option) ? string(option.label) : undefined;
    if (label === undefined) return undefined;
    const description = string((option as Record<string, unknown>).description);
    return { label, ...(description === undefined ? {} : { description }) };
  });
  return read.every((option) => option !== undefined) ? read : undefined;
};

/**
 * A question request's questions, by the rules of Paseo's own question card. Empty when one of
 * them cannot be read: the whole request is then answered in the agent.
 */
function questionsOf(key: string, input: Readonly<Record<string, unknown>>): Question[] {
  const raw = Array.isArray(input.questions) ? input.questions : [];
  const questions = raw.map((each, index): Question | undefined => {
    if (!isRecord(each)) return undefined;
    const text = string(each.question);
    const options = choices(each.options);
    if (text === undefined || typeof each.header !== "string" || !options) return undefined;
    const placeholder = string(each.placeholder);
    return {
      key: `${key}/${index}`,
      header: each.header,
      text,
      options,
      multiSelect: each.multiSelect === true,
      ownWords: !options.length || each.allowOther === true || each.isOther === true,
      ...(placeholder === undefined ? {} : { placeholder }),
    };
  });
  return questions.every((each) => each !== undefined) ? questions : [];
}

function requestOf(agentId: string, request: RequestFacts): Request {
  const key = `${agentId}/request/${request.id}`;
  const kind = request.kind === "question" || request.kind === "plan" ? request.kind : "permission";
  const input = isRecord(request.input) ? request.input : {};
  const questions = kind === "question" ? questionsOf(key, input) : [];
  const title = request.title || questions[0]?.text || request.description || request.name;
  const detail = request.description === title ? undefined : string(request.description);
  return {
    key,
    id: request.id,
    kind,
    title,
    questions,
    input,
    ...(detail === undefined ? {} : { detail }),
  };
}

const about = (item: AttentionItem) => ({
  title: item.title,
  stale: item.state === "stale",
  shortened: item.shortened === true,
  ...(item.since === undefined ? {} : { since: item.since }),
  ...(item.link === undefined ? {} : { link: item.link }),
});

function askOf(key: string, item: AttentionItem, ask: NonNullable<AttentionItem["ask"]>): Ask {
  // The ref is part of the key: a new question starts with no answer.
  const mine = `${key}@${ask.ref}`;
  return {
    key: mine,
    ref: ask.ref,
    ...about(item),
    question: {
      key: mine,
      header: item.title,
      text: item.detail ?? item.reason ?? item.title,
      options: ask.options ?? [{ label: DONE }],
      multiSelect: ask.multiSelect === true,
      ownWords: true,
    },
  };
}

const owedOf = (key: string, item: AttentionItem): Owed => ({
  key,
  category: item.category ?? "item",
  ...about(item),
  ...(item.reason === undefined ? {} : { reason: item.reason }),
  ...(item.detail === undefined ? {} : { detail: item.detail }),
});

const oldest = (a: { since?: number }, b: { since?: number }) =>
  (a.since ?? Infinity) - (b.since ?? Infinity) || 0;

export function sessionOf(entry: AgentEntry): Session {
  const asks: Ask[] = [];
  const owed: Owed[] = [];
  let more = 0;
  for (const { name, items, total } of entry.lists) {
    more += total - items.length;
    for (const item of items) {
      const key = `${entry.agentId}/${name}/${item.id}`;
      if (item.ask) asks.push(askOf(key, item, item.ask));
      else owed.push(owedOf(key, item));
    }
  }
  return {
    key: entry.agentId,
    agent: entry.agent,
    stopped: entry.stopped,
    requests: entry.requests.map((request) => requestOf(entry.agentId, request)),
    asks: asks.sort(oldest),
    owed: owed.sort((a, b) => Number(a.stale) - Number(b.stale) || oldest(a, b)),
    more,
    count: entry.requests.length + asks.length + owed.length + more,
  };
}

const waitingSince = ({ asks, owed }: Session) =>
  Math.min(...[...asks, ...owed].map(({ since }) => since ?? Infinity));

export function attentionList(entries: Iterable<AgentEntry>): AttentionList {
  const sessions = [...entries].map(sessionOf);
  const since = new Map(sessions.map((session) => [session, waitingSince(session)]));
  sessions.sort(
    (a, b) =>
      Number(b.requests.length > 0) - Number(a.requests.length > 0) ||
      since.get(a)! - since.get(b)! ||
      (a.key < b.key ? -1 : 1),
  );
  const blocking = sessions.reduce((sum, { requests }) => sum + requests.length, 0);
  const all = sessions.reduce((sum, { count }) => sum + count, 0);
  return { sessions, blocking, owed: all - blocking };
}

/** The sidebar's count: everything that needs the user; null when nothing does. */
export function countText(list: Pick<AttentionList, "blocking" | "owed">): string | null {
  const count = list.blocking + list.owed;
  return count ? (count > 99 ? "99+" : String(count)) : null;
}

const counted = (count: number, one: string, many = `${one}s`) =>
  count ? [`${count} ${count === 1 ? one : many}`] : [];

/** What a session needs, in a line: `1 question · 2 tasks · 2 reviews`. */
export function summaryOf({ requests, asks, owed, more }: Session): string {
  const questions = requests.filter(({ kind }) => kind === "question").length;
  const reviews = owed.filter(({ category }) => category === "review").length;
  const tasks = asks.length + owed.filter(({ category }) => category === "task").length;
  return [
    ...counted(questions, "question"),
    ...counted(requests.length - questions, "approval"),
    ...counted(tasks, "task"),
    ...counted(reviews, "review"),
    ...counted(asks.length + owed.length - tasks - reviews, "other"),
    ...(more ? [`${more} not listed`] : []),
  ].join(" · ");
}

/** One agent's composer pill: `1 question`, `2 need you`; null when it needs nothing. */
export function pillText(session: Session | undefined): string | null {
  if (!session?.count) return null;
  const { count, requests } = session;
  if (requests.length === count && requests.every(({ kind }) => kind === "question"))
    return count === 1 ? "1 question" : `${count} questions`;
  return `${count} need${count === 1 ? "s" : ""} you`;
}

// ---------------------------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------------------------

/**
 * The session selected after the list changed: the same one while it is there; when it went, the
 * one that took its place (the next, or the last); with none selected, the first when `auto` (a
 * wide screen shows the pane beside the list), else none. A `requested` one stays selected while
 * the agents that may hold it are still loading.
 */
export function nextSelection(
  before: readonly { key: string }[],
  rows: readonly { key: string }[],
  selected: string | null,
  auto: boolean,
  requested: string | null = null,
): string | null {
  if (requested !== null) return requested;
  if (selected !== null) {
    if (rows.some((row) => row.key === selected)) return selected;
    const index = before.findIndex((row) => row.key === selected);
    if (index >= 0) {
      const kept = new Set(rows.map((row) => row.key));
      const after = before.slice(index + 1).find((row) => kept.has(row.key));
      if (after) return after.key;
      return rows.at(-1)?.key ?? null;
    }
  }
  return auto ? (rows[0]?.key ?? null) : null;
}

/** `Review`; any other category names itself. */
export const categoryLabel = (category: string): string =>
  category.charAt(0).toUpperCase() + category.slice(1);

/** `just now`, `5m ago`, `3h ago`, `2d ago`. */
export function ago(since: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - since) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
