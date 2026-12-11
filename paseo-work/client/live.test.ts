import { describe, expect, it } from "vitest";

import { keepWatching, type LiveSubscription, type LiveTimers } from "./live.ts";

/** A fake `client.subscribe`: each call is one subscription the test acknowledges or closes. */
function fakeSubscriptions() {
  const made: Array<{
    emit(event: number): void;
    close(error?: Error): void;
    acknowledge(): void;
    refuse(error: Error): void;
    released: boolean;
  }> = [];
  const subscribe = (onEvent: (event: number) => void, onClosed: (error?: Error) => void) => {
    let acknowledge!: () => void;
    let refuse!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
      acknowledge = resolve;
      refuse = reject;
    });
    const entry = {
      emit: onEvent,
      close: onClosed,
      acknowledge,
      refuse,
      released: false,
    };
    const handle = Object.assign(() => void (entry.released = true), { ready });
    made.push(entry);
    return handle as LiveSubscription;
  };
  return { made, subscribe };
}

function fakeTimers() {
  const pending = new Map<number, { callback: () => void; ms: number }>();
  let next = 0;
  const timers: LiveTimers = {
    setTimeout(callback, ms) {
      pending.set(++next, { callback, ms });
      return next;
    },
    clearTimeout: (handle) => void pending.delete(handle as number),
  };
  return {
    timers,
    pending,
    fire() {
      const [[id, timer]] = [...pending];
      pending.delete(id);
      timer.callback();
      return timer.ms;
    },
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("keepWatching", () => {
  it("ignores an old ready rejection after a replacement is already live", async () => {
    const { made, subscribe } = fakeSubscriptions();
    const clock = fakeTimers();
    const statuses: string[] = [];
    const heard: number[] = [];
    const stop = keepWatching(
      subscribe,
      {
        reset: () => undefined,
        event: (event) => heard.push(event),
        status: (status) => statuses.push(status),
      },
      { timers: clock.timers },
    );
    made[0]!.close();
    clock.fire();
    made[1]!.acknowledge();
    await tick();
    made[0]!.refuse(new Error("old subscription failed"));
    await tick();
    expect(made[1]!.released).toBe(false);
    expect(clock.pending.size).toBe(0);
    expect(statuses.at(-1)).toBe("live");
    made[1]!.emit(7);
    expect(heard).toEqual([7]);
    stop();
    expect(made[1]!.released).toBe(true);
  });

  it("releases a subscription that closes before its handle is returned", async () => {
    const clock = fakeTimers();
    let released = 0;
    const statuses: string[] = [];
    const stop = keepWatching<number>(
      (_event, close) => {
        close();
        return Object.assign(
          () => {
            released += 1;
          },
          {
            ready: Promise.reject(new Error("closed during subscribe")),
          },
        );
      },
      {
        reset: () => undefined,
        event: () => undefined,
        status: (status) => statuses.push(status),
      },
      { timers: clock.timers },
    );
    await tick();
    expect(released).toBe(1);
    expect(statuses).toEqual(["connecting", "stale"]);
    expect(clock.pending.size).toBe(1);
    stop();
    expect(clock.pending.size).toBe(0);
  });

  it("folds events, and starts over from nothing when Paseo closes the subscription", async () => {
    const { made, subscribe } = fakeSubscriptions();
    const clock = fakeTimers();
    const log: string[] = [];
    let sum = 0;
    const stop = keepWatching<number>(
      subscribe,
      {
        reset: () => {
          sum = 0;
          log.push("reset");
        },
        event: (event) => void (sum += event),
        status: (status, error) => log.push(error ? `${status}: ${error.message}` : status),
      },
      { timers: clock.timers, retryMs: [10, 20] },
    );
    made[0]!.acknowledge();
    await tick();
    made[0]!.emit(2);
    made[0]!.emit(3);
    expect(sum).toBe(5);
    // A plugin reload: stale, the last state kept, and a new subscription after a while.
    made[0]!.close(new Error("plugin stopped"));
    made[0]!.emit(100);
    expect(sum).toBe(5);
    expect(clock.fire()).toBe(10);
    expect(sum).toBe(0);
    // It fails again: the wait grows; then it holds, and the wait starts over.
    made[1]!.refuse(new Error("not yet"));
    await tick();
    expect(made[1]!.released).toBe(true);
    expect(clock.fire()).toBe(20);
    made[2]!.acknowledge();
    await tick();
    made[2]!.emit(7);
    expect(sum).toBe(7);
    made[2]!.close();
    expect(clock.fire()).toBe(10);
    expect(log).toEqual([
      "reset",
      "connecting",
      "live",
      "stale: plugin stopped",
      "reset",
      "connecting",
      "stale: not yet",
      "reset",
      "connecting",
      "live",
      "stale",
      "reset",
      "connecting",
    ]);
    // Stopping releases the subscription, and nothing is heard after.
    stop();
    expect(made[3]!.released).toBe(true);
    made[3]!.emit(1);
    made[3]!.close();
    expect(sum).toBe(0);
    expect(clock.pending.size).toBe(0);
  });

  it("stops a retry that is waiting, and survives a subscribe that throws", () => {
    const clock = fakeTimers();
    const statuses: string[] = [];
    let calls = 0;
    const stop = keepWatching<number>(
      () => {
        calls += 1;
        throw new Error("Plugin has stopped");
      },
      { reset: () => undefined, event: () => undefined, status: (s) => statuses.push(s) },
      { timers: clock.timers },
    );
    expect(statuses).toEqual(["connecting", "stale"]);
    expect(clock.pending.size).toBe(1);
    stop();
    expect(clock.pending.size).toBe(0);
    expect(calls).toBe(1);
  });
});
