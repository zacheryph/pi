/**
 * Every row, held for as long as the plugin runs in this client: one `work.watch`
 * subscription, kept open by `keepWatching`, which the sidebar's count and the Work screen
 * read. Plain code with no React; components read it through `useSyncExternalStore`.
 */
import type { WorkEvent } from "../shared/rows.ts";
import { keepWatching, type LiveStatus, type LiveTimers, type Subscribe } from "./live.ts";
import { applyWorkEvent, NO_ROWS, workList, type Rows, type WorkList } from "./model.ts";

export interface WorkSnapshot {
  rows: Rows;
  list: WorkList;
  status: LiveStatus;
  error: Error | undefined;
}

export interface WorkStore {
  /** The latest snapshot; the same object until something changes. */
  get: () => WorkSnapshot;
  /** Hear each change. Returns the unsubscribe. */
  listen: (listener: () => void) => () => void;
  /** Stop watching. */
  stop(): void;
}

export function createWorkStore(
  subscribe: Subscribe<WorkEvent>,
  options: { timers?: LiveTimers } = {},
): WorkStore {
  const listeners = new Set<() => void>();
  let snapshot: WorkSnapshot = {
    rows: NO_ROWS,
    list: workList(NO_ROWS),
    status: "connecting",
    error: undefined,
  };
  const set = (next: Partial<WorkSnapshot>) => {
    snapshot = { ...snapshot, ...next };
    if (next.rows) snapshot.list = workList(next.rows);
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch {
        // One reader's failure never stops the others.
      }
    }
  };
  const stop = keepWatching<WorkEvent>(
    subscribe,
    {
      // Keep the last rows while reconnecting: the snapshot that follows replaces them.
      reset: () => undefined,
      event: (event) => set({ rows: applyWorkEvent(snapshot.rows, event) }),
      status: (status, error) => set({ status, error }),
    },
    options,
  );
  return {
    get: () => snapshot,
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stop() {
      stop();
      listeners.clear();
    },
  };
}
