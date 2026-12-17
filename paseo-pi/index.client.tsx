import { openExternalUrl, type PluginClientContext } from "@getpaseo/plugin/client";
import type { JsonValue } from "@getpaseo/protocol/agent-types";

import { PERSONAL_PI, trackPersonalPiAgents } from "./client/agents.js";
import { createGitPillStore, GIT_SUMMARY, type GitSummaryEvent } from "./client/git.js";
import { createGitPanel } from "./client/git-panel.js";
import { createPiPanel, type RunAction } from "./client/panel.js";
import { actionsRun } from "./shared/actions-rpc.js";
import { viewsWatch } from "./shared/views-rpc.js";

/** The Pi panel's id: `openPanel("pi", …)`. */
const PANEL = "pi";
/** The Git panel's id, and its composer pill's: the agent's pull requests and worktrees. */
const GIT_PANEL = "git";

export default function contribute(client: PluginClientContext) {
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
  // Every agent's `git.summary`, and nothing else, for the Git pills.
  const git = createGitPillStore((onEvent, onClosed) =>
    client.subscribe(
      viewsWatch,
      { ids: [GIT_SUMMARY] },
      (event) => onEvent(event as GitSummaryEvent),
      { onClosed: ({ error }) => onClosed(error) },
    ),
  );

  // Each Personal Pi agent's composer: a "Pi" pill for the panel, and a Git pill while it has
  // active pull requests ("2 PRs · 1 failing") for the Git panel.
  const pills = new Map<string, { updateGit(text: string | null): void }>();
  const refreshGitPills = () => {
    for (const [agentId, pill] of pills) pill.updateGit(git.text(agentId));
  };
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
    let shownGit: string | null | undefined;
    pills.set(agent.id, {
      updateGit(text) {
        if (text === shownGit) return;
        shownGit = text;
        gitPill.update({ visible: text !== null, ...(text ? { label: text } : {}) });
      },
    });
    refreshGitPills();
    return {
      remove() {
        pills.delete(agent.id);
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
  return () => {
    removeGitCommand();
    removeCommand();
    stopTracking();
    stopGitPills();
    git.stop();
    removeGitPanel();
    removePanel();
  };
}
