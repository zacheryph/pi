import type { PluginServerContext } from "@getpaseo/plugin/server";

import { createAgentFeed } from "./server/agents.ts";
import { createWorkHub } from "./server/hub.ts";
import { serveWork } from "./server/serve.ts";
import { paseoNativeSource } from "./server/sources/paseo-native.ts";
import { piMetadataSource } from "./server/sources/pi-metadata.ts";

export default function contribute(server: PluginServerContext) {
  const onError = (error: unknown) => console.error("Work:", error);
  const feed = createAgentFeed({ onError });
  const hub = createWorkHub({
    feed,
    sources: [paseoNativeSource(feed), piMetadataSource(feed)],
    onError,
  });
  serveWork(server, hub);
  return async () => {
    await hub.close();
  };
}
