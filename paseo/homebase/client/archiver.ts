/**
 * Archiving from the sidebar: at once when nothing would be lost, with Undo for a moment; after a
 * question when it would stop work or could not be undone. Kept outside the components, so a
 * notice and its Undo survive the sidebar being closed and opened again.
 */
import type { WorktreePlan } from "../shared/rpc.ts";
import { plural, stopsText, type Row } from "./model.ts";
import { createStore, errorText } from "./store.ts";

/** Paseo can also undo later, from Archived: this is only how long the notice stays. */
export const NOTICE_MS = 10_000;

export interface ArchivePorts {
  /** Rejects when Paseo does not archive it. */
  archive(row: Row): Promise<void>;
  undo(workspaceId: string): Promise<void>;
  restore(workspaceId: string): Promise<void>;
  /** What becomes of the worktrees of a workspace that was just archived on this host. */
  worktrees(workspaceId: string): Promise<WorktreePlan>;
  /** The only host whose archive can be undone here; null while it is not known. */
  ownHost(): string | null;
}

export interface Notice {
  text: string;
  detail?: string;
  error?: boolean;
  /** The workspace Undo brings back. */
  undo?: { id: string; title: string };
}

export interface ArchiveState {
  /** The row whose question is open, by key. */
  asking: string | null;
  /** Rows being archived, by key. */
  busy: ReadonlySet<string>;
  notice: Notice | null;
}

/** What to ask before archiving; undefined when it goes at once. */
export function questionOf(row: Row, ownHost: string | null): string | undefined {
  const stops = stopsText(row);
  const undoable = row.host === ownHost;
  if (!stops && undoable) return undefined;
  return [
    stops,
    ...(row.counts.worktrees ? ["Branches, pull requests and unmerged worktrees stay."] : []),
    ...(undoable ? [] : ["It is on another host, so it cannot be undone from here."]),
  ]
    .filter(Boolean)
    .join(" ");
}

/** "1 merged worktree will be removed, 2 stay: uncommitted changes"; undefined with none. */
export function worktreesText({ removes, keeps, reasons }: WorktreePlan): string | undefined {
  const going = removes ? `${plural(removes, "merged worktree")} will be removed` : undefined;
  if (!keeps) return going;
  const verb = keeps === 1 ? "stays" : "stay";
  const staying = going ? `${going}, ${keeps} ${verb}` : `${plural(keeps, "worktree")} ${verb}`;
  return reasons.length === 1 ? `${staying}: ${reasons[0]}` : staying;
}

export function createArchiver(ports: ArchivePorts) {
  const store = createStore<ArchiveState>({ asking: null, busy: new Set(), notice: null });
  const update = (patch: Partial<ArchiveState>) => store.set({ ...store.get(), ...patch });
  let timer: ReturnType<typeof setTimeout> | undefined;

  const notify = (notice: Notice | null) => {
    clearTimeout(timer);
    update({ notice });
    if (notice) timer = setTimeout(() => update({ notice: null }), NOTICE_MS);
  };
  const busy = (key: string, on: boolean) => {
    const next = new Set(store.get().busy);
    if (on) next.add(key);
    else next.delete(key);
    update({ busy: next });
  };

  /** Asking GitHub takes a moment, so what becomes of the worktrees joins the notice later. */
  const describeWorktrees = async (id: string, notice: Notice) => {
    const detail = await ports
      .worktrees(id)
      .then(worktreesText, () => "Its worktrees could not be checked");
    if (detail && store.get().notice === notice) update({ notice: { ...notice, detail } });
  };
  const archive = async (row: Row) => {
    if (store.get().busy.has(row.key)) return;
    update({ asking: null });
    busy(row.key, true);
    try {
      await ports.archive(row);
      const text = `Archived ${row.title}`;
      if (row.host !== ports.ownHost()) return notify({ text });
      const notice: Notice = { text, undo: { id: row.id, title: row.title } };
      notify(notice);
      void describeWorktrees(row.id, notice);
    } catch (error) {
      notify({ text: `Could not archive ${row.title}`, detail: errorText(error), error: true });
    } finally {
      busy(row.key, false);
    }
  };
  const bringBack = async (title: string, work: () => Promise<void>) => {
    notify(null);
    try {
      await work();
      notify({ text: `Restored ${title}` });
      return true;
    } catch (error) {
      notify({ text: `Could not restore ${title}`, detail: errorText(error), error: true });
      return false;
    }
  };

  return {
    get: store.get,
    listen: store.listen,
    /** Archives the row, or opens its question first. */
    async press(row: Row) {
      if (questionOf(row, ports.ownHost())) update({ asking: row.key });
      else await archive(row);
    },
    confirm: archive,
    cancel: () => update({ asking: null }),
    async undo() {
      const { notice } = store.get();
      if (!notice?.undo) return;
      const { id, title } = notice.undo;
      await bringBack(title, () => ports.undo(id));
    },
    /** False when it stays archived. */
    restore: (id: string, title: string) => bringBack(title, () => ports.restore(id)),
    dispose: () => clearTimeout(timer),
  };
}

export type Archiver = ReturnType<typeof createArchiver>;
