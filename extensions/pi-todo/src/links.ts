import { readLink, type TaskLink } from "#foundations/task-links";
import type { TodoHolders } from "#src/claims";
import type { TodoState } from "#src/state";

/**
 * Task links (`#foundations/task-links`): worktrees, pull requests and other
 * things another extension says are part of an agent's work. pi-todo journals
 * each announcement under its agent, beside the claims, and joins them to tasks
 * through the task's holders only when it shows them, so a link announced
 * before the claim that makes its agent a holder shows up all the same.
 */
export const TODO_LINK_TYPE = "todo:link";
/** Links kept per agent; the one observed longest ago goes first. */
export const MAX_AGENT_LINKS = 20;
/** Links kept across every agent; the one observed longest ago goes first. */
export const MAX_STORED_LINKS = 500;
/** Links one task shows, the most recently observed; the rest are counted. */
export const MAX_TASK_LINKS = 5;

/** Every link by agent, in the order they were first kept. */
export type TodoLinks = ReadonlyMap<string, readonly TaskLink[]>;

const sameItem = (a: TaskLink, b: TaskLink) => a.kind === b.kind && a.id === b.id;
const sameShown = (a: TaskLink, b: TaskLink) =>
  a.label === b.label && a.url === b.url && a.state === b.state;

/** The oldest link in `list` by `at`, the first kept on a tie. */
const oldest = (list: readonly TaskLink[]) =>
  list.reduce((found, link) => (link.at < found.at ? link : found));

/**
 * Apply one announcement or journal entry. A link replaces the agent's earlier
 * one for the same `kind` and `id` unless it was observed earlier than that one;
 * `changed` is false when nothing a task would show is different, so a repeated
 * announcement writes no entry.
 */
export function applyTodoLink(
  links: TodoLinks,
  raw: unknown,
): { links: Map<string, readonly TaskLink[]>; changed: boolean } {
  const next = new Map(links);
  const link = readLink(raw);
  if (!link) return { links: next, changed: false };
  const own = next.get(link.agent) ?? [];
  const earlier = own.find((candidate) => sameItem(candidate, link));
  if (earlier && (sameShown(earlier, link) || link.at < earlier.at))
    return { links: next, changed: false };
  let list = [...own.filter((candidate) => candidate !== earlier), link];
  if (list.length > MAX_AGENT_LINKS) {
    const drop = oldest(list);
    list = list.filter((candidate) => candidate !== drop);
  }
  next.set(link.agent, list);
  let total = [...next.values()].reduce((sum, items) => sum + items.length, 0);
  while (total-- > MAX_STORED_LINKS) {
    const drop = oldest([...next.values()].flat());
    const items = next.get(drop.agent)!.filter((candidate) => candidate !== drop);
    if (items.length) next.set(drop.agent, items);
    else next.delete(drop.agent);
  }
  // A link the bounds dropped at once leaves everything as it was.
  return { links: next, changed: !!next.get(link.agent)?.includes(link) };
}

/** One holder of a task and what it is doing. */
export interface TodoLinkAgent {
  id: string;
  /** `running` while it holds a claim, else how its run ended. */
  state: string;
}

/** What a task shows of its links. */
export interface TodoTaskLinks {
  /** The newest holder, whose work a row names. */
  agent: TodoLinkAgent;
  /** Every holder, oldest first. */
  agents: readonly TodoLinkAgent[];
  /** One link per `kind` and `id`, the newest state of any holder: worktrees, then pull requests, then other kinds; newest first within a kind. */
  links: readonly TaskLink[];
  /** Links left out beyond {@link MAX_TASK_LINKS}. */
  more: number;
}

const KIND_ORDER = ["worktree", "pr"];
const kindRank = (kind: string) => {
  const rank = KIND_ORDER.indexOf(kind);
  return rank < 0 ? KIND_ORDER.length : rank;
};

/** A task's links: those of every agent that held it, or undefined when there are none. */
export function taskLinks(
  key: string,
  holders: TodoHolders,
  links: TodoLinks,
  agentState: (agent: string) => string,
): TodoTaskLinks | undefined {
  const agents = holders.get(key) ?? [];
  const byItem = new Map<string, TaskLink>();
  for (const agent of agents) {
    for (const link of links.get(agent) ?? []) {
      const item = `${link.kind}\n${link.id}`;
      const kept = byItem.get(item);
      if (!kept || link.at > kept.at) byItem.set(item, link);
    }
  }
  if (!byItem.size) return undefined;
  const newest = [...byItem.values()].sort((a, b) => b.at - a.at);
  const shown = newest
    .slice(0, MAX_TASK_LINKS)
    .sort(
      (a, b) => kindRank(a.kind) - kindRank(b.kind) || a.kind.localeCompare(b.kind) || b.at - a.at,
    );
  const described = agents.map((id) => ({ id, state: agentState(id) }));
  return {
    agent: described.at(-1)!,
    agents: described,
    links: shown,
    more: newest.length - shown.length,
  };
}

/** The links of every task in `state` that has any, by task key. */
export function todoTaskLinks(
  state: TodoState,
  holders: TodoHolders,
  links: TodoLinks,
  agentState: (agent: string) => string,
): Map<string, TodoTaskLinks> {
  const found = new Map<string, TodoTaskLinks>();
  if (!links.size) return found;
  for (const task of state.tasks) {
    const joined = taskLinks(task.key, holders, links, agentState);
    if (joined) found.set(task.key, joined);
  }
  return found;
}
