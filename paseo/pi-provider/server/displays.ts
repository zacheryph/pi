/**
 * What a Personal Pi session shows in Paseo's own displays, worked out from what the bundle
 * publishes:
 *
 * - **Todos**: pi-todo's `todo.explorer` view becomes Paseo's `todo` timeline item, the one
 *   Paseo's built-in agents send whenever their plan changes. Paseo compares each snapshot with
 *   the last and writes a row per change ("Added …", "Completed …"); an unchanged snapshot only
 *   refreshes the last row.
 * - **Counts**: every pi-surface `summary` view becomes one `session.metrics` row, after the
 *   session's own usage metrics, so Paseo's metrics popover shows "Tasks 7 tasks · 2 completed".
 * - **Commands**: Pi's slash commands (`get_commands`: extension commands, prompt templates and
 *   skills) become `session.commands`, after the ones the provider runs itself.
 *
 * Views come over the channel as untrusted JSON, so every reader checks shapes and skips what it
 * does not know. The pi-surface types read here are repeated, not imported: Paseo compiles the
 * server bundle on its own.
 */
import type {
  ProviderCommand,
  ProviderMetric,
  ProviderTimelineItem,
} from "@getpaseo/plugin/server/provider";

import type { ChannelView } from "../shared/channel-protocol.js";
import type { AgentSlashCommand } from "./agent-types.js";
import type { ViewStore } from "./views.js";

/** One task of Paseo's `todo` timeline item. */
export type ProviderTodo = Extract<ProviderTimelineItem, { type: "todo" }>["items"][number];

/** The view Paseo's todo item follows: pi-todo's full task list, never filtered or capped. */
export const TODO_VIEW = "todo.explorer";

/** Summary views in the order their rows show; any other follows by id. */
export const COUNT_ORDER: readonly string[] = [
  "todo.summary",
  "subagent.summary",
  "job.summary",
  "stash.summary",
  "git.summary",
];

/**
 * Counts a summary carries for reference rather than news, left out of its row: Paseo shows a
 * metric's value on one line and cuts what does not fit.
 */
const QUIET_COUNTS: Readonly<Record<string, readonly string[]>> = {
  "todo.summary": ["pending", "archived"],
  "stash.summary": ["versions", "store-bytes", "store-max-bytes"],
  "git.summary": ["removed", "other-worktrees", "prs-created", "prs-watching"],
};

/** Summaries whose done count reads as a fraction of their total: `3/7 completed`. */
const FRACTIONS: Readonly<Record<string, { done: string; total: string }>> = {
  "todo.summary": { done: "completed", total: "total" },
};

// ---------------------------------------------------------------------------------------------
// Todos
// ---------------------------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A pi-surface `Line` (a span or spans; a span is text or `{ text }`) as plain text. */
export function lineText(line: unknown): string {
  const spans = Array.isArray(line) ? line : [line];
  return spans
    .map((span) =>
      typeof span === "string"
        ? span
        : isRecord(span) && typeof span.text === "string"
          ? span.text
          : "",
    )
    .join("");
}

/** What pi-todo's badge says beyond Paseo's three states, after the task's text. */
const STATUS_NOTE: Readonly<Record<string, string>> = {
  waiting: "waiting on you",
  blocked: "blocked",
};

/**
 * One explorer item as a Paseo task. pi-todo labels an item `<key>: <subject>`, with its
 * dependencies, assignee and links after it, and badges it `<glyph> <status>`, where the
 * status is `completed`, `in_progress`, `waiting`, `blocked` or `pending`.
 */
function todoFromItem(item: Record<string, unknown>): ProviderTodo | null {
  if (typeof item.id !== "string") return null;
  const label = lineText(item.label).trim();
  const text = label.startsWith(`${item.id}: `) ? label.slice(item.id.length + 2) : label;
  const badge = isRecord(item.badge) && typeof item.badge.text === "string" ? item.badge.text : "";
  const status = badge.trim().split(/\s+/).at(-1) ?? "";
  const note = STATUS_NOTE[status];
  const state: NonNullable<ProviderTodo["status"]> =
    status === "completed" ? "completed" : status === "in_progress" ? "in_progress" : "pending";
  return {
    id: item.id,
    text: note ? `${text} (${note})` : text,
    status: state,
    completed: state === "completed",
  };
}

/**
 * The tasks of pi-todo's explorer view as Paseo's todo item lists them, or null when there is
 * no such view to read (not loaded, not connected, or its model did not arrive).
 */
export function todosFromView(view: ChannelView | undefined): ProviderTodo[] | null {
  if (!view || view.kind !== "explorer" || !isRecord(view.model)) return null;
  const items = view.model.items;
  if (!Array.isArray(items)) return null;
  return items.flatMap((item) => {
    const todo = isRecord(item) ? todoFromItem(item) : null;
    return todo ? [todo] : [];
  });
}

// ---------------------------------------------------------------------------------------------
// Counts
// ---------------------------------------------------------------------------------------------

