// Ideas server: the plugin's store and the RPC the capture form and the Ideas
// page call. docs/roadmaps/2026-11-29-bb-ideas.md has the plan this follows.
//
// Starting an idea: bb's spawn has no idempotency key, so the idea is claimed
// before the thread is created and the thread id is recorded before the page
// navigates. Every thread carries `{ ideaId }` as this plugin's metadata, which
// is how a launch interrupted after bb created the thread is recovered: from the
// `thread.created` event, from a lookup when spawn fails, and at load. The idea
// takes the thread's project, so a project chosen in the composer sticks.
//
// An idea leaves its list when the user archives it. A started one also leaves
// when bb archives or deletes its thread: from the event, and at load for
// threads archived while the plugin was not running.
import { experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { IDEAS_TAG, rpcContract, STALE_LAUNCH_MS, type ProjectChoice } from "./contract.ts";
import { ideaStore } from "./store.ts";

export { rpcContract };

export interface PluginOptions {
  now?: () => number;
  newId?: () => string;
}

/** What a recorded thread tells about its idea. */
interface LaunchedThread {
  id: string;
  projectId: string;
}

/** How many of this plugin's newest threads a recovery lookup reads. */
const RECOVERY_WINDOW = 100;

const ideaIdOf = (metadata: unknown): string | null => {
  const ideaId = (metadata as { ideaId?: unknown } | null)?.ideaId;
  return typeof ideaId === "string" ? ideaId : null;
};

export function createPlugin(options: PluginOptions = {}) {
  const now = options.now ?? Date.now;
  return async function plugin(bb: BbPluginApi): Promise<void> {
    const store = ideaStore(bb.storage, options);
    const changed = () => bb.rpc.experimental_invalidate([IDEAS_TAG]);

    /** bb's projects with their kind: the personal one means "no project" here. */
    const allProjects = async () =>
      (await bb.sdk.projects.list({ includePersonal: true })).map((project) => ({
        id: project.id,
        name: project.name,
        personal: project.kind === "personal",
      }));

    /** The threads this plugin recently started for ideas, by idea id. */
    const launchedThreads = async (): Promise<Map<string, LaunchedThread>> => {
      const threads = await bb.sdk.threads.list({
        originPluginId: bb.pluginId,
        includeHidden: true,
        limit: RECOVERY_WINDOW,
      });
      const launched = new Map<string, LaunchedThread>();
      if (!threads.length) return launched;
      const byId = new Map(threads.map((thread) => [thread.id, thread]));
      const { threads: rows } = await bb.sdk.threads.experimental_listPluginMetadata({
        threadIds: threads.map(({ id }) => id),
      });
      for (const { threadId, metadata } of rows) {
        const ideaId = ideaIdOf(metadata);
        const thread = byId.get(threadId);
        if (ideaId && thread && !launched.has(ideaId)) launched.set(ideaId, thread);
      }
      return launched;
    };

    /** The project an idea belongs to: bb's personal project means none. */
    const ideaProject = async (projectId: string | null) => {
      if (!projectId) return null;
      const project = (await allProjects()).find((candidate) => candidate.id === projectId);
      return project?.personal ? null : projectId;
    };

    /**
     * Records the idea's thread and moves the idea to the project the thread
     * was started in, which the composer may have changed. False when the idea
     * already had a thread.
     */
    const recordThread = async (ideaId: string, thread: LaunchedThread) => {
      if (!store.recordThread(ideaId, thread.id)) return false;
      try {
        store.setProject(ideaId, await ideaProject(thread.projectId));
      } catch (error) {
        bb.log.warn(`could not record the project of idea ${ideaId}: ${String(error)}`);
      }
      return true;
    };

    /**
     * Records the thread bb made for an interrupted launch, or frees the idea
     * when there is none. Throws when bb cannot say, leaving the claim.
     */
    const settle = async (ideaId: string): Promise<string | null> => {
      const thread = (await launchedThreads()).get(ideaId);
      if (thread) await recordThread(ideaId, thread);
      else store.release(ideaId);
      return thread?.id ?? null;
    };

    bb.events.on("thread.created", async ({ thread }) => {
      if (thread.originPluginId !== bb.pluginId) return;
      const ideaId = ideaIdOf(await bb.sdk.threads.getPluginMetadata({ threadId: thread.id }));
      if (ideaId && (await recordThread(ideaId, thread))) changed();
    });

    const followThread = ({ thread }: { thread: { id: string } }) => {
      if (store.archiveByThread(thread.id)) changed();
    };
    bb.events.on("thread.archived", followThread);
    bb.events.on("thread.deleted", followThread);

    bb.rpc.register(rpcContract, {
      ideas: () => ({
        notStarted: store.notStarted(),
        started: store.started(),
        archivedCount: store.archivedCount(),
      }),
      archived: ({ limit }) => ({ ideas: store.archived(limit) }),
      projects: async () => {
        const projects = await allProjects();
        return {
          projects: projects
            .filter((project) => !project.personal)
            .map(({ id, name }): ProjectChoice => ({ id, name })),
        };
      },
      create: async ({ text, projectId }) => {
        // Mod+I on a thread in bb's personal project captures with no project.
        const idea = store.create({ text, projectId: await ideaProject(projectId) });
        changed();
        return { idea };
      },
      start: async ({ ideaId, request }) => {
        const idea = store.get(ideaId);
        if (!idea) throw refusal("not_found", "This idea no longer exists.");
        if (idea.threadId) throw refusal("conflict", "This idea already has a thread.");
        if (idea.archivedAt) throw refusal("conflict", "This idea is archived. Restore it first.");
        if (!store.claim(ideaId)) throw refusal("conflict", "This idea is already being started.");
        changed();
        try {
          const thread = await bb.sdk.threads.spawn({ ...request, pluginMetadata: { ideaId } });
          await recordThread(ideaId, thread);
          return { threadId: thread.id };
        } catch (error) {
          // bb may have made the thread before the call failed: look before
          // freeing the idea, and keep it claimed when bb cannot say.
          let threadId: string | null;
          try {
            threadId = await settle(ideaId);
          } catch {
            bb.log.warn(`could not check whether idea ${ideaId} got a thread: ${String(error)}`);
            throw new Error(
              "bb did not confirm the new thread. This idea stays Starting; check again in a few minutes.",
              { cause: error },
            );
          }
          if (threadId) return { threadId };
          throw error;
        } finally {
          changed();
        }
      },
      recover: async ({ ideaId }) => {
        const idea = store.get(ideaId);
        if (!idea) throw refusal("not_found", "This idea no longer exists.");
        if (idea.threadId) return { threadId: idea.threadId };
        if (!idea.starting) return { threadId: null };
        if (now() - (idea.claimedAt ?? 0) < STALE_LAUNCH_MS)
          throw refusal("conflict", "This idea is still being started.");
        const threadId = await settle(ideaId);
        changed();
        return { threadId };
      },
      archive: ({ ideaId }) => {
        const idea = store.get(ideaId);
        if (!idea) throw refusal("not_found", "This idea no longer exists.");
        if (idea.starting) throw refusal("conflict", "This idea is being started.");
        if (store.archive(ideaId)) changed();
        return {};
      },
      restore: ({ ideaId }) => {
        if (!store.get(ideaId)) throw refusal("not_found", "This idea no longer exists.");
        if (store.restore(ideaId)) changed();
        return {};
      },
    });

    // A reload or crash mid-launch leaves a claim with no thread: settle it now.
    const interrupted = store.claimedWithoutThread();
    if (interrupted.length) {
      try {
        const launched = await launchedThreads();
        for (const { id } of interrupted) {
          const thread = launched.get(id);
          if (thread) await recordThread(id, thread);
          else store.release(id);
        }
      } catch (error) {
        bb.log.warn(`could not check interrupted idea launches: ${String(error)}`);
      }
    }

    // Threads bb archived while the plugin was not running take their ideas along.
    if (store.started().length) {
      try {
        const archived = await bb.sdk.threads.list({
          originPluginId: bb.pluginId,
          archived: true,
          includeHidden: true,
          limit: RECOVERY_WINDOW,
        });
        let any = false;
        for (const thread of archived)
          if (thread.archivedAt !== null) any = store.archiveByThread(thread.id) || any;
        if (any) changed();
      } catch (error) {
        bb.log.warn(`could not check for archived idea threads: ${String(error)}`);
      }
    }
  };
}

const refusal = (code: "conflict" | "not_found", message: string) =>
  new experimental_PluginRpcRefusal({ code, message });

export default createPlugin();
