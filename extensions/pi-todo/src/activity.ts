import { isRecord } from "#foundations/guards";
import { patchChoices, readChoices, type TodoChoices, type TodoOption } from "#src/ask";
import {
  TODO_STATUSES,
  type TodoDetails,
  type TodoState,
  type TodoStatus,
  TodoValidationError,
} from "#src/state";

/**
 * Local sidecar beside upstream's pure snapshot engine: per-task status/message
 * history. Upstream state.ts stays byte-for-byte.
 */
export const MAX_TASK_UPDATES = 10;
export const MAX_TASK_MESSAGE_LENGTH = 2_000;

export interface TodoUpdate {
  /** Plan revision that recorded this update. */
  revision: number;
  /** Epoch milliseconds; display only. */
  at: number;
  /** Status after this update. */
  status: TodoStatus;
  /** Previous status, only when this update changed it. */
  from?: TodoStatus;
  message?: string;
  /** On a waiting task, the choices `message` offers the user. */
  options?: TodoOption[];
  /** Several of `options` may be chosen. */
  multiSelect?: true;
  /** User command; absent for model tool calls. */
  by?: "user";
  /** pi-subagent agent id, when a subagent made the update through a delegated claim. */
  agent?: string;
}

export interface TodoTaskActivity {
  /** Absent for tasks restored from journals written before history existed. */
  createdAt?: number;
  updates: TodoUpdate[];
}

/** Keyed by task key. Maps avoid inherited keys such as "constructor". */
export type TodoActivity = ReadonlyMap<string, TodoTaskActivity>;

const STATUSES: ReadonlySet<unknown> = TODO_STATUSES;

function readCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Bounded to the valid Date range so formatting never throws. */
function readTime(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 8.64e15
    ? value
    : undefined;
}

/**
 * Records status transitions and messages for a mutation upstream already
 * validated. Message-only patches leave upstream's snapshot unchanged, so bump
 * the revision here: journaling and optimistic revision checks depend on it.
 * Pure; throws before anything is journaled.
 */
export function recordTodoActivity(
  previous: TodoState,
  next: TodoDetails,
  patches:
    | readonly { key: string; message?: string; options?: unknown; multiSelect?: unknown }[]
    | undefined,
  activity: TodoActivity,
  meta: { at: number; by?: "user"; agent?: string },
): { details: TodoDetails; activity: Map<string, TodoTaskActivity> } {
  const messages = new Map<string, string>();
  const choices = new Map<string, TodoChoices>();
  for (const [index, patch] of (patches ?? []).entries()) {
    const offered = patchChoices(patch, index);
    if (offered) {
      const key = patch.key.trim();
      if (typeof patch.message !== "string" || !patch.message.trim())
        throw new TodoValidationError(
          `tasks[${index}].options need a message in the same write that asks the question`,
        );
      if (next.tasks.find((task) => task.key === key)?.status !== "waiting")
        throw new TodoValidationError(
          `tasks[${index}].options are choices for the user: only a waiting task takes them`,
        );
      choices.set(key, offered);
    }
    if (patch.message === undefined) continue;
    if (typeof patch.message !== "string")
      throw new TodoValidationError(`tasks[${index}].message must be a string`);
    const message = patch.message.trim();
    if (message.length > MAX_TASK_MESSAGE_LENGTH) {
      throw new TodoValidationError(
        `tasks[${index}].message must be at most ${MAX_TASK_MESSAGE_LENGTH} characters`,
      );
    }
    if (message) messages.set(patch.key.trim(), message);
  }

  let details = next;
  if (messages.size && next.revision === previous.revision) {
    const listed = new Set([...next.change.added, ...next.change.updated]);
    details = {
      ...next,
      revision: previous.revision + 1,
      change: {
        ...next.change,
        updated: [
          ...next.change.updated,
          ...[...messages.keys()].filter((key) => !listed.has(key)),
        ],
      },
    };
  }

  const before = new Map(previous.tasks.map((task) => [task.key, task]));
  const recorded = new Map<string, TodoTaskActivity>();
  for (const task of details.tasks) {
    const prior = before.get(task.key);
    // A reused key after removal starts a fresh history.
    const history = prior ? activity.get(task.key) : undefined;
    const message = messages.get(task.key);
    const changed = prior ? prior.status !== task.status : task.status !== "pending";
    // The message that sets a task waiting is what the user sees: what they must do, and where.
    if (task.status === "waiting" && changed && !message)
      throw new TodoValidationError(
        `task ${task.key}: setting waiting needs a message in the same write saying what the user must do, and where`,
      );
    const updates = history?.updates.map((update) => ({ ...update })) ?? [];
    if (changed || message) {
      updates.push({
        revision: details.revision,
        at: meta.at,
        status: task.status,
        ...(prior && changed ? { from: prior.status } : {}),
        ...(message ? { message } : {}),
        ...choices.get(task.key),
        ...(meta.by ? { by: meta.by } : {}),
        ...(meta.agent ? { agent: meta.agent } : {}),
      });
    }
    const createdAt = prior ? history?.createdAt : meta.at;
    if (createdAt === undefined && !updates.length) continue;
    recorded.set(task.key, {
      ...(createdAt !== undefined ? { createdAt } : {}),
      updates: updates.slice(-MAX_TASK_UPDATES),
    });
  }
  return { details, activity: recorded };
}

