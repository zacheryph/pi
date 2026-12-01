// What an Attention row offers and how it reads: pure rules over `ThreadAttentionRow`,
// shared by every part of the Attention UI that shows a row.
import type { SurfaceRequest, ThreadAttentionRow } from "../contract.ts";
import { ago } from "./format.ts";

/** What the Attention UI asks its host to do with a row. */
export interface AttentionActions {
  /** Opens the row's thread, where a blocking row is answered. */
  onThread(row: ThreadAttentionRow): void;
  onOpenUrl(url: string): void;
  /** Resolves `true` when the dismissal waits for the thread's Pi to come back. */
  onDismiss(row: ThreadAttentionRow): Promise<boolean>;
  /** Sends the user's reply to the row's `reply` action; rejects with why it was refused. */
  onReply(row: ThreadAttentionRow, text: string): Promise<void>;
  /** Runs an action on the row's session (a questionnaire's `submit` or `cancel`); rejects with why it was refused. */
  onRequest(row: ThreadAttentionRow, request: SurfaceRequest): Promise<unknown>;
}

/** A category's icon; one the plugin does not know gets a generic one. */
const CATEGORY_ICON: Record<string, string> = {
  question: "MessageQuestion",
  waiting: "Info",
  review: "GitPullRequest",
  findings: "ListTodo",
  task: "Pause",
};
export const categoryIcon = (category: string) => CATEGORY_ICON[category] ?? "AlertCircle";

/** A category's noun, singular and plural: `review` → `review`, `reviews`. */
const CATEGORY_NAME: Record<string, [string, string]> = {
  review: ["review", "reviews"],
  findings: ["finding", "findings"],
  question: ["question", "questions"],
  waiting: ["dialog", "dialogs"],
  task: ["task", "tasks"],
};

/** The nouns for a category the plugin knows; `undefined` for any other. */
export const categoryName = (category: string): readonly [string, string] | undefined =>
  CATEGORY_NAME[category];

/** `review` with 2 → `reviews`; a category the plugin does not know names itself. */
export function categoryLabel(category: string, count: number): string {
  const [one, many] = CATEGORY_NAME[category] ?? [category, category];
  return count === 1 ? one : many;
}

/** `1 review`, `2 reviews`, or `3 need you` when the owed rows are of mixed kinds. */
export function owedText(rows: readonly ThreadAttentionRow[]): string | undefined {
  const owed = rows.filter((row) => row.kind === "owed");
  if (!owed.length) return undefined;
  const [category, ...others] = new Set(owed.map((row) => row.category));
  return !others.length && categoryName(category!)
    ? `${owed.length} ${categoryLabel(category!, owed.length)}`
    : `${owed.length} need you`;
}

/**
 * Whether the user can reply from the page: an owed row with a `reply` action
 * whose Pi runs. A saved row never has one, since settling drops it.
 */
export const canReply = (row: ThreadAttentionRow): boolean =>
  row.kind !== "blocking" &&
  !!row.reply &&
  row.connected &&
  (row.source === "live" || row.source === "fixture");

/**
 * Whether the user can answer a blocking row's questions from the page: its Pi
 * runs and is connected. A saved or reconnecting row shows them read-only.
 */
export const canAnswer = (row: ThreadAttentionRow): boolean =>
  row.kind === "blocking" && row.connected && (row.source === "live" || row.source === "fixture");

/**
 * Whether the pane can load the row's detail: it has a `loadDetail` action and
 * its Pi runs and is connected. A saved row never has one, since settling drops
 * it, and a reconnecting one has nothing to ask yet.
 */
export const canLoadDetail = (row: ThreadAttentionRow): boolean =>
  !!row.loadDetail && row.connected && (row.source === "live" || row.source === "fixture");

/** A loaded detail's identity: the row in its thread at its revision, so a new revision loads again. */
export const detailKey = (row: Pick<ThreadAttentionRow, "threadId" | "key" | "rev">): string =>
  JSON.stringify([row.threadId, row.key, row.rev ?? null]);

/**
 * Whether the user can dismiss the row: an owed row with a `dismiss` action, or
 * a saved one, which lost its action with Pi and queues for when Pi is back.
 */
export const canDismiss = (row: ThreadAttentionRow): boolean =>
  row.kind !== "blocking" && (!!row.dismiss || row.source === "saved");

/** `Raised 6m ago · reconnecting`: when the row started needing the user, and its Pi's state. */
export function meta(row: ThreadAttentionRow, now: number): string {
  const parts: string[] = [];
  if (row.since !== undefined)
    parts.push(`${row.kind === "blocking" ? "Asked" : "Raised"} ${ago(row.since, now)}`);
  if (row.source === "saved") parts.push("Pi stopped, no updates since");
  else if (!row.connected) parts.push("reconnecting");
  else if (row.source === "fixture") parts.push("fixture");
  return parts.join(" · ");
}
