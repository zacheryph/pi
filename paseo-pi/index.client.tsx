import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { JsonValue } from "@getpaseo/protocol/agent-types";

import { PERSONAL_PI, trackPersonalPiAgents } from "./client/agents.js";
import { createPiPanel } from "./client/panel.js";
import { actionsRun } from "./shared/actions-rpc.js";
import { viewsWatch } from "./shared/views-rpc.js";

/** The Pi panel's id: `openPanel("pi", …)`. */
const PANEL = "pi";

export default function contribute(client: PluginClientContext) {
  // An agent panel opens only through `openPanel`: Paseo lists agent panels in no menu.
  const removePanel = client.addAgentPanel({
    id: PANEL,
    title: "Pi",
    icon: "PanelsTopLeft",
    // Details that a view loads on request (todo.inspect, stash.inspect) run in Pi through the
    // provider. The panel never subscribes to forms.watch: that would take pi-ask's
    // questionnaires away from Pi's dialogs.
    Component: createPiPanel({
      subscribeViews: (agentId, onEvent, onClosed) =>
        client.subscribe(viewsWatch, { agentId }, onEvent, {
          onClosed: ({ error }) => onClosed(error),
        }),
      loadDetail: ({ agentId, action, args }) =>
        client.rpc(actionsRun, { agentId, action, args: args as JsonValue }),
    }),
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
