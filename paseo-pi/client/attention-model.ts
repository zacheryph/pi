/**
 * What the Attention screen shows, worked out from `attention.watch` (`shared/attention-rpc.ts`):
 * every agent's entry, live or saved, turned into rows by pi-surface's `attentionRows` rule,
 * merged across agents, with the selection, the counts and what each row offers, and one agent's
 * rows for the `attention` agent panel. Plain functions with no React, so tests run them
 * directly; `attention-screen.tsx` and `attention-panel.tsx` draw the result.
 *
 * The client bundle can't import pi-surface, so the attention and form types below are the parts
 * of its `attention.ts` and `form.ts` the screen reads (`attention-model.test.ts` checks them
 * against pi-surface's at compile time, and the rows against `attentionRows`). Models come over
 * the channel as untrusted JSON, so every reader checks shapes and skips what it does not know.
 */
import { isLine, type ActionRef, type DetailContent, type Line } from "./model.js";

// ---------------------------------------------------------------------------------------------
// pi-surface's attention and form types, as far as the screen reads them
// ---------------------------------------------------------------------------------------------

export type AttentionLink = { url: string; label: string };
export type AttentionItem = {
  id: string;
  rev?: string;
  category: string;
  title: Line;
  reason?: string;
  detail?: DetailContent;
  state: "ready" | "stale";
  since: number;
  link?: AttentionLink;
  open?: ActionRef;
  dismiss?: ActionRef;
  reply?: ActionRef;
  loadDetail?: ActionRef;
  live?: true;
};
export type AttentionModel = { items: readonly AttentionItem[]; total: number };
export type FormOption = { label: string; description?: string };
export type FormQuestion = {
  question: string;
  header?: string;
  options: readonly FormOption[];
  multiSelect?: boolean;
};
export type FormQuestionnaire = {
  id: string;
  title?: string;
  openedAt?: number;
  questions: readonly FormQuestion[];
  submit: ActionRef;
  cancel: ActionRef;
};
export type FormQuestionAnswer = {
  questionIndex: number;
  optionIndexes?: readonly number[];
  text?: string;
  notes?: string;
};
export type FormAnswer = { answers: readonly FormQuestionAnswer[]; globalNote?: string };

// ---------------------------------------------------------------------------------------------
// What `attention.watch` sends
// ---------------------------------------------------------------------------------------------

export interface AttentionView {
  id: string;
  kind: string;
  title: string;
  model: unknown;
  error?: string;
}

/** One agent's entry (`AgentAttention`). */
export interface AgentEntry {
  agentId: string;
  state: "live" | "saved";
  running: boolean;
  sessionId: string | null;
  savedAt?: number;
  views: readonly AttentionView[];
}

export type AttentionEvent =
  | ({ type: "agent" } & AgentEntry)
  | { type: "removed"; agentId: string };

/** Every agent's entry, by agent id. */
export type Entries = ReadonlyMap<string, AgentEntry>;

export const NO_ENTRIES: Entries = new Map();

/** The entries after one `attention.watch` event. */
export function applyAttentionEvent(entries: Entries, event: AttentionEvent): Entries {
  const next = new Map(entries);
  if (event.type === "removed") next.delete(event.agentId);
  else {
    const { type: _type, ...entry } = event;
    next.set(event.agentId, entry);
  }
  return next;
}

// ---------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------

/** One thing that needs the user, in one agent: pi-surface's `AttentionRow`, with its agent. */
export interface AttentionRow {
  /** `<agentId>/<viewId>/<itemId>`: unique across agents, and the key a push names. */
  key: string;
  agentId: string;
  kind: "blocking" | "owed";
  viewId: string;
  itemId: string;
  /** `question`, `waiting`, or the attention item's category. */
  category: string;
  title: Line;
  reason?: string;
  detail?: DetailContent;
  state: "ready" | "stale";
  since?: number;
  rev?: string;
  link?: AttentionLink;
  dismiss?: ActionRef;
  reply?: ActionRef;
  loadDetail?: ActionRef;
  /** A blocking question's questionnaire, answered from the pane. */
  questionnaire?: FormQuestionnaire;
  /** `live` from the agent's running Pi; `saved` from its file: Pi is starting, or stopped. */
  source: "live" | "saved";
  /** A Personal Pi session runs for the agent. */
  running: boolean;
}

