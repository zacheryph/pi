import { describe, expect, it } from "vitest";

import type { JiraState } from "../shared/jira.ts";
import type { LiveSubscription } from "./live.ts";
import { createTicketSource, createTicketStore } from "./tickets.ts";

const state = (message: string): JiraState => ({
  status: { state: "signed-out", message, checkedAt: 1 },
  tickets: [],
});

describe("the ticket store", () => {
  it("carries the latest state the server sent and tells its listeners", async () => {
    let send: ((event: JiraState) => void) | undefined;
    const store = createTicketStore((onEvent) => {
      send = onEvent;
      const handle = (() => undefined) as LiveSubscription;
      Object.defineProperty(handle, "ready", { value: Promise.resolve() });
      return handle;
    });
    expect(store.get().jira).toBeUndefined();
    let heard = 0;
    store.listen(() => (heard += 1));
    send!(state("one"));
    send!(state("two"));
    expect(store.get().jira?.status.message).toBe("two");
    expect(heard).toBe(2);
    await Promise.resolve();
    expect(store.get().status).toBe("live");
    store.stop();
  });
});

describe("the ticket source", () => {
  function fakeSubscribe() {
    const made: Array<{ emit(event: JiraState): void; released: boolean }> = [];
    const subscribe = (onEvent: (event: JiraState) => void) => {
      const entry = { emit: onEvent, released: false };
      const handle = Object.assign(() => void (entry.released = true), {
        ready: Promise.resolve(),
      });
      made.push(entry);
      return handle as LiveSubscription;
    };
    return { made, subscribe };
  }

  it("watches nothing until a surface needs the tickets, and stops when the last one goes", () => {
    const { made, subscribe } = fakeSubscribe();
    const source = createTicketSource(subscribe);
    expect(made).toHaveLength(0);
    expect(source.get().jira).toBeUndefined();
    const first = source.acquire();
    const second = source.acquire();
    expect(made).toHaveLength(1);
    made[0]!.emit(state("hello"));
    expect(source.get().jira?.status.message).toBe("hello");
    first();
    first();
    expect(made[0]!.released).toBe(false);
    second();
    expect(made[0]!.released).toBe(true);
    expect(source.get().jira).toBeUndefined();
  });

  it("tells its listeners about the start, each state and the stop", () => {
    const { made, subscribe } = fakeSubscribe();
    const source = createTicketSource(subscribe);
    let heard = 0;
    source.listen(() => (heard += 1));
    const release = source.acquire();
    made[0]!.emit(state("one"));
    release();
    expect(heard).toBe(3);
  });

  it("starts again for a surface that comes later", () => {
    const { made, subscribe } = fakeSubscribe();
    const source = createTicketSource(subscribe);
    source.acquire()();
    source.acquire();
    expect(made).toHaveLength(2);
    source.stop();
    expect(made[1]!.released).toBe(true);
  });
});
