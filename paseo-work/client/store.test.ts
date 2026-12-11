import { describe, expect, it } from "vitest";

import type { WorkEvent, WorkRow } from "../shared/rows.ts";
import type { LiveSubscription, LiveTimers } from "./live.ts";
import { createWorkStore } from "./store.ts";

const row = (key: string, blocking = true): WorkRow => ({
  key,
  agentId: "a",
  workspaceId: "ws",
  source: "paseo",
  kind: blocking ? "question" : "owed",
  title: key,
  since: 1,
  blocking,
  capabilities: [],
});

function harness() {
  const opened: Array<{ onEvent: (event: WorkEvent) => void; onClosed: (error?: Error) => void }> =
    [];
  const pending: Array<() => void> = [];
  const timers: LiveTimers = {
    setTimeout: (callback) => {
      pending.push(callback);
      return pending.length;
    },
    clearTimeout: () => undefined,
  };
  const store = createWorkStore(
    (onEvent, onClosed) => {
      opened.push({ onEvent, onClosed });
      const handle = (() => undefined) as LiveSubscription;
      Object.defineProperty(handle, "ready", { value: Promise.resolve() });
      return handle;
    },
    { timers },
  );
  return { store, opened, pending };
}

describe("the Work store", () => {
  it("holds the rows work.watch sends, and counts the blocking ones", async () => {
    const { store, opened } = harness();
    const heard: number[] = [];
    store.listen(() => heard.push(store.get().list.rows.length));
    opened[0]!.onEvent({ type: "snapshot", rows: [row("q"), row("o", false)] });
    expect(store.get().list.blocking).toBe(1);
    opened[0]!.onEvent({ type: "changed", upsert: [], remove: ["q"] });
    expect(store.get().list.rows.map((each) => each.key)).toEqual(["o"]);
    expect(store.get().list.blocking).toBe(0);
    await Promise.resolve();
    expect(store.get().status).toBe("live");
    expect(heard).toContain(2);
    store.stop();
  });

  it("keeps the last rows while it reconnects, until the next snapshot replaces them", () => {
    const { store, opened, pending } = harness();
    opened[0]!.onEvent({ type: "snapshot", rows: [row("q")] });
    opened[0]!.onClosed(new Error("reload"));
    expect(store.get().status).toBe("stale");
    expect(store.get().list.rows).toHaveLength(1);
    pending.shift()!();
    expect(opened).toHaveLength(2);
    opened[1]!.onEvent({ type: "snapshot", rows: [] });
    expect(store.get().list.rows).toEqual([]);
    store.stop();
  });
});
