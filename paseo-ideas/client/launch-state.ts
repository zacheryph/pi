import type { LaunchDraft, LaunchDraftInput } from "../shared/models.ts";
import type { IdeaDetail } from "../shared/rpc.ts";
import { ClientOperationError, createDraft } from "./draft.ts";
import type { LiveHandle } from "./list.ts";
import { keepWatching } from "./watch.ts";

export const draftValue = ({ revision: _revision, updatedAt: _updatedAt, ...value }: LaunchDraft) =>
  value;
export interface LaunchView {
  idea: IdeaDetail | null;
  busy: boolean;
  checking: boolean;
  error: string | null;
}
export interface LaunchApi {
  getDraft(): Promise<LaunchDraft>;
  saveDraft(value: LaunchDraftInput, revision: number): Promise<LaunchDraft>;
  detail(): Promise<IdeaDetail>;
  refresh(): Promise<IdeaDetail>;
  launch(revision: number): Promise<IdeaDetail>;
  recover(): Promise<IdeaDetail>;
  watch(event: (draft: LaunchDraft) => void, closed: (error?: Error) => void): LiveHandle;
}

/** Local edit buffers are disposable; only the server may claim an agent identity. */
export function createLaunch(api: LaunchApi) {
  const draft = createDraft({
    get: async () => {
      const value = await api.getDraft();
      return { value: draftValue(value), revision: value.revision };
    },
    save: async (value, revision) => {
      const saved = await api.saveDraft(value, revision);
      return { value: draftValue(saved), revision: saved.revision };
    },
  });
  let snapshot: LaunchView = { idea: null, busy: false, checking: false, error: null };
  let disposed = false;
  let mounts = 0;
  let version = 0;
  let stop: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const set = (value: Partial<LaunchView>) => {
    if (disposed) return;
    snapshot = { ...snapshot, ...value };
    for (const listener of listeners) listener();
  };
  const receive = (idea: IdeaDetail) => {
    if (snapshot.idea && idea.updatedAt < snapshot.idea.updatedAt) return;
    set({ idea });
    draft.receive({ value: draftValue(idea.draft), revision: idea.draft.revision });
  };
  const load = async (inspect = false) => {
    const mine = ++version;
    try {
      const idea = await (inspect ? api.refresh() : api.detail());
      if (mine !== version || disposed) return false;
      receive(idea);
      if (!snapshot.busy) set({ checking: false, error: null });
      return true;
    } catch (error) {
      if (mine === version) set({ error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  };
  const mutate = async (recover: boolean): Promise<IdeaDetail | null> => {
    if (disposed || snapshot.busy || snapshot.checking || !snapshot.idea) return null;
    const idea = snapshot.idea;
    if (idea.archivedAt !== null) return null;
    if (recover ? !idea.launch || idea.launch.status === "missing" : !!idea.launch) return null;
    set({ busy: true, error: null });
    version++;
    try {
      if (!recover && !(await draft.flush())) return null;
      set({ checking: true });
      const result = await (recover ? api.recover() : api.launch(draft.get().revision));
      if (disposed) return null;
      version++;
      receive(result);
      set({ checking: false });
      return result;
    } catch (error) {
      if (disposed) return null;
      const message = error instanceof Error ? error.message : String(error);
      // Even a lost response must be reconciled before the form becomes editable again.
      set({ checking: true, error: message });
      if (error instanceof ClientOperationError && error.code === "conflict") draft.reject(error);
      const mine = ++version;
      try {
        const current = await api.refresh();
        if (mine === version && !disposed) {
          receive(current);
          set({ checking: false });
          if (current.launch?.status === "started") return current;
        }
      } catch {
        // Keep the buffer and the uncertain UI until a fresh server read succeeds.
      }
      return null;
    } finally {
      set({ busy: false });
    }
  };
  return {
    draft,
    get: () => snapshot,
    listen(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      if (disposed) return;
      mounts++;
      if (stop) return;
      void draft.load();
      void load();
      stop = keepWatching(
        (closed) =>
          api.watch((value) => {
            draft.receive({ value: draftValue(value), revision: value.revision });
            void load();
          }, closed),
        () => {
          void draft.load();
          void load();
        },
      );
    },
    stop() {
      mounts = Math.max(0, mounts - 1);
      if (mounts) return;
      stop?.();
      stop = undefined;
    },
    refresh: () => load(true),
    submit: () => mutate(false),
    recover: () => mutate(true),
    dispose() {
      disposed = true;
      version++;
      stop?.();
      stop = undefined;
      draft.dispose();
      listeners.clear();
    },
  };
}
export type LaunchController = ReturnType<typeof createLaunch>;
