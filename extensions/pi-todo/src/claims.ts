import { isRecord } from "#foundations/guards";
import type { TodoState } from "#src/state";

/**
 * Task delegation to subagents. A parent hands keys to a child through
 * pi-subagent's generic spawn `handoff` under the `todo` key; the claim is
 * journaled here, beside the plan state (like the archive), so upstream's
 * state engine stays untouched.
 */
export const TODO_CLAIMS_TYPE = "todo:claim";
/** The key pi-todo owns in pi-subagent's spawn `handoff`. */
export const HANDOFF_KEY = "todo";
export const MAX_HANDOFF_TASKS = 50;

export type TodoClaimScope = "assigned" | "ledger";

export type TodoClaimsEntry =
  | {
      op: "claim";
      agent: string;
      session: string;
      scope: TodoClaimScope;
      keys: string[];
      at: number;
    }
  | {
      op: "release";
      agent: string;
      at: number;
      /** How the agent's run ended (`completed`, `failed`, …), when pi-todo heard it. */
      outcome?: string;
    };

/** A live claim: the keys one subagent may update. */
export interface TodoClaim {
  agent: string;
  session: string;
  scope: TodoClaimScope;
  keys: string[];
  at: number;
}

/** Live claims by agent id; released claims are dropped. */
export type TodoClaims = ReadonlyMap<string, TodoClaim>;

const KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const text = (value: unknown, max = 128): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;

function readEntry(raw: unknown): TodoClaimsEntry | undefined {
  if (!isRecord(raw) || !text(raw.agent) || typeof raw.at !== "number" || !Number.isFinite(raw.at))
    return undefined;
  if (raw.op === "release")
    return {
      op: "release",
      agent: raw.agent,
      at: raw.at,
      ...(text(raw.outcome, MAX_OUTCOME) ? { outcome: raw.outcome } : {}),
    };
  if (
    raw.op !== "claim" ||
    !text(raw.session) ||
    (raw.scope !== "assigned" && raw.scope !== "ledger")
  )
    return undefined;
  if (
    !Array.isArray(raw.keys) ||
    !raw.keys.every((key) => typeof key === "string" && KEY_PATTERN.test(key))
  )
    return undefined;
  return {
    op: "claim",
    agent: raw.agent,
    session: raw.session,
    scope: raw.scope,
    keys: [...raw.keys] as string[],
    at: raw.at,
  };
}

/** Apply one journal entry. A repeated claim for an agent adds keys to its claim. */
export function applyTodoClaims(claims: TodoClaims, raw: unknown): Map<string, TodoClaim> {
  const next = new Map(claims);
  const entry = readEntry(raw);
  if (!entry) return next;
  if (entry.op === "release") {
    next.delete(entry.agent);
    return next;
  }
  const existing = next.get(entry.agent);
  next.set(entry.agent, {
    agent: entry.agent,
    session: entry.session,
    scope: entry.scope,
    at: existing?.at ?? entry.at,
    keys: [...new Set([...(existing?.keys ?? []), ...entry.keys])],
  });
  return next;
}

/**
 * Every agent that has held each task key, oldest first, released claims included:
 * links (worktrees, pull requests) announced for an agent stay on its tasks after it ends.
 * Keyed by task key; a key's list keeps its newest {@link MAX_TASK_HOLDERS} agents.
 */
export type TodoHolders = ReadonlyMap<string, readonly string[]>;

export const MAX_TASK_HOLDERS = 20;

/** Apply one claims journal entry: a claim adds its agent to each key; a release changes nothing. */
export function applyTodoHolders(
  holders: TodoHolders,
  raw: unknown,
): Map<string, readonly string[]> {
  const next = new Map(holders);
  const entry = readEntry(raw);
  if (entry?.op !== "claim") return next;
  for (const key of entry.keys) {
    const agents = next.get(key) ?? [];
    if (agents.includes(entry.agent)) continue;
    next.set(key, [...agents, entry.agent].slice(-MAX_TASK_HOLDERS));
  }
  return next;
}

/** Longest outcome a release keeps. */
export const MAX_OUTCOME = 40;
/** Ended agents whose outcome is kept; the one released longest ago is forgotten first. */
export const MAX_OUTCOMES = 200;