export interface AttentionList {
  /** Blocking rows, then ready owed rows, then stale ones; oldest first within each. */
  rows: AttentionRow[];
  blocking: number;
  /** Owed items the producers count, rows and `more` together. */
  owed: number;
  /** Owed items counted beyond the rows their views list. */
  more: number;
  /** Views whose model could not be read: what they hold is unknown. */
  failed: { agentId: string; viewId: string }[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isAction = (value: unknown): value is ActionRef =>
  isRecord(value) && typeof value.action === "string";

const finite = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const httpsLink = (value: unknown): AttentionLink | undefined => {
  if (!isRecord(value) || typeof value.url !== "string" || typeof value.label !== "string")
    return undefined;
  try {
    return new URL(value.url).protocol === "https:"
      ? { url: value.url, label: value.label }
      : undefined;
  } catch {
    return undefined;
  }
};

function readQuestionnaire(value: unknown): FormQuestionnaire | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || !Array.isArray(value.questions))
    return undefined;
  if (!isAction(value.submit) || !isAction(value.cancel)) return undefined;
  const questions: FormQuestion[] = [];
  for (const raw of value.questions) {
    if (!isRecord(raw) || typeof raw.question !== "string") return undefined;
    const options = Array.isArray(raw.options)
      ? raw.options.flatMap((option): FormOption[] =>
          isRecord(option) && typeof option.label === "string"
            ? [
                {
                  label: option.label,
                  ...(typeof option.description === "string"
                    ? { description: option.description }
                    : {}),
                },
              ]
            : [],
        )
      : [];
    questions.push({
      question: raw.question,
      ...(typeof raw.header === "string" ? { header: raw.header } : {}),
      options,
      ...(raw.multiSelect === true ? { multiSelect: true } : {}),
    });
  }
  return {
    id: value.id,
    ...(typeof value.title === "string" && value.title ? { title: value.title } : {}),
    ...(finite(value.openedAt) !== undefined ? { openedAt: finite(value.openedAt) } : {}),
    questions,
    submit: value.submit,
    cancel: value.cancel,
  };
}

