// Ideas server: the plugin's store and the RPC the capture form and the Ideas
// page call. docs/roadmaps/2026-11-29-bb-ideas.md has the plan this follows.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { IDEAS_TAG, rpcContract, type ProjectChoice } from "./contract.ts";
import { ideaStore } from "./store.ts";

export { rpcContract };

export interface PluginOptions {
  now?: () => number;
  newId?: () => string;
}

export function createPlugin(options: PluginOptions = {}) {
  return async function plugin(bb: BbPluginApi): Promise<void> {
    const store = ideaStore(bb.storage, options);

    /** bb's projects with their kind: the personal one means "no project" here. */
    const allProjects = async () =>
      (await bb.sdk.projects.list({ includePersonal: true })).map((project) => ({
        id: project.id,
        name: project.name,
        personal: project.kind === "personal",
      }));

    bb.rpc.register(rpcContract, {
      ideas: () => ({ ideas: store.list() }),
      projects: async () => ({
        projects: (await allProjects())
          .filter((project) => !project.personal)
          .map(({ id, name }): ProjectChoice => ({ id, name })),
      }),
      create: async ({ text, projectId }) => {
        // Mod+I on a thread in bb's personal project captures with no project.
        let stored = projectId;
        if (projectId) {
          const project = (await allProjects()).find((candidate) => candidate.id === projectId);
          if (project?.personal) stored = null;
        }
        const idea = store.create({ text, projectId: stored });
        bb.rpc.experimental_invalidate([IDEAS_TAG]);
        return { idea };
      },
    });
  };
}

export default createPlugin();
