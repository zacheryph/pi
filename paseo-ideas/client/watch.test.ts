import { expect, it, vi } from "vitest";
import { keepWatching } from "./watch.ts";
it("reopens ended subscriptions and stops retries/late ready callbacks on dispose", async () => {
  vi.useFakeTimers();
  try {
    const closes: (() => void)[] = [];
    const unsubscribes: ReturnType<typeof vi.fn>[] = [];
    const ready = vi.fn();
    const stop = keepWatching((closed) => {
      closes.push(closed);
      const off = Object.assign(vi.fn(), { ready: Promise.resolve() });
      unsubscribes.push(off);
      return off;
    }, ready);
    await Promise.resolve();
    expect(ready).toHaveBeenCalledTimes(1);
    closes[0]();
    expect(unsubscribes[0]).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ready).toHaveBeenCalledTimes(2);
    closes[1]();
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(closes).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});
