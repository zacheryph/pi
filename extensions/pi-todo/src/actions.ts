import { latestTodoMessage, type TodoActivity, type TodoUpdate } from "#src/activity";
import {
  type TodoDetails,
  type TodoState,
  type TodoTaskInput,
  TodoValidationError,
  removeCompletedTasks,
  writeTodoSnapshot,
} from "#src/state";

/** Upstream input plus an optional history message; upstream ignores the extra field. */
export interface TodoTaskPatch extends TodoTaskInput {
  message?: string;
  /** Choices for the user, with the `message` that sets the task waiting. */
  options?: { label: string; description?: string }[];
  multiSelect?: boolean;
}

export type TodoAction = "list" | "upsert" | "replace" | "remove" | "clear";
export interface TodoRequest {
  action: TodoAction;
  tasks?: TodoTaskPatch[];
  keys?: string[];
  key?: string;
  baseRevision?: number;
  scope?: "all" | "completed";
}

/** Explicit operation adapter around upstream's pure atomic snapshot engine. */
export function applyTodoRequest(
  state: TodoState,
  request: TodoRequest,
  options: { singleActive: boolean },
): TodoDetails {
  if (request.baseRevision !== undefined && request.baseRevision !== state.revision) {
    throw new TodoValidationError(
      `stale todo revision: expected ${request.baseRevision}, current revision is ${state.revision}`,
    );
  }
  let tasks: TodoTaskInput[];
  switch (request.action) {
    case "list":
      if (
        request.tasks !== undefined ||
        request.keys !== undefined ||
        request.scope !== undefined
      ) {
        throw new TodoValidationError("list accepts only key and baseRevision");
      }
      if (request.key !== undefined && !state.tasks.some((task) => task.key === request.key)) {
        throw new TodoValidationError(`unknown task: ${request.key}`);
      }
      return writeTodoSnapshot(state, { tasks: state.tasks, baseRevision: request.baseRevision });
    case "upsert": {
      requireFields(request, ["tasks"]);
      if (!request.tasks?.length)
        throw new TodoValidationError("upsert requires at least one task");
      const patches = new Map<string, TodoTaskInput>();
      for (const patch of request.tasks) {
        const key = patch.key.trim();
        if (patches.has(key)) throw new TodoValidationError(`duplicate task key: ${key}`);
        const existing = state.tasks.find((task) => task.key === key);
        patches.set(key, { ...patch, key, status: patch.status ?? existing?.status ?? "pending" });
      }
      // Keep every omitted key. New tasks append in request order.
      tasks = state.tasks.map((task) => patches.get(task.key) ?? { key: task.key });
      for (const [key, patch] of patches) {
        if (!state.tasks.some((task) => task.key === key)) tasks.push(patch);
      }
      break;
    }
    case "replace":
      requireFields(request, ["tasks"]);
      if (!request.tasks)
        throw new TodoValidationError("replace requires tasks; [] explicitly clears the list");
      tasks = request.tasks.map((patch) => ({
        ...patch,
        status:
          patch.status ??
          state.tasks.find((task) => task.key === patch.key.trim())?.status ??
          "pending",
      }));
      break;
    case "remove": {
      requireFields(request, ["keys"]);
      if (!request.keys?.length) throw new TodoValidationError("remove requires at least one key");
      const keys = new Set(request.keys.map((key) => key.trim()));
      for (const key of keys) {
        if (!state.tasks.some((task) => task.key === key))
          throw new TodoValidationError(`unknown task: ${key}`);
      }
      tasks = state.tasks.filter((task) => !keys.has(task.key));
      break;
    }
    case "clear":
      requireFields(request, ["scope"]);
      if (request.scope === "completed") {
        // An omitted dependsOn would keep the links to the removed tasks: [] states their absence.
        tasks = (removeCompletedTasks(state) ?? state).tasks.map((task) => ({
          ...task,
          dependsOn: task.dependsOn ?? [],
        }));
        break;
      }
      tasks = [];
      break;
    default:
      throw new TodoValidationError(`unknown action: ${String(request.action)}`);
  }
  const next = writeTodoSnapshot(state, { tasks, baseRevision: request.baseRevision });
  if (
    options.singleActive &&
    next.tasks.filter((task) => task.status === "in_progress").length > 1
  ) {
    throw new TodoValidationError(
      "singleActive is enabled: at most one task may be in_progress; update the old and new tasks together",
    );
  }
  return next;
}

function requireFields(request: TodoRequest, allowed: string[]): void {
  for (const field of ["tasks", "keys", "key", "scope"] as const) {
    if (request[field] !== undefined && !allowed.includes(field)) {
      throw new TodoValidationError(`${request.action} does not accept ${field}`);
    }
  }
}

function formatUpdate(update: TodoUpdate) {
  return { ...update, at: new Date(update.at).toISOString() };
}

/** How a todo result that did not fit starts its last line. */
export const TODO_OUTPUT_TRUNCATED = "[Output truncated.";

/**
 * Bounded model output; list(key) returns an individual task's full details and
 * update history.
 * `archived` counts the completed tasks moved off the list; `links` holds each linked
 * task's links as short lines (agents, worktrees, pull requests).
 */
export function formatTodoState(
  state: TodoState,
  key?: string,
  activity: TodoActivity = new Map(),
  archived = 0,
  links?: ReadonlyMap<string, readonly string[]>,
): string {
  const tasks = key ? state.tasks.filter((task) => task.key === key) : state.tasks;
  const payload = JSON.stringify({
    revision: state.revision,
    tasks: tasks.map((task) => {
      const history = activity.get(task.key);
      const linked = links?.get(task.key);
      const withLinks = linked?.length ? { links: [...linked] } : {};
      if (key) {
        return {
          ...task,
          ...(history?.createdAt !== undefined
            ? { createdAt: new Date(history.createdAt).toISOString() }
            : {}),
          ...(history?.updates.length ? { updates: history.updates.map(formatUpdate) } : {}),
          ...withLinks,
        };
      }
      const message = latestTodoMessage(task.key, activity)?.message;
      return {
        ...task,
        ...(task.description ? { description: task.description.slice(0, 120) } : {}),
        ...(message ? { lastMessage: message.slice(0, 120) } : {}),
        ...withLinks,
      };
    }),
    ...(!key && archived > 0 ? { archivedCompleted: archived } : {}),
  });
  if (payload.length <= 30_000 && Buffer.byteLength(payload, "utf8") <= 48_000) return payload;
  let excerpt = payload.slice(0, 29_800);
  if (Buffer.byteLength(excerpt, "utf8") > 47_800) {
    excerpt = Buffer.from(excerpt, "utf8").subarray(0, 47_800).toString("utf8");
  }
  return `${excerpt}\n${TODO_OUTPUT_TRUNCATED} Use todo_list with key for individual tasks.]`;
}