export function cloneTodoActivity(activity: TodoActivity): Map<string, TodoTaskActivity> {
  return new Map(
    [...activity].map(([key, entry]) => [
      key,
      {
        ...entry,
        updates: entry.updates.map((update) => ({ ...update })),
      },
    ]),
  );
}

/** Journal form. Task keys cannot spell "__proto__", so a plain object is safe. */
export function serializeTodoActivity(activity: TodoActivity): Record<string, TodoTaskActivity> {
  return Object.fromEntries(cloneTodoActivity(activity));
}

function readUpdate(value: unknown, maxRevision: number): TodoUpdate | undefined {
  if (!isRecord(value)) return undefined;
  const revision = readCount(value.revision);
  const at = readTime(value.at);
  if (revision === undefined || revision < 1 || revision > maxRevision || at === undefined)
    return undefined;
  if (!STATUSES.has(value.status) || (value.from !== undefined && !STATUSES.has(value.from)))
    return undefined;
  if (value.by !== undefined && value.by !== "user") return undefined;
  if (
    value.agent !== undefined &&
    (typeof value.agent !== "string" || !value.agent || value.agent.length > 128)
  )
    return undefined;
  let message: string | undefined;
  if (value.message !== undefined) {
    if (typeof value.message !== "string") return undefined;
    message = value.message.trim();
    if (!message || message.length > MAX_TASK_MESSAGE_LENGTH) return undefined;
  }
  return {
    revision,
    at,
    status: value.status as TodoStatus,
    ...(value.from !== undefined ? { from: value.from as TodoStatus } : {}),
    ...(message ? { message, ...readChoices(value) } : {}),
    ...(value.by === "user" ? { by: "user" as const } : {}),
    ...(typeof value.agent === "string" ? { agent: value.agent } : {}),
  };
}

/**
 * Lenient: history is display metadata, not plan state. Drop invalid parts
 * instead of rejecting an otherwise valid journal snapshot.
 */
export function readTodoActivity(raw: unknown, state: TodoState): Map<string, TodoTaskActivity> {
  const activity = new Map<string, TodoTaskActivity>();
  if (!isRecord(raw)) return activity;
  const keys = new Set(state.tasks.map((task) => task.key));
  for (const [key, value] of Object.entries(raw)) {
    if (!keys.has(key) || !isRecord(value)) continue;
    const createdAt = readTime(value.createdAt);
    const updates = (Array.isArray(value.updates) ? value.updates : [])
      .map((update) => readUpdate(update, state.revision))
      .filter((update): update is TodoUpdate => !!update)
      .slice(-MAX_TASK_UPDATES);
    if (createdAt === undefined && !updates.length) continue;
    activity.set(key, { ...(createdAt !== undefined ? { createdAt } : {}), updates });
  }
  return activity;
}

export function latestTodoMessage(key: string, activity: TodoActivity): TodoUpdate | undefined {
  return activity.get(key)?.updates.findLast((update) => update.message);
}

export function lastTodoActivityAt(key: string, activity: TodoActivity): number | undefined {
  const entry = activity.get(key);
  return entry?.updates.at(-1)?.at ?? entry?.createdAt;
}
