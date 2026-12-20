import type { IdeaListState } from "../shared/models.ts";
import type { ListInput, ListValue } from "../shared/rpc.ts";

export interface LiveHandle {
  (): void;
  ready: Promise<void>;
}
export type Watch = (
  input: ListInput,
  event: (value: ListValue) => void,
  closed: (error?: Error) => void,
) => LiveHandle;
export interface ListSnapshot {
  state: IdeaListState;
  value: ListValue | null;
  status: "connecting" | "live" | "stale";
  loadingMore: boolean;
  error: string | null;
}

/** Watch the first page; every server revision refreshes the bounded visible tail. */
export function createList(api: { watch: Watch; load(input: ListInput): Promise<ListValue> }) {
  let snapshot: ListSnapshot = {
    state: "not-started",
    value: null,
    status: "connecting",
    loadingMore: false,
    error: null,
  };
  let pages = 1;
  let first: ListValue | undefined;
  let stop: LiveHandle | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let connection = 0;
  let disposed = false;
  const listeners = new Set<() => void>();
  const set = (next: Partial<ListSnapshot>) => {
    if (disposed) return;
    snapshot = { ...snapshot, ...next };
    for (const listener of listeners) listener();
  };
  const refresh = async () => {
    if (!first || disposed) return;
    const mine = ++generation;
    const state = snapshot.state;
    let value: ListValue = { ...first, ideas: [...first.ideas] };
    set({ loadingMore: pages > 1, error: null });
    try {
      for (let page = 1; page < pages && value.nextCursor; page++) {
        const tail = await api.load({ state, cursor: value.nextCursor, limit: 10 });
        if (disposed || mine !== generation) return;
        // Never combine pages from different revisions. A fresh watch snapshot will restart us.
        if (tail.revision !== value.revision) {
          set({ loadingMore: false, error: "The list changed while loading. Reconnecting…" });
          connection++;
          stop?.();
          if (timer) clearTimeout(timer);
          start();
          return;
        }
        value = { ...tail, ideas: [...value.ideas, ...tail.ideas] };
      }
      if (mine === generation) set({ value, loadingMore: false });
    } catch (error) {
      if (mine === generation)
        set({ loadingMore: false, error: error instanceof Error ? error.message : String(error) });
    }
  };
  const start = () => {
    const mine = ++connection;
    set({ status: "connecting" });
    let closed = false;
    const close = (error?: Error) => {
      if (disposed || mine !== connection || closed) return;
      closed = true;
      stop?.();
      stop = undefined;
      set({ status: "stale", error: error?.message ?? "Connection lost. Reconnecting…" });
      timer = setTimeout(start, 1000);
    };
    try {
      const handle = api.watch(
        { state: snapshot.state, limit: 10 },
        (value) => {
          if (disposed || mine !== connection || closed) return;
          first = value;
          set({ status: "live", error: null });
          void refresh();
        },
        close,
      );
      if (closed) handle();
      else stop = handle;
      void handle.ready.catch(close);
    } catch (error) {
      close(error instanceof Error ? error : new Error(String(error)));
    }
  };
  start();
  return {
    get: () => snapshot,
    listen(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    select(state: IdeaListState) {
      if (state === snapshot.state) return;
      connection++;
      generation++;
      stop?.();
      stop = undefined;
      if (timer) clearTimeout(timer);
      first = undefined;
      pages = 1;
      set({ state, value: null, loadingMore: false, error: null });
      start();
    },
    more(this: void) {
      if (!snapshot.loadingMore && snapshot.value?.nextCursor) {
        pages++;
        void refresh();
      }
    },
    retry(this: void) {
      connection++;
      stop?.();
      if (timer) clearTimeout(timer);
      start();
    },
    stop() {
      disposed = true;
      connection++;
      generation++;
      stop?.();
      if (timer) clearTimeout(timer);
      listeners.clear();
    },
  };
}
export type IdeasList = ReturnType<typeof createList>;
