import type {
  PluginClientContext,
  PluginSidebarItemProps,
  PluginScreenProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useSyncExternalStore } from "react";
import type { CaptureDraftInput, Placement } from "./shared/models.ts";
import {
  captureGet,
  captureSave,
  captureWatch,
  ideasArchive,
  ideasCreate,
  ideasList,
  ideasGet,
  ideasLaunch,
  ideasRecover,
  launchDraftGet,
  launchDraftSave,
  launchDraftWatch,
  providerChoices,
  ideasRestore,
  ideasRefresh,
  ideasWatch,
  workspaceGet,
  workspacesList,
} from "./shared/rpc.ts";
import { Capture, type CaptureSession } from "./client/capture.tsx";
import { createDraft, unwrap, type DraftController } from "./client/draft.ts";
import { createList } from "./client/list.ts";
import { keepWatching } from "./client/watch.ts";
import { createIdeasScreen } from "./client/screen.tsx";
import { createLaunch, type LaunchController } from "./client/launch-state.ts";
import { LaunchForm, type LaunchActions } from "./client/launch.tsx";
import type { LoadWorkspaces, ResolveWorkspace } from "./client/ui.tsx";

/** The seedling marks captured ideas in the sidebar and Command Center. */
const IDEAS_ICON = {
  svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">
  <path d="M16 28V16M16 22C8 22 5 17 5 10c7 0 11 4 11 12ZM16 16C16 8 20 4 27 4c0 7-4 12-11 12ZM10 28h12" />
</svg>`,
};

/** All durable state is read/written through the server; these controllers hold transient views. */
export default function contribute(client: PluginClientContext) {
  let session: CaptureSession | null = null;
  let disposed = false;
  let creating: CaptureSession | null = null;
  const listeners = new Set<() => void>();
  const launches = new Map<string, LaunchController>();
  const review = (id: string) => client.openScreen({ screenId: "ideas", params: { idea: id } });
  const drafts = new Map<string, DraftController<CaptureDraftInput>>();
  let stopCapture: (() => void) | undefined;
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const listen = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const loadWorkspaces: LoadWorkspaces = async (input) =>
    unwrap(await client.rpc(workspacesList, { ...input, limit: 30 }));
  const resolveWorkspace: ResolveWorkspace = async (workspaceId) =>
    unwrap(await client.rpc(workspaceGet, { workspaceId }));
  const lists = createList({
    load: async (input) => unwrap(await client.rpc(ideasList, input)),
    watch(input, event, closed) {
      return client.subscribe(
        ideasWatch,
        input,
        (value) => {
          if (value.type === "error") closed(new Error(value.error.message));
          else event(value);
        },
        { onClosed: ({ error }) => closed(error) },
      );
    },
  });
  const openCapture = (placement: Placement = { projectId: null, workspaceId: null }) => {
    if (disposed || session) return;
    const key = placement.workspaceId ? `workspace:${placement.workspaceId}` : "global";
    let controller = drafts.get(key);
    if (!controller) {
      controller = createDraft({
        get: async () => {
          const draft = unwrap(await client.rpc(captureGet, { key }));
          return {
            revision: draft.revision,
            value: {
              text: draft.text,
              placement: draft.updatedAt === null ? placement : draft.placement,
            },
          };
        },
        save: async (draft, expectedRevision) => {
          const saved = unwrap(await client.rpc(captureSave, { key, expectedRevision, draft }));
          return {
            revision: saved.revision,
            value: { text: saved.text, placement: saved.placement },
          };
        },
      });
      drafts.set(key, controller);
    }
    session = { key, controller };
    emit();
    const active = controller;
    void active.load();
    stopCapture = keepWatching(
      (closed) =>
        client.subscribe(
          captureWatch,
          { key },
          (event) => {
            if (event.type === "snapshot" && creating?.key !== key)
              active.receive({
                revision: event.draft.revision,
                value: {
                  text: event.draft.text,
                  placement: event.draft.updatedAt === null ? placement : event.draft.placement,
                },
              });
            else if (event.type === "error") closed(new Error(event.error.message));
          },
          { onClosed: ({ error }) => closed(error) },
        ),
      () => {
        if (creating?.key !== key) void active.load();
      },
    );
  };
  const closeCapture = async () => {
    if (!session) return true;
    if (session.controller.get().dirty && !(await session.controller.flush())) return false;
    stopCapture?.();
    stopCapture = undefined;
    session = null;
    emit();
    return true;
  };
  const saveCapture = async (reviewAfter = false) => {
    let createdId: string | undefined;
    const current = session;
    if (!current || creating) return false;
    creating = current;
    try {
      if (!(await current.controller.flush())) return false;
      const draft = current.controller.get();
      if (!draft.value) return false;
      const created = unwrap(
        await client.rpc(ideasCreate, {
          ...draft.value,
          captureKey: current.key,
          captureRevision: draft.revision,
        }),
      );
      createdId = created.id;
    } catch (error) {
      current.controller.reject(error);
      return false;
    } finally {
      creating = null;
    }
    // create atomically clears this draft. Forget the old edit controller after acknowledgement.
    stopCapture?.();
    stopCapture = undefined;
    current.controller.dispose();
    drafts.delete(current.key);
    if (session === current) {
      session = null;
      emit();
    }
    if (reviewAfter && createdId) review(createdId);
    return true;
  };
  const launchActions: LaunchActions = {
    loadWorkspaces,
    resolveWorkspace,
    choices: async (input) => unwrap(await client.rpc(providerChoices, input)),
    back: () => client.openScreen({ screenId: "ideas" }),
    controller(id) {
      let controller = launches.get(id);
      if (!controller) {
        controller = createLaunch({
          getDraft: async () => unwrap(await client.rpc(launchDraftGet, { id })),
          saveDraft: async (draft, expectedRevision) =>
            unwrap(await client.rpc(launchDraftSave, { id, expectedRevision, draft })),
          detail: async () => unwrap(await client.rpc(ideasGet, { id })),
          refresh: async () => unwrap(await client.rpc(ideasRefresh, { id })),
          launch: async (expectedRevision) =>
            unwrap(await client.rpc(ideasLaunch, { id, expectedRevision })),
          recover: async () => unwrap(await client.rpc(ideasRecover, { id })),
          watch(event, closed) {
            return client.subscribe(
              launchDraftWatch,
              { id },
              (value) => {
                if (value.type === "error") closed(new Error(value.error.message));
                else event(value.draft);
              },
              { onClosed: ({ error }) => closed(error) },
            );
          },
        });
        launches.set(id, controller);
      }
      return controller;
    },
  };
  const ListScreen = createIdeasScreen(lists, {
    resolveWorkspace,
    review,
    refresh: async (id) => unwrap(await client.rpc(ideasRefresh, { id })),
    capture: () => openCapture(),
    archive: async (id) => {
      unwrap(await client.rpc(ideasArchive, { id }));
    },
    restore: async (id) => {
      unwrap(await client.rpc(ideasRestore, { id }));
    },
  });
  function Screen(props: PluginScreenProps) {
    return props.params.idea ? (
      <LaunchForm
        key={props.params.idea}
        id={props.params.idea}
        actions={launchActions}
        host={props}
      />
    ) : (
      <ListScreen {...props} />
    );
  }
  function Sidebar(props: PluginSidebarItemProps) {
    const current = useSyncExternalStore(listen, () => session);
    return (
      <>
        <SidebarRow
          icon={IDEAS_ICON}
          label="Ideas"
          active={props.currentScreen?.screenId === "ideas"}
          onPress={() => props.openScreen({ screenId: "ideas" })}
        />
        <Capture
          session={current}
          colors={props.theme.colors}
          loadWorkspaces={loadWorkspaces}
          resolveWorkspace={resolveWorkspace}
          onClose={closeCapture}
          onSave={saveCapture}
        />
      </>
    );
  }
  const remove = [
    client.addScreen({ id: "ideas", title: "Ideas", Component: Screen }),
    client.addSidebarHeaderItem({ id: "ideas", title: "Ideas", Component: Sidebar }),
    client.addCommandCenterItem({
      id: "new-idea",
      title: "Ideas: New idea without a workspace",
      icon: IDEAS_ICON,
      keywords: ["capture", "thought"],
      context: "global",
      onSelect: () => openCapture(),
    }),
    client.addCommandCenterItem({
      id: "new-workspace-idea",
      title: "Ideas: New idea for this workspace",
      icon: IDEAS_ICON,
      keywords: ["capture", "thought"],
      context: "workspace",
      onSelect: ({ workspace }) =>
        openCapture({ workspaceId: workspace.id, projectId: workspace.projectId }),
    }),
  ];
  return () => {
    disposed = true;
    stopCapture?.();
    for (const stop of remove) void stop();
    for (const draft of drafts.values()) draft.dispose();
    for (const launch of launches.values()) launch.dispose();
    launches.clear();
    drafts.clear();
    listeners.clear();
    lists.stop();
  };
}
