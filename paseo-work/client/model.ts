/**
 * What the Work screen shows, as plain functions with no React: the rows `work.watch` sends,
 * the selection, how a row reads, and the answers a Questions form sends. The look follows
 * Personal Pi's Attention screen (`paseo-pi/client/attention-model.ts`), copied where it fits:
 * plugins cannot import each other.
 */
import {
  sortRows,
  type WorkAction,
  type WorkEvent,
  type WorkOutcome,
  type WorkQuestion,
  type WorkResponse,
  type WorkRow,
} from "../shared/rows.ts";

// ---------------------------------------------------------------------------------------------
// The rows
// ---------------------------------------------------------------------------------------------

export type Rows = ReadonlyMap<string, WorkRow>;
export const NO_ROWS: Rows = new Map();

/** The rows after one `work.watch` event. */
export function applyWorkEvent(rows: Rows, event: WorkEvent): Rows {
  if (event.type === "snapshot") return new Map(event.rows.map((row) => [row.key, row]));
  const next = new Map(rows);
  for (const key of event.remove) next.delete(key);
  for (const row of event.upsert) next.set(row.key, row);
  return next;
}

export interface WorkList {
  /** In list order: blocking first, then by kind, oldest first. */
  rows: readonly WorkRow[];
  /** Rows an agent waits on. */
  blocking: number;
  /** Every other row: errors and what agents owe. */
  other: number;
}

export function workList(rows: Rows): WorkList {
  const sorted = sortRows(rows.values());
  const blocking = sorted.filter((row) => row.blocking).length;
  return { rows: sorted, blocking, other: sorted.length - blocking };
}

/** The sidebar count: every row, or null with none. */
export const countText = (list: Pick<WorkList, "blocking" | "other">): string | null => {
  const total = list.blocking + list.other;
  return total ? String(total) : null;
};

/** `2 waiting · 1 error · 3 owed`, or null with no rows. */
export function summaryText(rows: readonly WorkRow[]): string | null {
  const count = (kinds: readonly WorkRow["kind"][]) =>
    rows.filter((row) => kinds.includes(row.kind)).length;
  const parts: string[] = [];
  const waiting = count(["question", "permission"]);
  const errors = count(["error"]);
  const owed = count(["owed"]);
  if (waiting) parts.push(`${waiting} waiting`);
  if (errors) parts.push(`${errors} error${errors === 1 ? "" : "s"}`);
  if (owed) parts.push(`${owed} owed`);
  return parts.length ? parts.join(" · ") : null;
}

// ---------------------------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------------------------

/**
 * The row selected after the rows changed: the same one while it is there; when it went, the
 * one that took its place (the next, or the last); with none selected, the first when `auto`
 * (a wide screen shows the pane beside the list), else none. A requested row (the screen's
 * `item` param) stays selected while the subscription is still sending.
 */
export function nextSelection(
  before: readonly WorkRow[],
  rows: readonly WorkRow[],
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
  review: "GitPullRequest",
  findings: "ListTodo",
  task: "Pause",
  waiting: "Hourglass",
};

/** A row's Lucide icon. */
export function rowIcon(row: WorkRow): string {
  switch (row.kind) {
    case "question":
      return "MessageCircleQuestion";
    case "permission":
      return "ShieldQuestion";
    case "error":
      return "TriangleAlert";
    case "owed":
      return CATEGORY_ICON[row.category ?? ""] ?? "CircleAlert";
  }
}

const CATEGORY_NAME: Record<string, string> = {
  review: "Review",
  findings: "Findings",
  task: "Task",
};

/** `Question`, `Permission`, `Error`, or an owed item's category, such as `Review`. */
export function kindLabel(row: WorkRow): string {
  switch (row.kind) {
    case "question":
      return "Question";
    case "permission":
      return "Permission";
    case "error":
      return "Error";
    case "owed": {
      const category = row.category ?? "";
      if (!category) return "Owed";
      return CATEGORY_NAME[category] ?? category.charAt(0).toUpperCase() + category.slice(1);
    }
  }
}

/** The row's state as a pill's text. */
export function stateText(row: WorkRow): "Blocking" | "Error" | "Ready" | "Stale" {
  if (row.blocking) return "Blocking";
  if (row.kind === "error") return "Error";
  return row.stale ? "Stale" : "Ready";
}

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

/** `Asked 5m ago`, `Failed 2h ago`, `Raised 1d ago`. */
export function rowMeta(row: WorkRow, now: number): string {
  const verb =
    row.kind === "question" || row.kind === "permission"
      ? "Asked"
      : row.kind === "error"
        ? "Failed"
        : "Raised";
  return `${verb} ${ago(row.since, now)}`;
}

/** A permission row's buttons: its request's own, or plain Allow and Deny. */
export function permissionButtons(
  row: WorkRow,
): readonly (Omit<WorkAction, "id"> & { id?: string })[] {
  if (row.actions?.length) return row.actions;
  return [
    { label: "Allow", behavior: "allow", variant: "primary" },
    { label: "Deny", behavior: "deny" },
  ];
}

/** A refused answer or action as the user reads it; null when it went through. */
export function outcomeText(outcome: WorkOutcome): string | null {
  if (outcome.ok) return null;
  switch (outcome.code) {
    case "gone":
      return "It no longer needs you: it was answered or withdrawn.";
    case "unavailable":
      return "Work isn't connected to Paseo yet. Try again in a moment.";
    case "unsupported":
      return outcome.error;
    default:
      return `Paseo refused: ${outcome.error}`;
  }
}

