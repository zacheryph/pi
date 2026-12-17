/**
 * What the Attention screen shows, worked out from Paseo's agents: each one's waiting requests
 * (a question, a plan or a permission: `pendingPermissions`) and the lists plugins keep in its
 * metadata (`items.ts`), as rows merged across agents. Plain functions with no React, so tests
 * run them directly; `screen.tsx` draws the result.
 */
import { isRecord, readAttention, type AttentionItem, type NamedItems } from "./items.ts";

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
// Rows
// ---------------------------------------------------------------------------------------------

/** One thing that needs the user, in one agent. */
export interface AttentionRow {
  /** Unique across agents, and the key `openScreen`'s `item` names. */
  key: string;
  agentId: string;
  agent: string;
  stopped: boolean;
  /** `blocking`: the agent is stuck until it is answered. `owed`: it goes on without it. */
  kind: "blocking" | "owed";
  /** `question`, `plan`, `permission`, or the item's category. */
  category: string;
  title: string;
  reason?: string;
  detail?: string;
  state: "ready" | "stale";
  since?: number;
  link?: { url: string; label: string };
}

export interface AttentionList {
  /** Blocking rows, then ready owed rows, then stale ones; oldest first within each. */
  rows: AttentionRow[];
  blocking: number;
  /** Owed items, listed and `more` together. */
  owed: number;
  /** Owed items counted beyond the ones listed. */
  more: number;
}

const ordered = (a: AttentionRow, b: AttentionRow) => {
  const rank = (row: AttentionRow) => (row.kind === "blocking" ? 0 : row.state === "ready" ? 1 : 2);
  return (
    rank(a) - rank(b) ||
    (a.since ?? Infinity) - (b.since ?? Infinity) ||
    (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  );
};

/** The questions a question card asks, one per line. */
function questionsOf(request: RequestFacts): string[] {
  const questions = isRecord(request.input) ? request.input.questions : undefined;
  if (!Array.isArray(questions)) return [];
  return questions.flatMap((each): string[] =>
    isRecord(each) && typeof each.question === "string" && each.question ? [each.question] : [],
  );
}

function requestRow(entry: AgentEntry, request: RequestFacts): AttentionRow {
  const questions = request.kind === "question" ? questionsOf(request) : [];
  const category =
    request.kind === "question" ? "question" : request.kind === "plan" ? "plan" : "permission";
  const title = request.title || questions[0] || request.description || request.name;
  const reason =
    questions.length > 1
      ? `${questions.length} questions`
      : [questions[0], request.description].find((each) => each && each !== title);
  const detail = questions.length > 1 ? questions.map((each) => `• ${each}`).join("\n") : undefined;
  return {
    key: `${entry.agentId}/request/${request.id}`,
    agentId: entry.agentId,
    agent: entry.agent,
    stopped: entry.stopped,
    kind: "blocking",
    category,
    title,
    state: "ready",
    ...(reason ? { reason } : {}),
    ...(detail ? { detail } : {}),
  };
}

const itemRow = (entry: AgentEntry, name: string, item: AttentionItem): AttentionRow => ({
  key: `${entry.agentId}/${name}/${item.id}`,
  agentId: entry.agentId,
  agent: entry.agent,
  stopped: entry.stopped,
  kind: "owed",
  category: item.category ?? "item",
  title: item.title,
  state: item.state ?? "ready",
  ...(item.reason === undefined ? {} : { reason: item.reason }),
  ...(item.detail === undefined ? {} : { detail: item.detail }),
  ...(item.since === undefined ? {} : { since: item.since }),
  ...(item.link === undefined ? {} : { link: item.link }),
});

/** These agents' rows, merged in one order. */
export function attentionList(entries: Iterable<AgentEntry>): AttentionList {
  const list: AttentionList = { rows: [], blocking: 0, owed: 0, more: 0 };
  for (const entry of entries) {
    for (const request of entry.requests) list.rows.push(requestRow(entry, request));
    list.blocking += entry.requests.length;
    for (const { name, items, total } of entry.lists) {
      for (const item of items) list.rows.push(itemRow(entry, name, item));
      list.owed += total;
      list.more += total - items.length;
    }
  }
  list.rows.sort(ordered);
  return list;
}

/** The sidebar's count: everything that needs the user; null when nothing does. */
export function countText(list: Pick<AttentionList, "blocking" | "owed">): string | null {
  const count = list.blocking + list.owed;
  return count ? (count > 99 ? "99+" : String(count)) : null;
}

/** One agent's composer pill: `1 question`, `2 need you`; null when it needs nothing. */
export function pillText(list: AttentionList): string | null {
  const count = list.blocking + list.owed;
  if (!count) return null;
  if (list.blocking === count && list.rows.every((row) => row.category === "question"))
    return count === 1 ? "1 question" : `${count} questions`;
  return `${count} need${count === 1 ? "s" : ""} you`;
}

// ---------------------------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------------------------

/**
 * The row selected after the rows changed: the same one while it is there; when it went, the
 * one that took its place (the next, or the last); with none selected, the first when `auto`
 * (a wide screen shows the pane beside the list), else none. A `requested` row stays selected
 * while the agents that may hold it are still loading.
 */
export function nextSelection(
  before: readonly AttentionRow[],
  rows: readonly AttentionRow[],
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

// ---------------------------------------------------------------------------------------------
// How a row reads
// ---------------------------------------------------------------------------------------------

const CATEGORY_ICON: Record<string, string> = {
  question: "MessageCircleQuestion",
  plan: "ClipboardList",
  permission: "ShieldQuestion",
  review: "GitPullRequest",
  findings: "ListTodo",
  task: "Pause",
};
/** A category's Lucide icon; one the screen does not know gets a generic one. */
export const categoryIcon = (category: string): string => CATEGORY_ICON[category] ?? "CircleAlert";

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

/** The row's state as a pill's text. */
export function stateText(row: AttentionRow): "Blocking" | "Ready" | "Stale" {
  return row.kind === "blocking" ? "Blocking" : row.state === "stale" ? "Stale" : "Ready";
}
