/**
 * fold.ts — what a session holds: the latest record of each worktree and pull request.
 */
import { isWorktreeRecord, type WorktreeRecord } from "#src/ledger";
import { isPrRecord, type PrRecord } from "#src/prs";

export interface Ledger {
  /** Latest record per worktree path, in creation order. */
  worktrees: Map<string, WorktreeRecord>;
  /** Latest record per pull request key, in first-seen order. */
  prs: Map<string, PrRecord>;
}

/** Fold the data of a session's ledger entries, oldest first; malformed data is skipped. */
export function foldRecords(records: Iterable<unknown>): Ledger {
  const ledger: Ledger = { worktrees: new Map(), prs: new Map() };
  for (const data of records) {
    if (isWorktreeRecord(data)) ledger.worktrees.set(data.path, data);
    else if (isPrRecord(data)) ledger.prs.set(data.key, data);
  }
  return ledger;
}