// ---------------------------------------------------------------------------------------------
// Answering questions
// ---------------------------------------------------------------------------------------------

/** One question's draft: chosen options by index, typed text, and a note. */
export interface Draft {
  options: readonly number[];
  text: string;
  note: string;
}

export const emptyDrafts = (questions: readonly WorkQuestion[]): Draft[] =>
  questions.map(() => ({ options: [], text: "", note: "" }));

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

/** Every question has an answer: a chosen option or typed text. */
export const complete = (drafts: readonly Draft[]): boolean =>
  drafts.length > 0 &&
  drafts.every((draft) => draft.options.length > 0 || draft.text.trim() !== "");

/**
 * One question's answer as Paseo's chat sends it: typed text replaces a single-select choice;
 * a multi-select answer is the chosen labels and then the typed text, joined with `", "`.
 */
export function answerText(question: WorkQuestion, draft: Draft): string {
  const text = draft.text.trim();
  const labels = draft.options
    .map((index) => question.options[index]?.label)
    .filter((label): label is string => label !== undefined);
  if (!question.multiSelect) return text || labels[0] || "";
  return [...labels, ...(text ? [text] : [])].join(", ");
}

/** The `answers` response for the drafts: answers and notes keyed by header, and the note. */
export function toResponse(
  questions: readonly WorkQuestion[],
  drafts: readonly Draft[],
  note = "",
): WorkResponse {
  const answers: Record<string, string> = {};
  const notes: Record<string, string> = {};
  questions.forEach((question, index) => {
    const draft = drafts[index] ?? { options: [], text: "", note: "" };
    const answer = answerText(question, draft);
    if (answer) answers[question.header] = answer;
    if (draft.note.trim()) notes[question.header] = draft.note.trim();
  });
  return {
    type: "answers",
    answers,
    ...(Object.keys(notes).length ? { notes } : {}),
    ...(note.trim() ? { note: note.trim() } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// One agent's rows: the composer pill
// ---------------------------------------------------------------------------------------------

/** The rows one agent has, in list order. */
export const agentRows = (rows: Iterable<WorkRow>, agentId: string): WorkRow[] =>
  sortRows([...rows].filter((row) => row.agentId === agentId));

/** A composer pill's label for one agent: `1 question`, `2 need you`; null when nothing does. */
export function agentPillText(rows: readonly WorkRow[]): string | null {
  if (!rows.length) return null;
  if (rows.every((row) => row.kind === "question"))
    return rows.length === 1 ? "1 question" : `${rows.length} questions`;
  return `${rows.length} need${rows.length === 1 ? "s" : ""} you`;
}

/**
 * The Work screen's params for a tap on the agent's pill: its first row (the list's order puts
 * what blocks the agent first), or none when it has no row.
 */
export const pillParams = (rows: readonly WorkRow[]): { item?: string } =>
  rows[0] ? { item: rows[0].key } : {};

/** What a push opens: the row it names, else its agent, else nothing this plugin knows. */
export function notificationTarget(
  data: Record<string, unknown> | undefined,
): { type: "row"; key: string } | { type: "agent"; agentId: string } | null {
  if (data?.kind === "work" && typeof data.key === "string") return { type: "row", key: data.key };
  if (typeof data?.agentId === "string") return { type: "agent", agentId: data.agentId };
  return null;
}

// ---------------------------------------------------------------------------------------------
// What a row's source lets the pane do
// ---------------------------------------------------------------------------------------------

/** Which controls the pane draws for a row: each follows `row.capabilities`. */
export interface RowControls {
  /** Inline answer: a Questions form or a permission's buttons. */
  answer: boolean;
  /** A reply box. */
  reply: boolean;
  dismiss: boolean;
  /** A button that has the source open the row. */
  open: boolean;
  /** A button that loads more of the row. */
  loadDetail: boolean;
  /**
   * The row's `deepLink` is offered: an owed row whose source cannot both reply and dismiss
   * falls back to the panel that can; any other row offers it when it has one.
   */
  deepLink: boolean;
}

export function rowControls(row: WorkRow): RowControls {
  const has = (capability: WorkRow["capabilities"][number]) =>
    row.capabilities.includes(capability);
  const inline = has("reply") && has("dismiss");
  return {
    answer: has("answer"),
    reply: has("reply"),
    dismiss: has("dismiss"),
    open: has("open"),
    loadDetail: has("loadDetail"),
    deepLink: !!row.deepLink && !!row.workspaceId && (row.kind !== "owed" || !inline),
  };
}

/** The arguments a reply runs with. */
export const replyArgs = (text: string): { text: string } => ({ text: text.trim() });

/** How much of a loaded detail the pane shows. */
export const DETAIL_MAX = 4_000;

/** A `loadDetail` result as the pane shows it: its text, bounded. */
export function detailText(result: unknown): string {
  const text =
    typeof result === "string"
      ? result
      : result === undefined || result === null
        ? ""
        : (JSON.stringify(result, null, 2) ?? "");
  const trimmed = text.trim();
  return trimmed.length <= DETAIL_MAX ? trimmed : `${trimmed.slice(0, DETAIL_MAX - 1)}…`;
}
