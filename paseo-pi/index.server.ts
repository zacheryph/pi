import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createActionRouter, serveActions } from "./server/actions.js";
import { createAttentionPruner, serveAttention } from "./server/attention.js";
import { createAttentionFiles } from "./server/attention-files.js";
import {
  capturePaseo,
  createMetadataPublisher,
  followViews,
  type MetadataPaseo,
} from "./server/attention-publisher.js";
import { consoleLogger } from "./server/logger.js";
import { createPersonalPiProvider } from "./server/provider.js";
import { reopenAgent } from "./server/reopen.js";
import { createViewStore, serveViews } from "./server/views.js";

export default function contribute(server: PluginServerContext) {
  const logger = consoleLogger("personal-pi");
  // One store for the plugin process: the provider's sessions write it, the RPC reads it.
  const views = createViewStore();
  // One router too: the RPC sends actions and form answers through the sessions' channels.
  const actions = createActionRouter({ logger });
  // What each agent owes, saved as its sessions report it, so it still shows once they stop.
  const attention = createAttentionFiles({ logger });
  server.registerProvider(createPersonalPiProvider({ views, actions, attention }));
  serveViews(server, views);
  serveActions(server, actions, views, logger, { reopen: reopenAgent });
  // Files of deleted or archived agents go as the Attention panel subscribes to an agent.
  serveAttention(server, views, attention, {
    prune: createAttentionPruner(views, attention, { logger }),
  });
  // What each agent owes, as its `pi.attention` metadata. The provider has no Paseo API of its
  // own: it borrows the one the `agent.open.before` hook hands over, which runs before every
  // session opens, so it is there again after a plugin reload before any session can publish.
  let paseo: MetadataPaseo | null = null;
  const publisher = createMetadataPublisher({ getPaseo: () => paseo, logger });
  server.addHook(
    "agent.open.before",
    capturePaseo<MetadataPaseo>((captured) => {
      paseo = captured;
      publisher.paseoReady();
    }, logger),
  );
  // An archived agent's last write is behind it: nothing more is held for it.
  server.addHook("agent.archive.after", async (payload) => {
    try {
      const id = (payload as { agent?: { id?: unknown } } | undefined)?.agent?.id;
      if (typeof id === "string") publisher.forget(id);
    } catch (error) {
      logger.warn({ err: error }, "Personal Pi could not forget an archived agent");
    }
  });
  const stopFollowing = followViews(views, publisher);
  return () => {
    // Paseo can dispose the plugin before the sessions close: what ended with their processes
    // must not stay on the agents as live.
    stopFollowing({ settle: true });
    publisher.stop();
  };
}
