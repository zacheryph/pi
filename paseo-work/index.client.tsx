import {
  openExternalUrl,
  type PluginClientContext,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useSyncExternalStore } from "react";
import { Text, View } from "react-native";

import { trackAgents } from "./client/agents.ts";
import {
  agentPillText,
  agentRows,
  countText,
  notificationTarget,
  pillParams,
} from "./client/model.ts";
import type { WorkActions } from "./client/pane.tsx";
import { createWorkScreen, WORK_SCREEN } from "./client/screen.tsx";
import { WorkSettings } from "./client/settings.tsx";
import { createWorkStore, type WorkStore } from "./client/store.ts";
import { createSignIn } from "./client/sign-in.ts";
import { createTerminalLauncher } from "./client/terminal.ts";
import { createStartSheet, newIdempotencyKey } from "./client/start.ts";
import { listProviderOptions, listWorkspaceOptions } from "./client/start-paseo.ts";
import { createTicketSource } from "./client/tickets.ts";
import type { TicketActions } from "./client/tickets-section.tsx";
import { workTickets, workJiraRefresh } from "./shared/jira.ts";
import { workAnswer, workRun, workWatch } from "./shared/rows.ts";
import { workTicketPrompt, workTicketStart } from "./shared/start.ts";

/** The composer pill that says how much an agent needs you. */
const NEEDS_PILL = "needs-you";

