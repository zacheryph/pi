/**
 * Every agent's attention, held for as long as the plugin runs in this client: one
 * `attention.watch` subscription (every agent), kept open by `keepWatching`, which the sidebar's
 * count, the Attention screen and each agent's composer pill all read. Plain code with no React;
 * components read it through `useSyncExternalStore`.
 */
import {
  applyAttentionEvent,
  attentionList,
  NO_ENTRIES,
  type AttentionEvent,
  type AttentionList,
  type Entries,
} from "./attention-model.js";
import { keepWatching, type LiveStatus, type LiveTimers, type Subscribe } from "./live.js";

export interface AttentionSnapshot {
  entries: Entries;
  list: AttentionList;
  status: LiveStatus;
  error: Error | undefined;
}

export interface AttentionStore {
  /** The latest snapshot; the same object until something changes. */
  get(): AttentionSnapshot;
  /** Hear each change. Returns the unsubscribe. */
  listen(listener: () => void): () => void;
  /** Stop watching. */
  stop(): void;
}

export function createAttentionStore(
  subscribe: Subscribe<AttentionEvent>,
  options: { timers?: LiveTimers } = {},
): AttentionStore {
  const listeners = new Set<() => void>();
  let snapshot: AttentionSnapshot = {
    entries: NO_ENTRIES,
    list: attentionList(NO_ENTRIES),
    status: "connecting",
    error: undefined,
  };
  const set = (next: Partial<AttentionSnapshot>) => {
    snapshot = { ...snapshot, ...next };
    if (next.entries) snapshot.list = attentionList(next.entries);
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // One reader's failure never stops the others.
      }
    }
  };
  const stop = keepWatching<AttentionEvent>(
    subscribe,
    {
      reset: () => set({ entries: NO_ENTRIES }),
      event: (event) => set({ entries: applyAttentionEvent(snapshot.entries, event) }),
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