/**
 * How each released agent's run ended, from the claims journal: a release sets it
 * (`ended` when the entry names none, as an older pi-todo wrote), a new claim clears it.
 */
export type TodoOutcomes = ReadonlyMap<string, string>;

/** Apply one claims journal entry to the outcomes. */
export function applyTodoOutcomes(outcomes: TodoOutcomes, raw: unknown): Map<string, string> {
  const next = new Map(outcomes);
  const entry = readEntry(raw);
  if (!entry) return next;
  next.delete(entry.agent);
  if (entry.op === "release") next.set(entry.agent, entry.outcome ?? "ended");
  for (const agent of next.keys()) {
    if (next.size <= MAX_OUTCOMES) break;
    next.delete(agent);
  }
  return next;
}

/** What an agent is doing as far as pi-todo knows: `running` while it holds a claim, else how it ended. */
export function agentState(agent: string, claims: TodoClaims, outcomes: TodoOutcomes): string {
  return claims.has(agent) ? "running" : (outcomes.get(agent) ?? "ended");
}

export function cloneTodoClaims(claims: TodoClaims): Map<string, TodoClaim> {
  return new Map([...claims].map(([agent, claim]) => [agent, { ...claim, keys: [...claim.keys] }]));
}

/** Holder of each claimed key that is still in the plan. */
export function claimHolders(claims: TodoClaims, state?: TodoState): Map<string, string> {
  const present = state ? new Set(state.tasks.map((task) => task.key)) : undefined;
  const holders = new Map<string, string>();
  for (const claim of claims.values()) {
    for (const key of claim.keys) if (!present || present.has(key)) holders.set(key, claim.agent);
  }
  return holders;
}

/** Short display name for an agent id. */
export function agentLabel(agent: string): string {
  return `agent ${agent.replace(/[^\w.-]/g, "").slice(0, 8) || "?"}`;
}

export interface TodoHandoff {
  keys: string[];
  scope: TodoClaimScope;
}

/**
 * Read `handoff.todo`: `{ keys: string[], scope?: "assigned" | "ledger" }`.
 * Undefined when the handoff hands no tasks; an error string when it is malformed.
 */
export function readTodoHandoff(handoff: unknown): TodoHandoff | string | undefined {
  if (!isRecord(handoff) || handoff[HANDOFF_KEY] === undefined) return undefined;
  const raw = handoff[HANDOFF_KEY];
  if (!isRecord(raw) || !Array.isArray(raw.keys))
    return 'handoff.todo must be { keys: string[], scope?: "assigned" | "ledger" }';
  if (raw.scope !== undefined && raw.scope !== "assigned" && raw.scope !== "ledger") {
    return 'handoff.todo.scope must be "assigned" or "ledger"';
  }
  const keys = [...new Set(raw.keys.map((key) => (typeof key === "string" ? key.trim() : "")))];
  if (!keys.length) return "handoff.todo.keys must name at least one task";
  if (keys.length > MAX_HANDOFF_TASKS)
    return `handoff.todo.keys may name at most ${MAX_HANDOFF_TASKS} tasks`;
  const bad = keys.find((key) => !KEY_PATTERN.test(key));
  if (bad !== undefined) return `handoff.todo.keys has an invalid task key: ${JSON.stringify(bad)}`;
  return { keys, scope: raw.scope ?? "assigned" };
}

/**
 * Why `handoff` cannot be claimed against this plan, if it cannot: every key must
 * exist, be unfinished, and not be held or reserved by another subagent.
 */
export function handoffConflict(
  handoff: TodoHandoff,
  state: TodoState,
  held: ReadonlyMap<string, string>,
): string | undefined {
  const byKey = new Map(state.tasks.map((task) => [task.key, task]));
  const unknown = handoff.keys.filter((key) => !byKey.has(key));
  if (unknown.length)
    return `unknown task${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}`;
  const done = handoff.keys.filter((key) => byKey.get(key)!.status === "completed");
  if (done.length) return `already completed: ${done.join(", ")}`;
  const taken = handoff.keys.filter((key) => held.has(key));
  if (taken.length)
    return `already handed to ${taken.map((key) => `${key} (${held.get(key)})`).join(", ")}`;
  return undefined;
}
