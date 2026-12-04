import type { OperationResult } from "../shared/rpc.ts";

export class ClientOperationError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
export function unwrap<T>(result: OperationResult<T>): T {
  if (!result.ok) throw new ClientOperationError(result.error.code, result.error.message);
  return result.value;
}
export type DraftState<T> = {
  value: T | null;
  revision: number;
  dirty: boolean;
  status: "loading" | "saved" | "editing" | "saving" | "conflict" | "error";
  error: string | null;
};
export interface Revisioned<T> {
  value: T;
  revision: number;
}

/** Acknowledged server drafts and local edits are separate. Saves never discard newer typing. */
export function createDraft<T>(
  api: {
    get(): Promise<Revisioned<T>>;
    save(value: T, revision: number): Promise<Revisioned<T>>;
  },
  delay = 600,
) {
  let snapshot: DraftState<T> = {
    value: null,
    revision: 0,
    dirty: false,
    status: "loading",
    error: null,
  };
  const listeners = new Set<() => void>();
  let edit = 0;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<boolean> | undefined;
  let loading: Promise<boolean> | undefined;
  let queued: Revisioned<T> | undefined;
  const set = (next: Partial<DraftState<T>>) => {
    if (disposed) return;
    snapshot = { ...snapshot, ...next };
    for (const listener of listeners) listener();
  };
  const fail = (error: unknown) =>
    set({
      status:
        error instanceof ClientOperationError && error.code === "conflict" ? "conflict" : "error",
      error: error instanceof Error ? error.message : String(error),
    });
  const cancelTimer = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  const receive = (server: Revisioned<T>, afterSave = false) => {
    if (disposed || server.revision <= snapshot.revision) return;
    if (running && !afterSave) {
      if (!queued || server.revision > queued.revision) queued = server;
      return;
    }
    if (snapshot.dirty) {
      set({
        status: "conflict",
        error: "This draft changed in another client. Your edits are still here.",
      });
      cancelTimer();
    } else set({ value: server.value, revision: server.revision, status: "saved", error: null });
  };
  const load = (replaceDirty = false) => {
    loading ??= (async () => {
      const generation = edit;
      try {
        const server = await api.get();
        if (disposed) return false;
        if (server.revision < snapshot.revision) return true;
        if (edit !== generation || (snapshot.dirty && !replaceDirty)) {
          receive(server);
          return true;
        }
        set({
          value: server.value,
          revision: server.revision,
          dirty: false,
          status: "saved",
          error: null,
        });
        return true;
      } catch (error) {
        fail(error);
        return false;
      } finally {
        loading = undefined;
      }
    })();
    return loading;
  };
  const flush = (): Promise<boolean> => {
    cancelTimer();
    if (running) return running;
    if (disposed || snapshot.value === null || snapshot.status === "conflict")
      return Promise.resolve(false);
    running = (async () => {
      while (!disposed && snapshot.dirty) {
        const value = snapshot.value!;
        const generation = edit;
        set({ status: "saving", error: null });
        try {
          const server = await api.save(value, snapshot.revision);
          if (disposed) return false;
          const changed = generation !== edit;
          set({
            revision: server.revision,
            value: changed ? snapshot.value : server.value,
            dirty: changed,
            status: changed ? "editing" : "saved",
            error: null,
          });
          if (queued) {
            const remote = queued;
            queued = undefined;
            receive(remote, true);
          }
          if (snapshot.status === "conflict") return false;
        } catch (error) {
          fail(error);
          return false;
        }
      }
      return !disposed;
    })().finally(() => {
      running = undefined;
    });
    return running;
  };
  return {
    get: () => snapshot,
    listen(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    load,
    receive,
    change(value: T) {
      edit++;
      const blocked = snapshot.status === "conflict";
      set({
        value,
        dirty: true,
        status: blocked ? "conflict" : "editing",
        error: blocked ? snapshot.error : null,
      });
      cancelTimer();
      if (!blocked)
        timer = setTimeout(() => {
          void flush();
        }, delay);
    },
    flush,
    reject(error: unknown) {
      cancelTimer();
      set({ dirty: true });
      fail(error);
    },
    async reload() {
      cancelTimer();
      if (running) await running;
      if (loading) await loading;
      edit++;
      set({ status: "loading", error: null });
      return load(true);
    },
    async reapply() {
      cancelTimer();
      if (running) await running;
      if (snapshot.value === null || disposed) return false;
      try {
        const server = await api.get();
        set({ revision: server.revision, dirty: true, status: "editing", error: null });
        return flush();
      } catch (error) {
        fail(error);
        return false;
      }
    },
    dispose() {
      disposed = true;
      cancelTimer();
      listeners.clear();
    },
  };
}
export type DraftController<T> = ReturnType<typeof createDraft<T>>;