const ordered = (a: AttentionRow, b: AttentionRow) => {
  const rank = (row: AttentionRow) => (row.kind === "blocking" ? 0 : row.state === "ready" ? 1 : 2);
  return (
    rank(a) - rank(b) ||
    (a.since ?? Infinity) - (b.since ?? Infinity) ||
    (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  );
};

/** One agent's rows, by pi-surface's `attentionRows` rule. */
export function agentRows(entry: AgentEntry): AttentionList {
  const blocking: AttentionRow[] = [];
  const owed: AttentionRow[] = [];
  const failed: AttentionList["failed"] = [];
  let total = 0;
  let waiting: AttentionRow | undefined;
  const base = (viewId: string, itemId: string) => ({
    key: `${entry.agentId}/${viewId}/${itemId}`,
    agentId: entry.agentId,
    viewId,
    itemId,
    source: entry.state,
    running: entry.running,
  });
  for (const view of entry.views) {
    if (view.kind !== "form" && view.kind !== "attention" && view.kind !== "session") continue;
    // A view with no model and no error holds nothing now (pi-ask's form between questions).
    if (view.error === undefined && (view.model === null || view.model === undefined)) continue;
    const model = view.error === undefined && isRecord(view.model) ? view.model : undefined;
    if (!model) {
      if (view.kind !== "session") failed.push({ agentId: entry.agentId, viewId: view.id });
      continue;
    }
    if (view.kind === "session") {
      const status = model.status;
      if (!waiting && isRecord(status) && status.kind === "waiting")
        waiting = {
          ...base(view.id, "waiting"),
          kind: "blocking",
          category: "waiting",
          title:
            typeof status.title === "string" && status.title ? status.title : "Waiting for you",
          state: "ready",
          ...(finite(status.since) !== undefined ? { since: finite(status.since) } : {}),
        };
    } else if (view.kind === "form") {
      if (!Array.isArray(model.questionnaires)) {
        failed.push({ agentId: entry.agentId, viewId: view.id });
        continue;
      }
      for (const raw of model.questionnaires) {
        const questionnaire = readQuestionnaire(raw);
        if (!questionnaire) continue;
        const { questions } = questionnaire;
        const count = questions.length > 1 ? `${questions.length} questions` : undefined;
        const first = questions[0]?.question ?? "";
        const reason = questionnaire.title ? (count ?? first) : count;
        blocking.push({
          ...base(view.id, questionnaire.id),
          kind: "blocking",
          category: "question",
          title: questionnaire.title || first,
          state: "ready",
          questionnaire,
          ...(reason ? { reason } : {}),
          ...(questionnaire.openedAt !== undefined ? { since: questionnaire.openedAt } : {}),
        });
      }
    } else {
      const items = Array.isArray(model.items) ? model.items : [];
      total += Math.max(finite(model.total) ?? 0, items.length);
      for (const item of items) {
        if (!isRecord(item) || typeof item.id !== "string" || !isLine(item.title)) continue;
        const link = httpsLink(item.link);
        owed.push({
          ...base(view.id, item.id),
          kind: "owed",
          category: typeof item.category === "string" ? item.category : "item",
          title: item.title,
          state: item.state === "stale" ? "stale" : "ready",
          ...(finite(item.since) !== undefined ? { since: finite(item.since) } : {}),
          ...(typeof item.reason === "string" && item.reason ? { reason: item.reason } : {}),
          ...(typeof item.detail === "string" || Array.isArray(item.detail)
            ? { detail: item.detail as DetailContent }
            : {}),
          ...(typeof item.rev === "string" ? { rev: item.rev } : {}),
          ...(link ? { link } : {}),
          ...(isAction(item.dismiss) ? { dismiss: item.dismiss } : {}),
          ...(isAction(item.reply) ? { reply: item.reply } : {}),
          ...(isAction(item.loadDetail) ? { loadDetail: item.loadDetail } : {}),
        });
      }
    }
  }
  // A questionnaire says what the session waits on; the bare status is only for other dialogs.
  if (waiting && blocking.length === 0) blocking.push(waiting);
  return {
    rows: [...blocking, ...owed].sort(ordered),
    blocking: blocking.length,
    owed: total,
    more: total - owed.length,
    failed,
  };
}

/** Every agent's rows, merged in one order. */
export function attentionList(entries: Entries): AttentionList {
  const list: AttentionList = { rows: [], blocking: 0, owed: 0, more: 0, failed: [] };
  for (const entry of entries.values()) {
    const one = agentRows(entry);
    list.rows.push(...one.rows);
    list.blocking += one.blocking;
    list.owed += one.owed;
    list.more += one.more;
    list.failed.push(...one.failed);
  }
  list.rows.sort(ordered);
  return list;
}

/** The sidebar's count: blocking rows and owed items; null when nothing needs the user. */
export function countText(list: Pick<AttentionList, "blocking" | "owed">): string | null {
  const count = list.blocking + list.owed;
  return count ? (count > 99 ? "99+" : String(count)) : null;
}

/** A composer pill's label for one agent: `1 question`, `2 need you`; null when nothing does. */
export function agentPillText(list: AttentionList): string | null {
  const count = list.blocking + list.owed;
  if (!count) return null;
  if (list.blocking && list.blocking === count && list.rows.every((r) => r.category === "question"))
    return count === 1 ? "1 question" : `${count} questions`;
  return `${count} need${count === 1 ? "s" : ""} you`;
}

// ---------------------------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------------------------

/**
 * The row selected after the rows changed: the same one while it is there; when it went, the
 * one that took its place (the next, or the last); with none selected, the first when `auto`
 * (a wide screen shows the pane beside the list), else none. A pending notification target
 * stays selected while the subscription is still sending the agents that may hold it.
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
// One agent's items: the `attention` agent panel
// ---------------------------------------------------------------------------------------------

const NO_ROWS: AttentionList = { rows: [], blocking: 0, owed: 0, more: 0, failed: [] };

/** One agent's rows; none while the agent owes nothing (`attention.watch` has no entry). */
export const agentList = (entries: Entries, agentId: string): AttentionList => {
  const entry = entries.get(agentId);
  return entry ? agentRows(entry) : NO_ROWS;
};

/** The `item` panel parameter, trimmed, or null without one (missing or blank). */
export const panelItem = (item: string | undefined): string | null => item?.trim() || null;

/**
 * The row an `item` names: its key (`<agentId>/<viewId>/<itemId>`, the key a push names), or,
 * within one agent's rows, `<viewId>/<itemId>` or the bare item id, as a caller that knows only
 * the agent's metadata (`pi.attention`) names it. The first match in order wins.
 */
export function findItem(rows: readonly AttentionRow[], item: string): string | null {
  const match =
    rows.find((row) => row.key === item) ??
    rows.find((row) => `${row.viewId}/${row.itemId}` === item) ??
    rows.find((row) => row.itemId === item);
  return match?.key ?? null;
}

/**
 * The agent panel's selection: the row `requested` names (the panel's `item` parameter) once it
 * is there; while the subscription is still sending (`settled` false), nothing yet; else, as
 * on a wide Attention screen, the same row while it is there, the one that took its place, or
 * the first. With no rows, null: the panel says nothing needs you.
 */
export function panelSelection(
  before: readonly AttentionRow[],
  rows: readonly AttentionRow[],
  selected: string | null,
  requested: string | null,
  settled: boolean,
): string | null {
  if (requested !== null) {
    const named = findItem(rows, requested);
    if (named !== null) return named;
    if (!settled) return null;
  }
  return nextSelection(before, rows, selected, true);
}

/** The row before (`-1`) or after (`1`) the selected one; null at either end. */
export function stepSelection(
  rows: readonly AttentionRow[],
  selected: string | null,
  step: -1 | 1,
): string | null {
  const index = rows.findIndex((row) => row.key === selected);
  if (index < 0) return null;
  return rows[index + step]?.key ?? null;
}

// ---------------------------------------------------------------------------------------------
// What a row offers, and how it reads
// ---------------------------------------------------------------------------------------------

/** An owed row with a `reply` action: live, or saved (answering reopens the agent). */
export const canReply = (row: AttentionRow): boolean => row.kind === "owed" && !!row.reply;
/** An owed row with a `dismiss` action: live, or saved (dismissing reopens the agent). */
export const canDismiss = (row: AttentionRow): boolean => row.kind === "owed" && !!row.dismiss;
/** A blocking question while its Pi runs: questionnaires end with the process. */
export const canAnswer = (row: AttentionRow): boolean =>
  row.kind === "blocking" && !!row.questionnaire && row.source === "live";
/** Load the detail only from a running Pi: reopening a stopped agent just to read is too much. */
export const canLoadDetail = (row: AttentionRow): boolean =>
  !!row.loadDetail && row.source === "live";

const CATEGORY_ICON: Record<string, string> = {
  question: "MessageCircleQuestion",
  waiting: "Hourglass",
  review: "GitPullRequest",
  findings: "ListTodo",
  task: "Pause",
};
/** A category's Lucide icon; one the screen does not know gets a generic one. */
export const categoryIcon = (category: string): string => CATEGORY_ICON[category] ?? "CircleAlert";

const CATEGORY_NAME: Record<string, string> = {
  question: "Question",
  waiting: "Dialog",
  review: "Review",
  findings: "Findings",
  task: "Task",
};
/** `Review`; a category the screen does not know names itself. */
export const categoryLabel = (category: string): string =>
  CATEGORY_NAME[category] ?? category.charAt(0).toUpperCase() + category.slice(1);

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

/** `Asked 5m ago · Pi stopped: answering reopens it`. */
export function rowMeta(row: AttentionRow, now: number): string {
  const parts: string[] = [];
  if (row.since !== undefined)
    parts.push(`${row.kind === "blocking" ? "Asked" : "Raised"} ${ago(row.since, now)}`);
  if (row.source === "saved")
    parts.push(row.running ? "Pi is starting" : "Pi stopped: acting on it reopens the agent");
  return parts.join(" · ");
}

/** The row's state as a pill's text. */
export function stateText(row: AttentionRow): "Blocking" | "Ready" | "Stale" {
  return row.kind === "blocking" ? "Blocking" : row.state === "stale" ? "Stale" : "Ready";
}

/** What `actions.run` and `forms.answer` answer, as far as the screen reads it. */
export type Outcome = { ok: true; result?: unknown } | { ok: false; code: string; error: string };

/** A refused action as the user reads it; null when it went through. */
export function outcomeText(outcome: Outcome): string | null {
  if (outcome.ok) return null;
  switch (outcome.code) {
    case "not-running":
      return `Pi isn't running for this agent, and it could not be reopened: ${outcome.error}`;
    case "unavailable":
      return "Pi isn't connected yet. Try again in a moment.";
    case "timeout":
      return "Pi didn't answer in time; it may still have done it.";
    case "lost":
      return "Pi stopped before it answered; it may have done it.";
    default:
      return `Pi refused: ${outcome.error}`;
  }
}

// ---------------------------------------------------------------------------------------------
// Answering a questionnaire
// ---------------------------------------------------------------------------------------------

/** One question's draft: chosen options by index, and typed text. */
export interface Draft {
  options: readonly number[];
  text: string;
}

export const emptyDrafts = (questionnaire: FormQuestionnaire): Draft[] =>
  questionnaire.questions.map(() => ({ options: [], text: "" }));

/** Choose or unchoose an option: one at a time, or several for a multi-select question. */
export function choose(draft: Draft, option: number, multi: boolean): Draft {
  const has = draft.options.includes(option);
  const options = multi
    ? has
      ? draft.options.filter((value) => value !== option)
      : [...draft.options, option].sort((a, b) => a - b)
    : has
      ? []
      : [option];
  return { ...draft, options };
}

/** Every question has an answer: pi-ask takes an answer to each question or none. */
export const complete = (drafts: readonly Draft[]): boolean =>
  drafts.every((draft) => draft.options.length > 0 || draft.text.trim() !== "");

/** The answer `forms.answer` sends; blank questions are left out, and Pi checks the rest. */
export function toAnswer(drafts: readonly Draft[], note = ""): FormAnswer {
  const answers = drafts.flatMap((draft, questionIndex): FormQuestionAnswer[] => {
    const text = draft.text.trim();
    if (!draft.options.length && !text) return [];
    return [
      {
        questionIndex,
        ...(draft.options.length ? { optionIndexes: [...draft.options] } : {}),
        ...(text ? { text } : {}),
      },
    ];
  });
  return { answers, ...(note.trim() ? { globalNote: note.trim() } : {}) };
}

/** The arguments a reply runs with: the action's own, plus the trimmed text. */
export function replyArgs(action: ActionRef, text: string): Record<string, unknown> {
  return { ...(isRecord(action.args) ? action.args : {}), text: text.trim() };
}
