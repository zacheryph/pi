import type { PluginServerContext } from "@getpaseo/plugin/server";

import {
  ARCHIVE_LIMIT,
  archiveList,
  archiveRestore,
  archiveUndo,
  archiveWorktrees,
  homebaseGet,
  homebaseSetUp,
  hostGet,
  projectCreate,
  workspaceCreate,
} from "../shared/rpc.ts";
import { homebaseSettings } from "../shared/settings.ts";
import { createCleanup } from "./cleanup.ts";
import type { WithDaemon } from "./daemon.ts";
import {
  createProject,
  homebaseDirectory,
  readHomebase,
  setUpHomebase,
  workspaceDirectory,
} from "./homebase.ts";

/** Returns what ends with the plugin. */
export function serve(server: PluginServerContext, withDaemon: WithDaemon): () => void {
  const settings = server.registerSettings(homebaseSettings);
  const values = async () => {
    const state = await settings.read();
    if (state.status === "invalid")
      throw new Error(`The Homebase settings are not valid: ${state.error}`);
    return state.values;
  };
  const directory = async () => homebaseDirectory((await values()).homebase);

  const cleanup = createCleanup({ withDaemon, enabled: async () => (await values()).cleanUp });
  // However it was archived: here, in Paseo's own menus, or from another host's sidebar.
  const removeHook = server.addHook("workspace.archive.after", async ({ workspace }) => {
    void cleanup.archived(workspace.id);
  });
  server.handle(archiveWorktrees, ({ workspaceId }) => cleanup.planFor(workspaceId));

  server.handle(hostGet, () =>
    withDaemon(async (daemon) => ({
      hostId: daemon.getLastServerInfoMessage()?.serverId ?? null,
    })),
  );
  server.handle(archiveList, () =>
    withDaemon(async (daemon) => {
      const { workspaces, hasMore } = await daemon.listArchivedWorkspaces({ limit: ARCHIVE_LIMIT });
      return {
        workspaces: workspaces.map(({ workspaceId, name, projectName, archivedAt }) => ({
          id: workspaceId,
          title: name,
          project: projectName,
          archivedAt,
        })),
        more: hasMore,
      };
    }),
  );
  server.handle(archiveUndo, async ({ workspaceId }) => {
    await withDaemon((daemon) => daemon.undoWorkspaceArchive(workspaceId));
    return {};
  });
  server.handle(archiveRestore, async ({ workspaceId }) => {
    await withDaemon((daemon) => daemon.restoreWorkspace(workspaceId));
    return {};
  });

  server.handle(homebaseGet, async () => readHomebase(await directory()));
  server.handle(homebaseSetUp, async () => setUpHomebase(await directory()));
  server.handle(projectCreate, async (input) => createProject(await directory(), input));
  server.handle(workspaceCreate, async ({ slug }, { paseo }) => {
    const homebase = await directory();
    const path = await workspaceDirectory(homebase, slug);
    const name = slug
      ? (await readHomebase(homebase)).projects.find((each) => each.slug === slug)?.name
      : "Homebase";
    // Each project directory is a Paseo project of its own, under the name its AGENTS.md gives.
    const projectId = await withDaemon(async (daemon) => {
      const { project, error } = await daemon.addProject(path);
      if (!project) throw new Error(error ?? "Paseo could not add the project");
      if (name && !project.projectCustomName) await daemon.renameProject(project.projectId, name);
      return project.projectId;
    });
    const workspace = await paseo.workspaces.create({
      source: { kind: "directory", path, projectId },
    });
    return { workspaceId: workspace.id };
  });
  return () => {
    removeHook();
    cleanup.dispose();
  };
}
