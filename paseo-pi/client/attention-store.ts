/**
 * One agent's attention, held while its Attention panel is open: one `attention.agent`
 * subscription, kept open by `keepWatching`. Plain code with no React; the panel reads it
 * through `useSyncExternalStore`.
 */
import {
  applyAttentionEvent,
  NO_ENTRIES,
  type AttentionEvent,
  type Entries,
} from "./attention-model.js";
import { keepWatching, type LiveStatus, type LiveTimers, type Subscribe } from "./live.js";

export interface AttentionSnapshot {
  entries: Entries;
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
    status: "connecting",
    error: undefined,
  };
  const set = (next: Partial<AttentionSnapshot>) => {
    snapshot = { ...snapshot, ...next };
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
