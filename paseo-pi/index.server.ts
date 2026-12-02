import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createActionRouter, serveActions } from "./server/actions.js";
import { consoleLogger } from "./server/logger.js";
import { createPersonalPiProvider } from "./server/provider.js";
import { createViewStore, serveViews } from "./server/views.js";

export default function contribute(server: PluginServerContext) {
  const logger = consoleLogger("personal-pi");
  // One store for the plugin process: the provider's sessions write it, the RPC reads it.
  const views = createViewStore();
  // One router too: the RPC sends actions and form answers through the sessions' channels.
  const actions = createActionRouter({ logger });
  server.registerProvider(createPersonalPiProvider({ views, actions }));
  serveViews(server, views);
  serveActions(server, actions, views, logger);
  return () => {};
}
