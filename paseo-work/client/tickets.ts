/**
 * My Jira tickets and their status, as the server last sent them: one `work.tickets`
 * subscription, kept open by `keepWatching`. Each event is the whole state, so the store only
 * carries it; the Tickets section (step 10) filters it by each entry's `scopes`. Not started
 * until a surface needs the tickets: a watching client is what makes the server read Jira.
 */
import type { JiraState } from "../shared/jira.ts";
import { keepWatching, type LiveStatus, type LiveTimers, type Subscribe } from "./live.ts";

export interface TicketSnapshot {
  /** Absent until the server has sent its first state. */
  jira: JiraState | undefined;
  status: LiveStatus;
  error: Error | undefined;
}

export interface TicketStore {
  get: () => TicketSnapshot;
  listen: (listener: () => void) => () => void;
  stop(): void;
}

export function createTicketStore(
  subscribe: Subscribe<JiraState>,
  options: { timers?: LiveTimers } = {},
): TicketStore {
  const listeners = new Set<() => void>();
  let snapshot: TicketSnapshot = { jira: undefined, status: "connecting", error: undefined };
  const set = (next: Partial<TicketSnapshot>) => {
    snapshot = { ...snapshot, ...next };
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch {
        // One reader's failure never stops the others.
      }
    }
  };
  const stop = keepWatching<JiraState>(
    subscribe,
    {
      // Keep the last tickets while reconnecting: the first state that follows replaces them.
      reset: () => undefined,
      event: (jira) => set({ jira }),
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

export interface TicketSource {
  get: () => TicketSnapshot;
  listen: (listener: () => void) => () => void;
  /** A surface needs the tickets: starts watching (the first time). Returns the release. */
  acquire(): () => void;
  /** Stop watching whatever the holders do: the plugin is closing. */
  stop(): void;
}

const NOT_STARTED: TicketSnapshot = { jira: undefined, status: "connecting", error: undefined };

/**
 * The ticket store, started when the first surface acquires it and stopped when the last lets
 * go: while no Work screen is open on this client, nothing watches `work.tickets`, so the server
 * reads Jira for nobody. What a later surface sees first is "loading", then the server's state.
 */
export function createTicketSource(
  subscribe: Subscribe<JiraState>,
  options: { timers?: LiveTimers } = {},
): TicketSource {
  const listeners = new Set<() => void>();
  let store: TicketStore | undefined;
  let unlisten: (() => void) | undefined;
  let holders = 0;
  const notify = () => {
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch {
        // One reader's failure never stops the others.
      }
    }
  };
  const close = () => {
    unlisten?.();
    store?.stop();
    unlisten = undefined;
    store = undefined;
    notify();
  };
  return {
    get: () => store?.get() ?? NOT_STARTED,
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    acquire() {
      holders += 1;
      if (!store) {
        store = createTicketStore(subscribe, options);
        unlisten = store.listen(notify);
        notify();
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holders -= 1;
        if (holders === 0) close();
      };
    },
    stop() {
      holders = 0;
      close();
      listeners.clear();
    },
  };
}
