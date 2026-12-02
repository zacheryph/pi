import type { PluginClientContext } from "@getpaseo/plugin/client";

import { PERSONAL_PI, trackPersonalPiAgents } from "./client/agents.js";
import { createPiPanel } from "./client/panel.js";

/** The Pi panel's id: `openPanel("pi", …)`. */
const PANEL = "pi";

export default function contribute(client: PluginClientContext) {
  // An agent panel opens only through `openPanel`: Paseo lists agent panels in no menu.
  const removePanel = client.addAgentPanel({
    id: PANEL,
    title: "Pi",
    icon: "PanelsTopLeft",
    Component: createPiPanel(),
  });
  // A "Pi" pill in the composer of every Personal Pi agent, and nowhere else.
  const stopTracking = trackPersonalPiAgents(client.paseo, (agent) =>
    client.addComposerPill({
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
            client.openPanel(PANEL, { workspaceId: agent.workspaceId, agentId: agent.id }),
        },
      },
    }),
  );
  // The Command Center can open it too; it does nothing on another provider's agent.
  const removeCommand = client.addCommandCenterItem({
    id: "open-pi-panel",
    title: "Open the Pi panel",
    icon: "PanelsTopLeft",
    keywords: ["pi", "views", "todos", "stash", "subagents"],
    context: "agent",
    onSelect({ agent, openPanel }) {
      if (agent.provider === PERSONAL_PI) openPanel(PANEL);
    },
  });
  return () => {
    removeCommand();
    stopTracking();
    removePanel();
  };
}
