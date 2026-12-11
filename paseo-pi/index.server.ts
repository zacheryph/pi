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
import { createBlockingPush } from "./server/push.js";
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
  // Files of deleted or archived agents go as clients list or watch attention.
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
  const stopFollowing = followViews(views, publisher);
  // One notification for each question a session opens for you.
  const push = createBlockingPush({
    send: (input) => server.notifications.send(input),
    store: views,
    logger,
  });
  return () => {
    push.stop();
    stopFollowing();
    publisher.stop();
  };
}
