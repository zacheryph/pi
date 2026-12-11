/**
 * An attention source: one producer of Work's rows, and the only code that acts on them. The
 * hub merges every source's rows and routes `work.answer` and `work.run` to the source that
 * owns the row.
 *
 * Two sources read Paseo's own channels today: `paseoNativeSource` (pending permission
 * requests and agent errors, for every provider) and `piMetadataSource` (what a Personal Pi
 * agent owes, from its `pi.attention` metadata). A source that can do more for a row, such as
 * replying to an owed item inline over another transport, declares the capability and
 * implements it; the screen stays the same.
 */
import type { WorkCapability, WorkOutcome, WorkResponse, WorkRow } from "../../shared/rows.ts";

export interface AttentionSource {
  /** The `source` of every row it produces. */
  readonly id: string;
  /** What it can do with its rows; each row says which of these apply to it. */
  readonly capabilities: readonly WorkCapability[];
  /**
   * Hear the source's rows: every row it has now, at once, and again each time they change.
   * Returns the unsubscribe.
   */
  watch(listener: (rows: readonly WorkRow[]) => void): () => void;
  /** Answer a row; only a source that declares `answer` implements it. */
  answer?(row: WorkRow, response: WorkResponse): Promise<WorkOutcome>;
  /** Run one of its actions on a row (`reply`, `dismiss`, `open`, `loadDetail`). */
  run?(row: WorkRow, action: string, args: unknown): Promise<WorkOutcome>;
}

/** A refusal, as `work.answer` and `work.run` report it. */
export const refused = (code: string, error: string): WorkOutcome => ({ ok: false, code, error });

export const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
