import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createActionRouter, serveActions } from "./server/actions.js";
import { createAttentionPublisher, paseoMetadata } from "./server/attention.js";
import { consoleLogger } from "./server/logger.js";
import { createPersonalPiProvider } from "./server/provider.js";
import { reopenAgent } from "./server/reopen.js";
import { createViewStore, serveViews } from "./server/views.js";

export default function contribute(server: PluginServerContext): () => void {
  const logger = consoleLogger("personal-pi");
  // One store for the plugin process: the provider's sessions write it, the RPC reads it.
  const views = createViewStore();
  // One router too: the RPC sends actions and form answers through the sessions' channels.
  const actions = createActionRouter({ logger });
  // What each agent owes, kept in its Paseo metadata, so it still shows once its session stops.
  const attention = createAttentionPublisher({ logger });
  // The provider is never given Paseo's API; this hook is, before any session it could report on.
  server.addHook("agent.open.before", async (_request, { paseo }) => {
    attention.connect(paseoMetadata(paseo));
  });
  server.registerProvider(createPersonalPiProvider({ views, actions, attention }));
  serveViews(server, views);
  serveActions(server, actions, views, logger, { reopen: reopenAgent });
  // Paseo requires a cleanup; the provider and RPC end with the plugin's process.
  return () => attention.close();
}
