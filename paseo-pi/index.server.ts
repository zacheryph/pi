import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createActionRouter, serveActions } from "./server/actions.js";
import { createAttentionPublisher, paseoMetadata } from "./server/attention.js";
import { consoleLogger } from "./server/logger.js";
import { createPersonalPiProvider, PROVIDER_ID } from "./server/provider.js";
import { reopenAgent } from "./server/reopen.js";
import { createViewStore, serveViews } from "./server/views.js";
import { createWorkspaceTitles, paseoWorkspaces } from "./server/workspace-title.js";

export default function contribute(server: PluginServerContext): () => void {
  const logger = consoleLogger("personal-pi");
  // One store for the plugin process: the provider's sessions write it, the RPC reads it.
  const views = createViewStore();
  // One router too: the RPC sends actions and form answers through the sessions' channels.
  const actions = createActionRouter({ logger });
  // What each agent owes, kept in its Paseo metadata, so it still shows once its session stops.
  const attention = createAttentionPublisher({ logger });
  // Each main agent's workspace takes the name Pi gives its session.
  const titles = createWorkspaceTitles({ logger });
  // The provider is never given Paseo's API; this hook is, before any session it could report on.
  server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    attention.connect(paseoMetadata(paseo));
    if (request.provider === PROVIDER_ID) void titles.opening(request, paseoWorkspaces(paseo));
  });
  server.registerProvider(createPersonalPiProvider({ views, actions, attention, titles }));
  serveViews(server, views);
  serveActions(server, actions, views, logger, { reopen: reopenAgent });
  // Paseo requires a cleanup; the provider and RPC end with the plugin's process.
  return () => attention.close();
}