/** pi-surface's `formatBytes`: `887 B`, `12.4 KiB`, `1.0 GiB`. */
function formatBytes(bytes: number): string {
  if (!(Math.abs(bytes) >= 1024)) return `${Math.round(bytes)} B`;
  const units = ["KiB", "MiB", "GiB", "TiB", "PiB"];
  let value = bytes / 1024;
  let unit = 0;
  while (unit < units.length - 1 && Math.abs(Math.round(value * 10) / 10) >= 1024) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

/** pi-surface's `formatCount`: `7`, `2.5`, `12k`, `1.2M`. */
function formatCount(value: number): string {
  if (Math.abs(value) < 10_000) return String(+value.toFixed(2));
  if (Math.abs(value) < 999_500) return `${Math.round(value / 1000)}k`;
  return `${+(value / 1_000_000).toFixed(1)}M`;
}

interface Count {
  key: string;
  label: string;
  value: number;
  unit?: string;
  tone?: string;
}

const isCount = (value: unknown): value is Count =>
  isRecord(value) &&
  typeof value.key === "string" &&
  typeof value.label === "string" &&
  typeof value.value === "number" &&
  Number.isFinite(value.value);

/** pi-surface's `formatSummaryCount`: its value, formatted for its unit, then its label. */
function countText(count: Count): string {
  const value = count.unit === "bytes" ? formatBytes(count.value) : formatCount(count.value);
  return count.label ? `${value} ${count.label}` : value;
}

const byOrder = (a: ChannelView, b: ChannelView) => {
  const rank = (view: ChannelView) => {
    const index = COUNT_ORDER.indexOf(view.id);
    return index < 0 ? COUNT_ORDER.length : index;
  };
  return rank(a) - rank(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
};

/**
 * One metric row per summary view that counts anything: its title, then each count above zero
 * in the producer's order (`2 running · 3 subagents`), less the ones `QUIET_COUNTS` leaves out.
 * Tasks read as a fraction first (`3/7 completed · 1 in progress`). A row reads as danger when
 * it shows an error count (failed subagents or checks).
 */
export function countMetrics(views: readonly ChannelView[]): ProviderMetric[] {
  return views
    .filter((view) => view.kind === "summary" && isRecord(view.model))
    .toSorted(byOrder)
    .flatMap((view): ProviderMetric[] => {
      const counts = (view.model as Record<string, unknown>).counts;
      if (!Array.isArray(counts)) return [];
      const valid = counts.filter(isCount);
      const quiet = new Set(QUIET_COUNTS[view.id] ?? []);
      const fraction = FRACTIONS[view.id];
      const done = valid.find((count) => count.key === fraction?.done);
      const total = valid.find((count) => count.key === fraction?.total);
      const parts: string[] = [];
      if (done && total && total.value > 0) {
        parts.push(`${formatCount(done.value)}/${formatCount(total.value)} ${done.label}`);
        quiet.add(done.key).add(total.key);
      }
      const shown = valid.filter((count) => count.value > 0 && !quiet.has(count.key));
      parts.push(...shown.map(countText));
      if (parts.length === 0) return [];
      const danger = shown.some((count) => count.tone === "error");
      return [
        { label: view.title, value: parts.join(" · "), ...(danger ? { tone: "danger" } : {}) },
      ];
    });
}

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

/** The core's slash commands as Paseo lists them: no empty argument hint. */
export function providerCommands(commands: readonly AgentSlashCommand[]): ProviderCommand[] {
  return commands.map(({ name, description, argumentHint, kind }) => ({
    name,
    description,
    ...(argumentHint ? { argumentHint } : {}),
    ...(kind ? { kind } : {}),
  }));
}

// ---------------------------------------------------------------------------------------------
// One session's displays, live
// ---------------------------------------------------------------------------------------------

export interface SessionDisplayListeners {
  /** pi-todo's tasks changed; an empty list once they are cleared. */
  todos(items: ProviderTodo[]): void;
  /** The count rows changed; empty when no summary counts anything. */
  counts(metrics: ProviderMetric[]): void;
  /** The extension (re)connected and sent its views: Pi may have reloaded its commands. */
  connected(): void;
}

/**
 * Follow one session's views in the store and say when Paseo's displays should change. Each
 * listener hears only changes: the same tasks or counts again are not news. A connection's end
 * clears the counts (their views are gone) but not the tasks, which stay as Paseo last showed
 * them until the next connection says otherwise. Returns the stop.
 */
export function watchSessionDisplays(
  store: ViewStore,
  sessionId: string,
  listeners: SessionDisplayListeners,
): () => void {
  const views = new Map<string, ChannelView>();
  // Nothing is shown yet: no tasks and no counts.
  let todos = "[]";
  let counts = "[]";
  const update = () => {
    const nextTodos = todosFromView(views.get(TODO_VIEW));
    if (nextTodos) {
      const key = JSON.stringify(nextTodos);
      if (key !== todos) {
        todos = key;
        listeners.todos(nextTodos);
      }
    }
    const nextCounts = countMetrics([...views.values()]);
    const key = JSON.stringify(nextCounts);
    if (key !== counts) {
      counts = key;
      listeners.counts(nextCounts);
    }
  };
  return store.watch({ sessionId }, (event) => {
    if (event.type === "views") {
      views.clear();
      for (const view of event.views) views.set(view.id, view);
      update();
      if (event.views.length > 0) listeners.connected();
    } else if (event.type === "view") {
      if (event.view) views.set(event.id, event.view);
      else views.delete(event.id);
      update();
    }
  });
}
