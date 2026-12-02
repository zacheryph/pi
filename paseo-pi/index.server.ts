import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createPersonalPiProvider } from "./server/provider.js";
import { createViewStore, serveViews } from "./server/views.js";

export default function contribute(server: PluginServerContext) {
  // One store for the plugin process: the provider's sessions write it, the RPC reads it.
  const views = createViewStore();
  server.registerProvider(createPersonalPiProvider({ views }));
  serveViews(server, views);
  return () => {};
}
