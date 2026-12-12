import { describe, expect, it } from "vitest";

import { agentList, type AttentionEvent } from "./attention-model.js";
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
  it("keeps the agent's entry from attention.agent, and starts over after a close", async () => {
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
    const rows = (agentId: string) => agentList(store.get().entries, agentId).rows.length;
    expect([rows("a1"), rows("a2")]).toEqual([1, 1]);
    const before = store.get();
    expect(store.get()).toBe(before);
    subscriptions[0]!.emit({ type: "removed", agentId: "a1" });
    expect([rows("a1"), rows("a2")]).toEqual([0, 1]);
    // The plugin reloads: stale, then a new subscription that sends everything again.
    subscriptions[0]!.close();
    expect(store.get().status).toBe("stale");
    expect(rows("a2")).toBe(1);
    retries.shift()!();
    expect(rows("a2")).toBe(0);
    subscriptions[1]!.emit(task("a3"));
    expect(rows("a3")).toBe(1);
    expect(heard).toBeGreaterThan(5);
    store.stop();
  });
});
