/**
 * What a session owes the user, read from its pi-surface views as the channel carries them
 * (`ChannelView`), by the same rule as pi-surface's `attentionRows`, which this file cannot
 * import (Paseo compiles `shared/` for the server and the client with no repository packages):
 *
 * - **blocking**: each open questionnaire in a `form` view, or, with none, a `session` view
 *   whose status is `waiting` (a dialog);
 * - **owed**: each item an `attention` view counts, `max(total, items.length)`.
 *
 * A view that arrived with an `error` holds nothing anyone can read, so it counts for neither.
 * `shared/attention.test.ts` checks the rule against `attentionRows` itself.
 */
import type { ChannelView, JsonValue } from "./channel-protocol.js";

/** What one session's views say it owes. */
export interface Owed {
  /** Open questionnaires, or 1 for a session waiting on a dialog with no questionnaire. */
  blocking: number;
  /** Items attention views count, those they list and those beyond (`total`). */
  owed: number;
}

/** The view kinds that say what a session owes: `form`, `attention` and `session`. */
export const ATTENTION_KINDS: readonly string[] = ["form", "attention", "session"];

type JsonObject = { [key: string]: JsonValue };

const record = (value: JsonValue | undefined): JsonObject | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;

const count = (value: JsonValue | undefined): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

/** What the views owe: blocking rows and owed items, as `attentionRows` counts them. */
export function owedIn(views: readonly ChannelView[]): Owed {
  let questionnaires = 0;
  let waiting = false;
  let owed = 0;
  for (const view of views) {
    if (view.error !== undefined) continue;
    const model = record(view.model);
    if (!model) continue;
    if (view.kind === "form") {
      if (Array.isArray(model.questionnaires)) questionnaires += model.questionnaires.length;
    } else if (view.kind === "session") {
      if (record(model.status)?.kind === "waiting") waiting = true;
    } else if (view.kind === "attention") {
      const items = Array.isArray(model.items) ? model.items.length : 0;
      owed += Math.max(count(model.total), items);
    }
  }
  return { blocking: questionnaires > 0 ? questionnaires : waiting ? 1 : 0, owed };
}

/** Whether the views owe anything: a blocking row or an owed item. */
export const owesAnything = (views: readonly ChannelView[]): boolean => {
  const { blocking, owed } = owedIn(views);
  return blocking > 0 || owed > 0;
};
