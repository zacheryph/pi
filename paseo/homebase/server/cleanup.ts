/**
 * What happens to a workspace's worktrees after it is archived: those pi-git would retire are
 * removed once Undo has passed, unless the workspace is open again by then. They are judged twice,
 * at once to say what will happen, and again right before removing.
 */
import type { WorktreePlan } from "../shared/rpc.ts";
import type { Daemon, WithDaemon } from "./daemon.ts";
import { judgeSession, type Gh, type Judged } from "./worktrees.ts";

/** Longer than the sidebar offers Undo, so an undone archive loses nothing. */
export const GRACE_MS = 15_000;
const PAGE = 200;
/** Where Personal Pi saves what pi-git counted (`paseo/pi-provider/server/counts.ts`). */
const GIT_COUNTS = "counts.git";

/** An agent of the workspace whose Pi session is saved. */
interface SavedAgent {
  id: string;
  metadata: Readonly<Record<string, unknown>>;
  sessionFile: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The session file Personal Pi saved with an agent. */
function sessionFileOf(persistence: unknown): string | undefined {
  const saved = persistence as {
    metadata?: { pluginProviderPersistence?: { data?: { sessionFile?: unknown } } };
  } | null;
  const file = saved?.metadata?.pluginProviderPersistence?.data?.sessionFile;
  return typeof file === "string" ? file : undefined;
}

async function savedAgents(daemon: Daemon, workspaceId: string): Promise<SavedAgent[]> {
  const saved: SavedAgent[] = [];
  let cursor: string | undefined;
  do {
    const { entries, pageInfo } = await daemon.fetchAgents({
      filter: { workspaceId, includeArchived: true },
      page: { limit: PAGE, ...(cursor ? { cursor } : {}) },
    });
    for (const { agent } of entries) {
      const sessionFile = sessionFileOf(agent.persistence);
      if (sessionFile) saved.push({ id: agent.id, metadata: agent.metadata ?? {}, sessionFile });
    }
    cursor = pageInfo.nextCursor ?? undefined;
  } while (cursor);
  return saved;
}

/**
 * The change that counts `removed` more worktrees as gone from disk, as pi-git itself will once
 * the session runs again; undefined when nothing is counted.
 */
export function goneFromDisk(metadata: SavedAgent["metadata"], removed: number) {
  const entry = metadata[GIT_COUNTS];
  if (!isObject(entry) || !isObject(entry.counts)) return undefined;
  const missing = typeof entry.counts.missing === "number" ? entry.counts.missing : 0;
  return { [GIT_COUNTS]: { ...entry, counts: { ...entry.counts, missing: missing + removed } } };
}

export function createCleanup({ withDaemon, gh }: { withDaemon: WithDaemon; gh?: Gh }) {
  interface Pending {
    plan: Promise<WorktreePlan>;
    timer: ReturnType<typeof setTimeout>;
  }
  const pending = new Map<string, Pending>();

  /** Each saved agent of the workspace with its worktrees; one in two sessions is the first's. */
  const judge = async (workspaceId: string) => {
    const agents = await withDaemon((daemon) => savedAgents(daemon, workspaceId));
    const seen = new Set<string>();
    const found: { agent: SavedAgent; worktrees: Judged[] }[] = [];
    for (const agent of agents) {
      const worktrees = (await judgeSession(agent.sessionFile, gh)).filter(
        ({ path }) => !seen.has(path) && seen.add(path),
      );
      found.push({ agent, worktrees });
    }
    return found;
  };

  const plan = async (workspaceId: string): Promise<WorktreePlan> => {
    const judged = (await judge(workspaceId)).flatMap(({ worktrees }) => worktrees);
    const reasons = judged.flatMap(({ kept }) => kept ?? []);
    return {
      removes: judged.length - reasons.length,
      keeps: reasons.length,
      reasons: [...new Set(reasons)],
    };
  };

  const finish = async (workspaceId: string) => {
    const isOpen = () => withDaemon((daemon) => daemon.fetchWorkspace(workspaceId));
    if (await isOpen()) return;
    for (const { agent, worktrees } of await judge(workspaceId)) {
      let removed = 0;
      for (const { path, kept, remove } of worktrees) {
        if (kept !== undefined) continue;
        // Asking GitHub takes a while, and the workspace may have been restored meanwhile.
        if (await isOpen()) break;
        try {
          await remove();
          removed += 1;
        } catch (error) {
          console.warn(`Homebase could not remove the worktree ${path}:`, error);
        }
      }
      const patch = removed ? goneFromDisk(agent.metadata, removed) : undefined;
      if (patch) await withDaemon((daemon) => daemon.setAgentMetadata(agent.id, patch));
    }
  };

  return {
    /** The workspace was archived just now: clean up after it once Undo has passed. */
    archived(workspaceId: string): void {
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
    },
    /** What becomes of the workspace's worktrees when it is archived. Only reads. */
    planFor: (workspaceId: string) => pending.get(workspaceId)?.plan ?? plan(workspaceId),
    dispose() {
      for (const { timer } of pending.values()) clearTimeout(timer);
      pending.clear();
    },
  };
}

export type Cleanup = ReturnType<typeof createCleanup>;
