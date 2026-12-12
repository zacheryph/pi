/**
 * The link index as the client holds it: one `work.links` subscription, kept open by
 * `keepWatching` for as long as the plugin runs here (the composer pills and workspace badges
 * need it with no Work screen open). The server sends the whole state each time, so the store
 * only carries it and builds the lookups once per state. Opening it never makes the server read
 * Jira: `work.links` is not a reason to read.
 */
import { linkLookups, NO_LINKS, type LinkLookups, type LinkState } from "../shared/links.ts";
import { keepWatching, type LiveStatus, type LiveTimers, type Subscribe } from "./live.ts";

export interface LinkSnapshot {
  state: LinkState;
  lookups: LinkLookups;
  status: LiveStatus;
}

export interface LinkStore {
  /** The latest snapshot; the same object until something changes. */
  get: () => LinkSnapshot;
  listen: (listener: () => void) => () => void;
  stop(): void;
}

export function createLinkStore(
  subscribe: Subscribe<LinkState>,
  options: { timers?: LiveTimers } = {},
): LinkStore {
  const listeners = new Set<() => void>();
  let snapshot: LinkSnapshot = {
    state: NO_LINKS,
    lookups: linkLookups(NO_LINKS),
    status: "connecting",
  };
  const set = (next: Partial<Omit<LinkSnapshot, "lookups">>) => {
    snapshot = { ...snapshot, ...next };
    if (next.state) snapshot.lookups = linkLookups(next.state);
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch {
        // One reader's failure never stops the others.
      }
    }
  };
  const stop = keepWatching<LinkState>(
    subscribe,
    {
      // Keep the last links while reconnecting: the state that follows replaces them.
      reset: () => undefined,
      event: (state) => set({ state }),
      status: (status) => set({ status }),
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
