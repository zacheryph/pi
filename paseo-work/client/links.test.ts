import { describe, expect, it } from "vitest";

import type { LinkState } from "../shared/links.ts";
import { createLinkStore } from "./links.ts";
import type { LiveSubscription, LiveTimers } from "./live.ts";

const state: LinkState = {
  agents: [
    { id: "a", workspaceId: "w1", title: "Fix", status: "running", key: "WRK-3", via: "metadata" },
  ],
  prs: [
    {
      workspaceId: "w1",
      workspaceIds: ["w1"],
      state: "open",
      number: 7,
      url: "https://x/pull/7",
      title: "Fix",
      keys: ["WRK-3"],
    },
  ],
  workspaces: [{ id: "w1", keys: ["WRK-3"] }],
};

function harness() {
  const opened: Array<{ onEvent: (event: LinkState) => void; onClosed: (error?: Error) => void }> =
    [];
  const timers: LiveTimers = { setTimeout: () => 1, clearTimeout: () => undefined };
  const store = createLinkStore(
    (onEvent, onClosed) => {
      opened.push({ onEvent, onClosed });
      const handle = (() => undefined) as LiveSubscription;
      Object.defineProperty(handle, "ready", { value: Promise.resolve() });
      return handle;
    },
    { timers },
  );
  return { store, opened };
}

describe("the link store", () => {
  it("starts with no links and looks things up in every direction once the state arrives", () => {
    const { store, opened } = harness();
    expect(store.get().lookups.agentsOf("WRK-3")).toEqual([]);
    const heard: number[] = [];
    store.listen(() => heard.push(1));
    opened[0]!.onEvent(state);
    const { lookups } = store.get();
    expect(lookups.agentsOf("WRK-3").map((agent) => agent.id)).toEqual(["a"]);
    expect(lookups.prsOf("WRK-3").map((pr) => pr.number)).toEqual([7]);
    expect(lookups.ticketOfAgent("a")?.key).toBe("WRK-3");
    expect(lookups.keysOfPr("w1")).toEqual(["WRK-3"]);
    expect(lookups.keysOfWorkspace("w1")).toEqual(["WRK-3"]);
    expect(heard.length).toBeGreaterThan(0);
  });

  it("keeps the last links while reconnecting and says so", () => {
    const { store, opened } = harness();
    opened[0]!.onEvent(state);
    opened[0]!.onClosed(new Error("gone"));
    expect(store.get().status).toBe("stale");
    expect(store.get().state).toBe(state);
  });

  it("stops listening and watching", () => {
    const { store, opened } = harness();
    const heard: number[] = [];
    store.listen(() => heard.push(1));
    store.stop();
    opened[0]!.onEvent(state);
    expect(heard).toEqual([]);
  });
});