export default function contribute(client: PluginClientContext) {
  // Every row, for as long as the plugin runs here: the sidebar's count and the screen read it.
  const store = createWorkStore((onEvent, onClosed) =>
    client.subscribe(workWatch, {}, onEvent, { onClosed: ({ error }) => onClosed(error) }),
  );
  const actions: WorkActions = {
    answer: (key, response) => client.rpc(workAnswer, { key, response }),
    run: (key, action, args) =>
      client.rpc(workRun, { key, action, ...(args === undefined ? {} : { args }) }),
    openUrl: (url) => void openExternalUrl(url).catch(() => undefined),
    // Another plugin's panel, in the row's workspace: `personal-pi/attention` on the item.
    openDeepLink: ({ workspaceId, deepLink }) => {
      if (workspaceId)
        client.workspaceLayout(workspaceId).open({
          panelId: deepLink.panelId,
          params: deepLink.params,
        });
    },
  };
  // My Jira tickets: watched only while a Work screen is open here. Signing in opens a terminal
  // in the workspace last used and shows it; when the terminal ends, Jira is read once.
  const navigation: TicketActions["navigation"] = {};
  const refreshTickets = () => client.rpc(workJiraRefresh, {});
  const tickets: TicketActions = {
    source: createTicketSource((onEvent, onClosed) =>
      client.subscribe(workTickets, {}, onEvent, { onClosed: ({ error }) => onClosed(error) }),
    ),
    signIn: createSignIn({
      launch: createTerminalLauncher(client.paseo, {
        openTerminal(workspaceId, terminalId) {
          // Show the workspace even when its terminal tab cannot be opened: the terminal is in it.
          try {
            client
              .workspaceLayout(workspaceId)
              .open({ panelId: "paseo/terminal", params: { terminalId } });
          } finally {
            navigation.openWorkspace?.(workspaceId);
          }
        },
      }),
      refresh: refreshTickets,
    }),
    navigation,
    start: createStartSheet({
      workspaces: () => listWorkspaceOptions(client.paseo),
      providers: (directory) => listProviderOptions(client.paseo, directory),
      start: (request) => client.rpc(workTicketStart, request),
      prompt: (key) => client.rpc(workTicketPrompt, { key }),
      newKey: newIdempotencyKey,
      onStarted: ({ agentId }) => navigation.openAgent?.(agentId),
      // A start that ended after its sheet was closed: do not lose what it made.
      onOrphan: (result) =>
        console.warn("Work: a start finished after its sheet was closed", result),
    }),
    refresh: refreshTickets,
    openUrl: (url) => actions.openUrl(url),
  };
  const removeScreen = client.addScreen({
    id: WORK_SCREEN,
    title: "Work",
    Component: createWorkScreen(store, actions, tickets),
  });
  const removeSettings = client.addSettingsScreen({
    id: "work",
    title: "Work",
    icon: "Inbox",
    Component: WorkSettings,
  });
  const removeSidebarItem = client.addSidebarHeaderItem({
    id: WORK_SCREEN,
    title: "Work",
    Component: createSidebarItem(store),
  });
  const removeCommand = client.addCommandCenterItem({
    id: "open-work",
    title: "Open Work",
    icon: "Inbox",
    keywords: ["work", "attention", "inbox", "questions", "permissions", "waiting", "owed"],
    context: "global",
    onSelect(context) {
      context.openScreen({ screenId: WORK_SCREEN });
    },
  });
  // A tap on a push for a row opens it on the screen; anything else opens its agent.
  const removeOpen = client.onNotificationOpen((context) => {
    const target = notificationTarget(context.event.data);
    if (target?.type === "row")
      context.openScreen({ screenId: WORK_SCREEN, params: { item: target.key } });
    else if (target) context.navigation.openAgent({ agentId: target.agentId });
    // Not ours to read: Paseo falls back to the notification's own target.
    else throw new Error("Work does not know this notification");
  });

  // Every agent's composer, whatever its provider: a pill that says how much the agent needs
  // from you, shown only while it has rows, and opens the screen on its first.
  const pills = new Map<string, { update(text: string | null): void }>();
  const refreshPills = () => {
    const { rows } = store.get();
    for (const [agentId, pill] of pills)
      pill.update(agentPillText(agentRows(rows.values(), agentId)));
  };
  const stopPills = store.listen(refreshPills);
  const stopTracking = trackAgents(client.paseo, (agent) => {
    let shown: string | null | undefined;
    const needs = client.addComposerPill({
      id: NEEDS_PILL,
      workspaceId: agent.workspaceId,
      agentId: agent.id,
      button: {
        title: "What this agent needs from you",
        label: "Needs you",
        icon: "Inbox",
        visible: false,
        behavior: {
          kind: "action",
          onPress: () =>
            client.openScreen({
              screenId: WORK_SCREEN,
              params: pillParams(agentRows(store.get().rows.values(), agent.id)),
            }),
        },
      },
    });
    pills.set(agent.id, {
      update(text) {
        if (text === shown) return;
        shown = text;
        needs.update({ visible: text !== null, ...(text ? { label: text } : {}) });
      },
    });
    refreshPills();
    return {
      remove() {
        pills.delete(agent.id);
        needs.remove();
      },
    };
  });
  return () => {
    stopTracking();
    stopPills();
    void removeOpen();
    void removeCommand();
    void removeSettings();
    void removeSidebarItem();
    void removeScreen();
    store.stop();
    tickets.signIn.stop();
    tickets.start.close();
    tickets.source.stop();
  };
}

/** The sidebar's "Work" row, with how many rows need you: red while an agent waits on you. */
function createSidebarItem(store: WorkStore) {
  return function WorkSidebarItem(props: PluginSidebarItemProps) {
    const { list } = useSyncExternalStore(store.listen, store.get);
    const count = countText(list);
    const { colors } = props.theme;
    const blocking = list.blocking > 0;
    return (
      <SidebarRow
        icon="Inbox"
        label="Work"
        active={props.currentScreen?.screenId === WORK_SCREEN}
        onPress={() => props.openScreen({ screenId: WORK_SCREEN })}
        trailing={
          count ? (
            <View
              testID="work-count"
              style={{
                minWidth: 20,
                paddingHorizontal: 6,
                borderRadius: 999,
                backgroundColor: blocking ? colors.statusDanger : colors.surface2,
                alignItems: "center",
              }}
            >
              <Text
                style={{
                  color: blocking ? colors.accentForeground : colors.foreground,
                  fontSize: 11,
                  fontWeight: "600",
                }}
              >
                {count}
              </Text>
            </View>
          ) : null
        }
      />
    );
  };
}
