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
