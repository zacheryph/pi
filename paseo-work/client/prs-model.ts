/**
 * The Pull requests section's state filter, as plain functions with no React. Draft, Open and
 * Merged are toggles that can be on together (a pull request has exactly one state, so they
 * never overlap); `work.watch` sends every listed pull request and the client keeps the ones
 * whose state is on, so a toggle never asks the server for anything.
 *
 * The status groups (failing, changes requested, conflicting, ready, waiting, draft) are made
 * from what the filter keeps: a draft with failing checks is a draft for the filter and in the
 * Failing group of the list.
 */
import { DEFAULT_PR_STATES } from "../shared/pr-view.ts";
import { PR_STATES, type PrState, type WorkRow } from "../shared/rows.ts";

export interface PrStateFilter {
  id: PrState;
  label: string;
}

/** The chips, in the order they are shown. */
export const PR_STATE_FILTERS: readonly PrStateFilter[] = [
  { id: "draft", label: "Draft" },
  { id: "open", label: "Open" },
  { id: "merged", label: "Merged" },
];

/** A value read from storage as the states on, in chip order; the default for anything else. */
export function asPrStates(value: unknown): readonly PrState[] {
  if (!Array.isArray(value)) return DEFAULT_PR_STATES;
  return PR_STATES.filter((state) => value.includes(state));
}

/** The states after one is switched: on becomes off, off becomes on. */
export function togglePrState(states: readonly PrState[], state: PrState): readonly PrState[] {
  return PR_STATES.filter((each) =>
    each === state ? !states.includes(each) : states.includes(each),
  );
}

/** The states with this one on (unchanged when it already is). */
export const withPrState = (states: readonly PrState[], state: PrState): readonly PrState[] =>
  states.includes(state)
    ? states
    : PR_STATES.filter((each) => each === state || states.includes(each));

/** How many pull requests each state has, whatever is switched on. */
export function prStateCounts(rows: Iterable<WorkRow>): Record<PrState, number> {
  const counts: Record<PrState, number> = { draft: 0, open: 0, merged: 0 };
  for (const row of rows) if (row.pr) counts[row.pr.state] += 1;
  return counts;
}

/**
 * Whether the filter hides this row. Never a pull request that carries a review request: the
 * request is folded into the row (`foldedKeys`) and hidden from the needs list, yet it counts in
 * the sidebar. Hiding the row too would leave a count with nothing to open, so the row stays
 * listed whatever its state, and the count, the needs rows and the visible rows agree.
 */
export const hiddenByFilter = (row: WorkRow, states: readonly PrState[]): boolean =>
  !!row.pr && !row.pr.reviews.length && !states.includes(row.pr.state);

/** The rows with every pull request the filter hides taken out; other rows stay. */
export function filterPrRows(rows: readonly WorkRow[], states: readonly PrState[]): WorkRow[] {
  return rows.filter((row) => !hiddenByFilter(row, states));
}

/**
 * The states to list when Work is opened at `key`: the ones on, plus the pull request's own
 * when the filter would hide it; null when nothing needs to change. Applied to this view only,
 * never saved, so opening one merged pull request does not leave Merged on for good.
 */
export function statesForRow(
  rows: ReadonlyMap<string, WorkRow>,
  key: string | null,
  states: readonly PrState[],
): readonly PrState[] | null {
  const row = key === null ? undefined : rows.get(key);
  return row?.pr && hiddenByFilter(row, states) ? withPrState(states, row.pr.state) : null;
}

/**
 * A pull request listed only because a review request is folded into it: its own state's chip is
 * off, so the row would be hidden if it carried none. The list marks it, so a row that is there
 * with its chip off says why.
 */
export const keptByReview = (row: WorkRow, states: readonly PrState[]): boolean =>
  !!row.pr && row.pr.reviews.length > 0 && !states.includes(row.pr.state);

/** What the list says on a row kept by a review request. */
export const KEPT_BY_REVIEW = "Listed for its review request";

/**
 * Saves the chosen states one at a time, newest wins. A save is made against a revision, and a
 * second one made before the first has come back would use the same, stale revision and be
 * refused: so a choice made while a save runs waits for it, then is saved against the revision
 * that save produced (`revision()` is read after `turn()`, which lets the new one arrive). A
 * refused save is tried once more against the newest revision.
 */
export function createSaveQueue<Value>(options: {
  save(value: Value): Promise<boolean>;
  /** Wait for the revision a finished save produced to be known. */
  turn(): Promise<void>;
}) {
  let waiting: { value: Value } | null = null;
  let running = false;
  const drain = async () => {
    if (running) return;
    running = true;
    try {
      while (waiting) {
        const { value } = waiting;
        waiting = null;
        let saved = await options.save(value);
        await options.turn();
        if (!saved && waiting === null) {
          saved = await options.save(value);
          await options.turn();
        }
      }
    } finally {
      running = false;
    }
  };
  return {
    request(value: Value) {
      waiting = { value };
      return drain();
    },
  };
}

/** Shown under the chips when there are pull requests but none in the states that are on. */
export const prFilterEmpty = (states: readonly PrState[]): string =>
  states.length
    ? "No pull requests in the chosen states."
    : "Choose a state to list pull requests.";
