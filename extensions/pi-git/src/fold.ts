/**
 * fold.ts — rebuild pi-git's state from the session's `git:ledger` entries.
 */

import { customData, readEntries, type EntriesSource } from "#session-state";
import { foldRecords, type Ledger } from "#worktrees/fold";
import { LEDGER_TYPE } from "#worktrees/ledger";
import { isRetirementPolicy, POLICY_TYPE, type RetirementPolicy } from "#worktrees/policy";

export type { Ledger };

/** Fold every entry of the session; entries of other types and malformed data are skipped. */
export function foldLedger(entries: Iterable<unknown>): Ledger {
  return foldRecords(customData(entries, LEDGER_TYPE));
}

/** Fold `ctx`'s whole session, every branch (see the note at the top of pi-worktrees' ledger.ts). */
export function readLedger(ctx: EntriesSource): Ledger {
  return foldRecords(readEntries(ctx, { type: LEDGER_TYPE, scope: "all" }));
}

/** The retirement settings the session last recorded. */
export function readPolicy(ctx: EntriesSource): RetirementPolicy | undefined {
  return readEntries(ctx, { type: POLICY_TYPE, guard: isRetirementPolicy, scope: "all" }).at(-1);
}
