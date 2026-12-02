/**
 * `keepWatching` (`live.ts`) for a component: state folded from a subscription's events, built
 * again from nothing whenever `key` changes (another agent) or the subscription starts over
 * (after Paseo closed it), with its status.
 */
import { useEffect, useRef, useState } from "react";

import { keepWatching, type LiveStatus, type Subscribe } from "./live.js";

export interface Live<State> {
  state: State;
  status: LiveStatus;
  /** Why the last subscription closed, while `stale`. */
  error: Error | undefined;
}

export function useLive<Event, State>(
  /** Subscribes for `key`; called again only when `key` changes or after a close. */
  subscribe: Subscribe<Event>,
  key: string,
  initial: State,
  reduce: (state: State, event: Event) => State,
): Live<State> {
  const latest = useRef({ subscribe, initial, reduce });
  latest.current = { subscribe, initial, reduce };
  const [live, setLive] = useState<Live<State> & { key: string }>({
    key,
    state: initial,
    status: "connecting",
    error: undefined,
  });
  useEffect(
    () =>
      keepWatching<Event>((onEvent, onClosed) => latest.current.subscribe(onEvent, onClosed), {
        reset: () =>
          setLive((was) => ({ ...was, key, state: latest.current.initial, error: undefined })),
        event: (event) =>
          setLive((was) => ({ ...was, state: latest.current.reduce(was.state, event) })),
        status: (status, error) => setLive((was) => ({ ...was, status, error })),
      }),
    [key],
  );
  // Until the effect for a new key has run, show nothing of the old one.
  if (live.key !== key) return { state: initial, status: "connecting", error: undefined };
  return live;
}
