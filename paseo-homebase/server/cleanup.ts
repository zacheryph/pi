/**
 * What happens to a workspace's worktrees after it is archived: the merged and clean ones are
 * removed once Undo has passed, unless the workspace is open again by then. They are judged twice,
 * at once to say what will happen, and again right before removing.
 */
import { sep } from "node:path";

import type { WorktreePlan } from "../shared/rpc.ts";
import type { Daemon, WithDaemon } from "./daemon.ts";
import {
  isWorktree,
  recordedWorktrees,
  removeWorktree,
  whyKept,
  type Run,
  type Worktree,
} from "./worktrees.ts";

/** Longer than the sidebar offers Undo, so an undone archive loses nothing. */
export const GRACE_MS = 15_000;
const PAGE = 200;

export interface CleanupOptions {
  withDaemon: WithDaemon;
  /** Whether archiving removes worktrees at all. */
  enabled: () => Promise<boolean>;
  run?: Run;
}

/** Every item of a paged list. */
async function all<Item>(
  read: (page: { limit: number; cursor?: string }) => Promise<{
    entries: Item[];
    pageInfo: { nextCursor: string | null };
  }>,
): Promise<Item[]> {
  const items: Item[] = [];
  let cursor: string | undefined;
  do {
    const { entries, pageInfo } = await read({ limit: PAGE, ...(cursor ? { cursor } : {}) });
    items.push(...entries);
    cursor = pageInfo.nextCursor ?? undefined;
  } while (cursor);
  return items;
}

/** The session file Personal Pi saved with an agent. */
function sessionFileOf(persistence: unknown): string | undefined {
  const saved = persistence as {
    metadata?: { pluginProviderPersistence?: { data?: { sessionFile?: unknown } } };
  } | null;
  const file = saved?.metadata?.pluginProviderPersistence?.data?.sessionFile;
  return typeof file === "string" ? file : undefined;
}

/** The worktrees on disk that the workspace's sessions recorded. */
async function worktreesOf(daemon: Daemon, workspaceId: string, run?: Run): Promise<Worktree[]> {
  const agents = await all((page) =>
    daemon.fetchAgents({ filter: { workspaceId, includeArchived: true }, page }),
  );
  const files = new Set(agents.flatMap(({ agent }) => sessionFileOf(agent.persistence) ?? []));
  const found = new Map<string, Worktree>();
  for (const file of files)
    for (const worktree of await recordedWorktrees(file))
      if (await isWorktree(worktree.path, run)) found.set(worktree.path, worktree);
  return [...found.values()];
}

/** The directories open workspaces and agents work in. */
async function directoriesInUse(daemon: Daemon): Promise<string[]> {
  const [agents, workspaces] = await Promise.all([
    all((page) => daemon.fetchAgents({ page })),
    all((page) => daemon.fetchWorkspaces({ page })),
  ]);
  return [
    ...agents.map(({ agent }) => agent.cwd),
    ...workspaces.map(({ workspaceDirectory }) => workspaceDirectory),
  ];
}

const isInside = (directory: string, path: string) =>
  directory === path || directory.startsWith(path + sep);

export function createCleanup({ withDaemon, enabled, run }: CleanupOptions) {
  interface Pending {
    plan: Promise<WorktreePlan>;
    timer: ReturnType<typeof setTimeout>;
  }
  const pending = new Map<string, Pending>();

  /** Each worktree of the workspace with why it stays, or no reason when it can go. */
  const judge = async (workspaceId: string) => {
    const { worktrees, inUse } = await withDaemon(async (daemon) => {
      const found = await worktreesOf(daemon, workspaceId, run);
      return { worktrees: found, inUse: found.length ? await directoriesInUse(daemon) : [] };
    });
    return Promise.all(
      worktrees.map(async (worktree) => ({
        path: worktree.path,
        kept: inUse.some((directory) => isInside(directory, worktree.path))
          ? "in use"
          : await whyKept(worktree, run),
      })),
    );
  };

  const plan = async (workspaceId: string): Promise<WorktreePlan> => {
    if (!(await enabled())) {
      const found = await withDaemon((daemon) => worktreesOf(daemon, workspaceId, run));
      return { removes: 0, keeps: found.length, reasons: [] };
    }
    const judged = await judge(workspaceId);
    const reasons = judged.flatMap(({ kept }) => kept ?? []);
    return {
      removes: judged.length - reasons.length,
      keeps: reasons.length,
      reasons: [...new Set(reasons)],
    };
  };

  const finish = async (workspaceId: string) => {
    if (!(await enabled())) return;
    const isOpen = () => withDaemon((daemon) => daemon.fetchWorkspace(workspaceId));
    if (await isOpen()) return;
    const judged = await judge(workspaceId);
    for (const { path, kept } of judged) {
      if (kept !== undefined) continue;
      // Asking GitHub takes a while, and the workspace may have been restored meanwhile.
      if (await isOpen()) return;
      try {
        await removeWorktree(path, run);
      } catch (error) {
        console.warn(`Homebase could not remove the worktree ${path}:`, error);
      }
    }
  };

  /** The workspace was archived just now. */
  const archived = (workspaceId: string): Promise<WorktreePlan> => {
    clearTimeout(pending.get(workspaceId)?.timer);
    const timer = setTimeout(() => {
      pending.delete(workspaceId);
      finish(workspaceId).catch((error: unknown) => {
        console.warn(`Homebase could not clean up after workspace ${workspaceId}:`, error);
      });
    }, GRACE_MS);
    const planned = plan(workspaceId);
    // Whoever asks for the plan hears of a failure; nobody may ask.
    planned.catch(() => undefined);
    pending.set(workspaceId, { plan: planned, timer });
    return planned;
  };

  return {
    archived,
    /** What becomes of the worktrees of a workspace that was just archived. */
    planFor: (workspaceId: string) => pending.get(workspaceId)?.plan ?? archived(workspaceId),
    dispose() {
      for (const { timer } of pending.values()) clearTimeout(timer);
      pending.clear();
    },
  };
}

export type Cleanup = ReturnType<typeof createCleanup>;
