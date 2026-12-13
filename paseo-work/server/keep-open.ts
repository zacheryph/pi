/**
 * Keeps the hub's feed open for the push, with no client watching: the first agent hook that runs
 * lends its `paseo` (the same object on every call, usable after the hook returns) and the feed
 * is held from then on, until `close()`.
 *
 * A hook must never throw (that fails the agent's creation) and must return nothing, so `hook`
 * reports every error to `onError` and resolves with nothing. Hooks that fire together hold the
 * feed once. When the feed cannot start, the hold is dropped and the next hook tries again. After
 * `close()` a hook holds nothing, and a start that was still under way is released when it ends.
 */

/** What a hold on the feed looks like: the hub's `HubWatch`. */
export interface FeedHold {
  readonly ready: Promise<void>;
  release(): void;
}

export interface KeepOpen<Paseo> {
  hook(payload: unknown, context: { paseo?: Paseo }): Promise<void>;
  /** Release the hold and take no more. */
  close(): void;
}

export function createKeepOpen<Paseo>(options: {
  watch: (paseo: Paseo) => FeedHold;
  onError: (error: unknown) => void;
}): KeepOpen<Paseo> {
  let held: FeedHold | null = null;
  let closed = false;
  return {
    async hook(_payload, context) {
      try {
        if (held || closed || !context?.paseo) return;
        const watch = options.watch(context.paseo);
        held = watch;
        watch.ready.catch((error: unknown) => {
          options.onError(error);
          // The feed could not start: the next hook tries again.
          if (held === watch) held = null;
          watch.release();
        });
      } catch (error) {
        options.onError(error);
      }
    },
    close() {
      closed = true;
      const releasing = held;
      held = null;
      releasing?.release();
    },
  };
}
