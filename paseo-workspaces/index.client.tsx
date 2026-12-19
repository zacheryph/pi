import type { PluginClientContext } from "@getpaseo/plugin/client";

import { createArchiver } from "./client/archiver.ts";
import { createHomebase } from "./client/homebase.ts";
import { createHomebaseScreen, HOMEBASE_SCREEN, type CreateWorkspace } from "./client/screen.tsx";
import { createSettings } from "./client/settings.tsx";
import { createSidebar } from "./client/sidebar.tsx";
import type { OpenRow } from "./client/rows.ts";
import {
  archiveList,
  archiveRestore,
  archiveUndo,
  homebaseGet,
  homebaseSetUp,
  hostGet,
  projectCreate,
  workspaceCreate,
} from "./shared/rpc.ts";

const SIDEBAR = "workspaces";

export default function contribute(client: PluginClientContext) {
  // Until it is known, archiving asks first, as it does for a workspace it could not bring back.
  let ownHost: string | null = null;
  const readHost = () =>
    client.rpc(hostGet, {}).then(
      ({ hostId }) => {
        ownHost = hostId;
      },
      () => undefined,
    );
  void readHost();

  const archiver = createArchiver({
    async archive(row) {
      const { error } = await client.paseo.workspaces.ref((row as OpenRow).ref).archive();
      if (error) throw new Error(error);
    },
    undo: async (workspaceId) => {
      await client.rpc(archiveUndo, { workspaceId });
    },
    restore: async (workspaceId) => {
      await client.rpc(archiveRestore, { workspaceId });
    },
    ownHost: () => ownHost,
  });
  const homebase = createHomebase({
    get: () => client.rpc(homebaseGet, {}),
    setUp: () => client.rpc(homebaseSetUp, {}),
    createProject: (input) => client.rpc(projectCreate, input),
  });
  const createWorkspace: CreateWorkspace = async (slug) =>
    (await client.rpc(workspaceCreate, { slug })).workspaceId;
  const openHomebase = () => client.openScreen({ screenId: HOMEBASE_SCREEN });

  const removals = [
    client.addScreen({
      id: HOMEBASE_SCREEN,
      title: "Homebase",
      Component: createHomebaseScreen(homebase, createWorkspace),
    }),
    client.addSidebarView({
      id: SIDEBAR,
      title: "Workspaces",
      description: "Open workspaces by what needs you, with projects in Homebase",
      Component: createSidebar({
        archiver,
        homebase,
        ownHost: () => ownHost,
        openHomebase,
        createWorkspace,
        async listArchived() {
          if (!ownHost) void readHost();
          return client.rpc(archiveList, {});
        },
      }),
    }),
    client.addSettingsScreen({
      id: SIDEBAR,
      title: "Workspaces",
      icon: "House",
      Component: createSettings(homebase),
    }),
    client.addCommandCenterItem({
      id: "open-homebase",
      title: "Open Homebase",
      icon: "House",
      keywords: ["projects", "workspaces"],
      context: "global",
      onSelect: openHomebase,
    }),
    client.addCommandCenterItem({
      id: "toggle-workspaces-sidebar",
      title: "Switch between the Workspaces sidebar and Paseo's",
      icon: "PanelLeft",
      keywords: ["sidebar", "workspaces"],
      context: "global",
      onSelect: () => client.sidebarView.toggle(SIDEBAR),
    }),
  ];
  return () => {
    for (const remove of removals.reverse()) void remove();
    archiver.dispose();
  };
}
