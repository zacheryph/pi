import type { LiveHandle } from "./list.ts";

/** A server-ended subscription must be reopened, even while the host connection stays online. */
export function keepWatching(
  subscribe: (closed: (error?: Error) => void) => LiveHandle,
  onReady: () => void,
) {
  let stopped = false;
  let generation = 0;
  let handle: LiveHandle | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const start = () => {
    if (stopped) return;
    const mine = ++generation;
    let closed = false;
    const close = () => {
      if (stopped || closed || mine !== generation) return;
      closed = true;
      handle?.();
      handle = undefined;
      timer = setTimeout(start, 1000);
    };
    try {
      const next = subscribe(close);
      if (closed || stopped) next();
      else handle = next;
      void next.ready.then(() => {
        if (!stopped && !closed && mine === generation) onReady();
      }, close);
    } catch {
      close();
    }
  };
  start();
  return () => {
    stopped = true;
    generation++;
    if (timer) clearTimeout(timer);
    handle?.();
  };
}
