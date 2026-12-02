import type { ActionBus } from "pi-surface/actions";

import type { ViewTimers } from "../views.js";

/** A session bus like Pi's `pi.events`: listeners per channel, called in order. */
export function testBus(): ActionBus {
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  return {
    emit(channel, data) {
      for (const listener of [...(listeners.get(channel) ?? [])]) listener(data);
    },
    on(channel, listener) {
      const set = listeners.get(channel) ?? new Set();
      listeners.set(channel, set);
      set.add(listener);
      return () => set.delete(listener);
    },
  };
}

/** Timers that run only when the test moves the clock. */
export function manualTimers(): ViewTimers & { advance(ms: number): void; pending(): number } {
  let now = 0;
  let nextId = 0;
  const due = new Map<number, { at: number; callback: () => void }>();
  return {
    setTimeout(callback, ms) {
      nextId += 1;
      due.set(nextId, { at: now + ms, callback });
      return nextId;
    },
    clearTimeout(handle) {
      due.delete(handle as number);
    },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const [id, next] = [...due.entries()].sort((a, b) => a[1].at - b[1].at)[0] ?? [];
        if (id === undefined || !next || next.at > end) break;
        due.delete(id);
        now = next.at;
        next.callback();
      }
      now = end;
    },
    pending: () => due.size,
  };
}
