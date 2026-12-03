import { describe, expect, it } from "vitest";

import type { AttentionEvent } from "./attention-model.js";
import { createAttentionStore } from "./attention-store.js";
import type { LiveSubscription } from "./live.js";

const task = (agentId: string): AttentionEvent => ({
  type: "agent",
  agentId,
  state: "saved",
  running: false,
  sessionId: null,
  views: [
    {
      id: "todo.attention",
      kind: "attention",
      title: "Tasks",
      model: {
        items: [{ id: "t", category: "task", title: "T", state: "ready", since: 1 }],
        total: 1,
      },
    },
  ],
});

describe("the attention store", () => {
  it("keeps every agent's rows from attention.watch, and starts over after a close", async () => {
    const subscriptions: Array<{ emit(event: AttentionEvent): void; close(): void }> = [];
    const retries: Array<() => void> = [];
    const store = createAttentionStore(
      (onEvent, onClosed) => {
        subscriptions.push({ emit: onEvent, close: () => onClosed() });
        return Object.assign(() => undefined, { ready: Promise.resolve() }) as LiveSubscription;
      },
      {
        timers: {
          setTimeout: (callback) => retries.push(callback),
          clearTimeout: () => undefined,
        },
      },
    );
    let heard = 0;
    store.listen(() => (heard += 1));
    subscriptions[0]!.emit(task("a1"));
    subscriptions[0]!.emit(task("a2"));
    await Promise.resolve();
    expect(store.get().status).toBe("live");
    expect(store.get().list.rows.map(({ key }) => key)).toEqual([
      "a1/todo.attention/t",
      "a2/todo.attention/t",
    ]);
    const before = store.get();
    expect(store.get()).toBe(before);
    subscriptions[0]!.emit({ type: "removed", agentId: "a1" });
    expect(store.get().list.owed).toBe(1);
    // The plugin reloads: stale, then a new subscription that sends everything again.
    subscriptions[0]!.close();
    expect(store.get().status).toBe("stale");
    expect(store.get().list.owed).toBe(1);
    retries.shift()!();
    expect(store.get().list.owed).toBe(0);
    subscriptions[1]!.emit(task("a3"));
    expect(store.get().list.rows.map(({ agentId }) => agentId)).toEqual(["a3"]);
    expect(heard).toBeGreaterThan(5);
    store.stop();
  });
});
