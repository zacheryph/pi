import {
  openExternalUrl,
  type PluginClientContext,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import { useSyncExternalStore } from "react";
import { Text, View } from "react-native";

import { PERSONAL_PI, trackPersonalPiAgents } from "./client/agents.js";
import { agentPillText, agentRows, countText } from "./client/attention-model.js";
import {
  ATTENTION_PANEL,
  attentionPanelParams,
  createAttentionPanel,
} from "./client/attention-panel.js";
import type { AttentionActions } from "./client/attention-pane.js";
import { ATTENTION_SCREEN, createAttentionScreen } from "./client/attention-screen.js";
import { createAttentionStore, type AttentionStore } from "./client/attention-store.js";
import { createGitPillStore, GIT_SUMMARY, type GitSummaryEvent } from "./client/git.js";
import { createGitPanel } from "./client/git-panel.js";
import { keepWatching } from "./client/live.js";
import { createPiPanel, type RunAction } from "./client/panel.js";
import { actionsRun, formsAnswer, formsWatch } from "./shared/actions-rpc.js";
import { attentionWatch } from "./shared/attention-rpc.js";
import { viewsWatch } from "./shared/views-rpc.js";

/** The Pi panel's id: `openPanel("pi", …)`. */
const PANEL = "pi";
/** The Git panel's id, and its composer pill's: the agent's pull requests and worktrees. */
const GIT_PANEL = "git";
/** The composer pill that says how much an agent needs you. */
const ATTENTION_PILL = "attention";

export default function contribute(client: PluginClientContext) {
  // Every agent's attention, for as long as the plugin runs here: the sidebar's count, the
  // Attention screen and the composer pills read it.
  const attention = createAttentionStore((onEvent, onClosed) =>
    client.subscribe(attentionWatch, {}, onEvent, { onClosed: ({ error }) => onClosed(error) }),
  );
  // This client answers pi-ask's questionnaires, on the Attention screen, so it holds
  // `forms.watch` for every agent for as long as it runs, not only while the screen is open:
  // while any client does, questionnaires come to Paseo (counted in the sidebar, pushed, and on
  // the screen); once none does, pi-ask asks through Pi's dialogs, which Paseo shows as
  // permission requests in the agent. Either way somebody shows them.
  const stopAnswering = keepWatching(
    (_onEvent, onClosed) =>
      client.subscribe(formsWatch, {}, () => undefined, {
        onClosed: ({ error }) => onClosed(error),
      }),
    { reset: () => undefined, event: () => undefined, status: () => undefined },
  );

  // What the Attention screen and panel run: Personal Pi's own RPC, by agent id.
  const attentionActions: AttentionActions = {
    run: ({ agentId, action, args }) =>
      client.rpc(actionsRun, {
        agentId,
        action,
        ...(args === undefined ? {} : { args: args as JsonValue }),
      }),
    answer: (input) => client.rpc(formsAnswer, input as never),
    openUrl: (url) => void openExternalUrl(url).catch(() => undefined),
  };
  const removeScreen = client.addScreen({
    id: ATTENTION_SCREEN,
    title: "Attention",
    Component: createAttentionScreen(attention, attentionActions),
  });
  const removeSidebarItem = client.addSidebarHeaderItem({
    id: ATTENTION_SCREEN,
    title: "Attention",
    Component: createSidebarItem(attention),
  });
  // A tap on a question's push opens it on the screen; anything else opens its agent.
  const removeOpen = client.onNotificationOpen(({ event, navigation, openScreen }) => {
    const data = event.data ?? {};
    if (data.kind === "question" && typeof data.key === "string")
      openScreen({ screenId: ATTENTION_SCREEN, params: { item: data.key } });
    else if (typeof data.agentId === "string") navigation.openAgent({ agentId: data.agentId });
    // Not ours to read: Paseo falls back to the notification's own target.
    else throw new Error("Personal Pi does not know this notification");
  });

  // An agent panel opens only through `openPanel`: Paseo lists agent panels in no menu.
  const runAction: RunAction = ({ agentId, action, args }) =>
    client.rpc(actionsRun, { agentId, action, args: args as JsonValue });
  const removePanel = client.addAgentPanel({
    id: PANEL,
    title: "Pi",
    icon: "PanelsTopLeft",
    locations: ["explorer"],
    // Loaded details and subagent Stop run in Pi through the provider.
    Component: createPiPanel({
      subscribeViews: (agentId, onEvent, onClosed) =>
        client.subscribe(viewsWatch, { agentId }, onEvent, {
          onClosed: ({ error }) => onClosed(error),
        }),
      loadDetail: runAction,
      runAction,
    }),
  });

  // pi-git's pull requests and worktrees have a panel of their own, opened by the Git pill.
  const openUrl = (url: string) => void openExternalUrl(url).catch(() => undefined);
  const removeGitPanel = client.addAgentPanel({
    id: GIT_PANEL,
    title: "Git",
    icon: "GitPullRequest",
    locations: ["explorer"],
    Component: createGitPanel({
      subscribeViews: (agentId, ids, onEvent, onClosed) =>
        client.subscribe(viewsWatch, { agentId, ids: [...ids] }, onEvent, {
          onClosed: ({ error }) => onClosed(error),
        }),
      loadDetail: runAction,
      openUrl,
    }),
  });
  // One agent's attention items, in the screen's reading pane, opened on the item its `item`
  // param names: another plugin opens `personal-pi/attention` with `{ agentId, item }` for an item
  // it cannot reply to or dismiss itself.
  const removeAttentionPanel = client.addAgentPanel({
    id: ATTENTION_PANEL,
    title: "Attention",
    icon: "Inbox",
    locations: ["explorer"],
    params: attentionPanelParams,
    Component: createAttentionPanel(attention, attentionActions),
  });
  // Every agent's `git.summary`, and nothing else, for the Git pills.
  const git = createGitPillStore((onEvent, onClosed) =>
    client.subscribe(
      viewsWatch,
      { ids: [GIT_SUMMARY] },
      (event) => onEvent(event as GitSummaryEvent),
      { onClosed: ({ error }) => onClosed(error) },
    ),
  );

  // Each Personal Pi agent's composer: a "Pi" pill for the panel, a Git pill while it has
  // active pull requests ("2 PRs · 1 failing") for the Git panel, and one that says what the
  // agent needs from you (shown only while it needs something) and opens it on the screen.
  const pills = new Map<
    string,
    { update(text: string | null): void; updateGit(text: string | null): void }
  >();
  const refreshPills = () => {
    const { entries } = attention.get();
    for (const [agentId, pill] of pills) {
      const entry = entries.get(agentId);
      pill.update(entry ? agentPillText(agentRows(entry)) : null);
    }
  };
  const refreshGitPills = () => {
    for (const [agentId, pill] of pills) pill.updateGit(git.text(agentId));
  };
  const stopPills = attention.listen(refreshPills);
  const stopGitPills = git.listen(refreshGitPills);
  const stopTracking = trackPersonalPiAgents(client.paseo, (agent) => {
    const panel = client.addComposerPill({
      id: PANEL,
      workspaceId: agent.workspaceId,
      agentId: agent.id,
      button: {
        title: "Open the Pi panel",
        label: "Pi",
        icon: "PanelsTopLeft",
        behavior: {
          kind: "action",
          onPress: () =>
            client.openPanel(PANEL, {
              workspaceId: agent.workspaceId,
              agentId: agent.id,
              location: "explorer",
            }),
        },
      },
    });
    const gitPill = client.addComposerPill({
      id: GIT_PANEL,
      workspaceId: agent.workspaceId,
      agentId: agent.id,
      button: {
        title: "Open the Git panel: pull requests and worktrees",
        label: "PRs",
        icon: "GitPullRequest",
        visible: false,
        behavior: {
          kind: "action",
          onPress: () =>
            client.openPanel(GIT_PANEL, {
              workspaceId: agent.workspaceId,
              agentId: agent.id,
              location: "explorer",
            }),
        },
      },
    });
    let shown: string | null | undefined;
    let shownGit: string | null | undefined;
    const needs = client.addComposerPill({
      id: ATTENTION_PILL,
      workspaceId: agent.workspaceId,
      agentId: agent.id,
      button: {
        title: "What this agent needs from you",
        label: "Needs you",
        icon: "Inbox",
        visible: false,
        behavior: {
          kind: "action",
          onPress: () => {
            const entry = attention.get().entries.get(agent.id);
            const first = entry ? agentRows(entry).rows[0] : undefined;
            client.openScreen({
              screenId: ATTENTION_SCREEN,
              params: first ? { item: first.key } : {},
            });
          },
        },
      },
    });
    pills.set(agent.id, {
      update(text) {
        if (text === shown) return;
        shown = text;
        needs.update({ visible: text !== null, ...(text ? { label: text } : {}) });
      },
      updateGit(text) {
        if (text === shownGit) return;
        shownGit = text;
        gitPill.update({ visible: text !== null, ...(text ? { label: text } : {}) });
      },
    });
    refreshPills();
    refreshGitPills();
    return {
      remove() {
        pills.delete(agent.id);
        needs.remove();
        gitPill.remove();
        panel.remove();
      },
    };
  });
  // The Command Center can open the panel too; it does nothing on another provider's agent.
  const removeCommand = client.addCommandCenterItem({
    id: "open-pi-panel",
    title: "Open the Pi panel",
    icon: "PanelsTopLeft",
    keywords: ["pi", "views", "todos", "stash", "subagents"],
    context: "agent",
    onSelect({ agent, openPanel }) {
      if (agent.provider === PERSONAL_PI) openPanel(PANEL, { location: "explorer" });
    },
  });
  const removeGitCommand = client.addCommandCenterItem({
    id: "open-git-panel",
    title: "Open the Git panel",
    icon: "GitPullRequest",
    keywords: ["git", "pull requests", "prs", "worktrees", "branches", "pi"],
    context: "agent",
    onSelect({ agent, openPanel }) {
      if (agent.provider === PERSONAL_PI) openPanel(GIT_PANEL, { location: "explorer" });
    },
  });
  const removeAgentAttentionCommand = client.addCommandCenterItem({
    id: "open-attention-panel",
    title: "Open the Attention panel",
    icon: "Inbox",
    keywords: ["attention", "inbox", "questions", "waiting", "reviews", "reply", "pi"],
    context: "agent",
    onSelect({ agent, openPanel }) {
      if (agent.provider === PERSONAL_PI) openPanel(ATTENTION_PANEL, { location: "explorer" });
    },
  });
  const removeAttentionCommand = client.addCommandCenterItem({
    id: "open-attention",
    title: "Open Attention",
    icon: "Inbox",
    keywords: ["attention", "inbox", "questions", "waiting", "reviews", "pi"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: ATTENTION_SCREEN });
    },
  });
  return () => {
    removeAttentionCommand();
    removeAgentAttentionCommand();
    removeGitCommand();
    removeCommand();
    stopTracking();
    stopGitPills();
    stopPills();
    git.stop();
    removeAttentionPanel();
    removeGitPanel();
    removePanel();
    removeOpen();
    removeSidebarItem();
    removeScreen();
    stopAnswering();
    attention.stop();
  };
}

/** The sidebar's "Attention" row, with how many items need you. */
function createSidebarItem(store: AttentionStore) {
  return function AttentionSidebarItem(props: PluginSidebarItemProps) {
    const { list } = useSyncExternalStore(store.listen, store.get);
    const count = countText(list);
    const { colors } = props.theme;
    return (
      <SidebarRow
        icon="Inbox"
        label="Attention"
        active={props.currentScreen?.screenId === ATTENTION_SCREEN}
        onPress={() => props.openScreen({ screenId: ATTENTION_SCREEN })}
        trailing={
          count ? (
            <View
              testID="personal-pi-attention-count"
              style={{
                minWidth: 20,
                paddingHorizontal: 6,
                borderRadius: 999,
                backgroundColor: list.blocking ? colors.statusDanger : colors.surface2,
                alignItems: "center",
              }}
            >
              <Text
                style={{
                  color: list.blocking ? colors.accentForeground : colors.foreground,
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
