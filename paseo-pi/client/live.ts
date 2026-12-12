/**
 * Keeping a plugin subscription open for as long as a surface needs it. Paseo closes a
 * subscription when the plugin's handler ends, the plugin stops or reloads, or an event fails
 * validation (`onClosed`), and does not subscribe again by itself; `keepWatching` does, after a
 * short wait that grows while it keeps failing, and says what is going on:
 *
 * - `connecting`: subscribed, not yet acknowledged;
 * - `live`: acknowledged: events arrive as things change;
 * - `stale`: closed; what the surface shows is the last it heard, until the next subscription.
 *
 * Every subscription this file serves (`views.watch`, `attention.agent`) starts by sending the
 * whole state, so `reset` runs before each one and the surface builds its state again from the
 * events. Plain functions with no React, so tests run them directly; `useLive` in `live-hook.ts`
 * wraps them for a component.
 */

export type LiveStatus = "connecting" | "live" | "stale";

/** What `PluginClientContext.subscribe` returns, as far as this reads it. */
export interface LiveSubscription {
  (): void;
  readonly ready: Promise<void>;
}

/** Subscribe once: deliver events to `onEvent`, and call `onClosed` when Paseo closes it. */
export type Subscribe<Event> = (
  onEvent: (event: Event) => void,
  onClosed: (error?: Error) => void,
) => LiveSubscription;

export interface LiveHandlers<Event> {
  /** A subscription starts: forget what earlier ones sent. */
  reset(): void;
  event(event: Event): void;
  status(status: LiveStatus, error?: Error): void;
}

/** The timer functions this uses; tests pass fakes. */
export interface LiveTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const globalTimers: LiveTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** How long to wait before subscribing again, by how many tries in a row have failed. */
export const RETRY_MS: readonly number[] = [1_000, 2_000, 5_000, 10_000];

const asError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)));

/** Hold a subscription open, subscribing again whenever it closes. Returns the stop. */
export function keepWatching<Event>(
  subscribe: Subscribe<Event>,
  handlers: LiveHandlers<Event>,
  options: { timers?: LiveTimers; retryMs?: readonly number[] } = {},
): () => void {
  const timers = options.timers ?? globalTimers;
  const retryMs = options.retryMs ?? RETRY_MS;
  let stopped = false;
  let failures = 0;
  let current: LiveSubscription | undefined;
  let timer: unknown;
  let generation = 0;

  const start = () => {
    timer = undefined;
    if (stopped) return;
    const mine = ++generation;
    const active = () => !stopped && mine === generation;
    let closed = false;
    const close = (error?: Error) => {
      if (closed || !active()) return;
      closed = true;
      current = undefined;
      handlers.status("stale", error);
      const wait = retryMs[Math.min(failures, retryMs.length - 1)] ?? 1_000;
      failures += 1;
      timer = timers.setTimeout(start, wait);
    };
    handlers.reset();
    handlers.status("connecting");
    let subscription: LiveSubscription;
    try {
      subscription = subscribe(
        (event) => {
          if (active() && !closed) handlers.event(event);
        },
        (error) => close(error),
      );
    } catch (error) {
      close(asError(error));
      return;
    }
    // A host may close synchronously while subscribing, before it returns its handle.
    if (closed || !active()) {
      subscription();
    } else current = subscription;
    subscription.ready.then(
      () => {
        if (!active() || closed) return;
        failures = 0;
        handlers.status("live");
      },
      (error: unknown) => {
        if (!active() || closed) return;
        subscription();
        close(asError(error));
      },
    );
  };

  start();
  return () => {
    if (stopped) return;
    stopped = true;
    if (timer !== undefined) timers.clearTimeout(timer);
    current?.();
    current = undefined;
  };
}
