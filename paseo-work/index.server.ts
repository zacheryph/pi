import type { PluginServerContext } from "@getpaseo/plugin/server";

import { createAgentFeed } from "./server/agents.ts";
import { createLinkFeed } from "./server/links.ts";
import { createWorkHub } from "./server/hub.ts";
import { createJiraService } from "./server/jira/service.ts";
import { createTwgClient, createTwgRunner } from "./server/jira/twg.ts";
import { createKeepOpen } from "./server/keep-open.ts";
import { createBlockingPush } from "./server/push.ts";
import { serveWork } from "./server/serve.ts";
import { paseoNativeSource } from "./server/sources/paseo-native.ts";
import { piMetadataSource } from "./server/sources/pi-metadata.ts";
import { workspacePrSource } from "./server/sources/workspace-prs.ts";
import { createWorkspaceFeed } from "./server/workspaces.ts";
import { jiraSettings } from "./shared/jira.ts";

export default function contribute(server: PluginServerContext) {
  const onError = (error: unknown) => console.error("Work:", error);
  const feed = createAgentFeed({ onError });
  const workspaces = createWorkspaceFeed({ onError });
  const hub = createWorkHub({
    feed,
    workspaces,
    sources: [paseoNativeSource(feed), piMetadataSource(feed), workspacePrSource(feed, workspaces)],
    onError,
  });
  // Jira through twg: read only while a client watches `work.tickets`, or when asked
  // (`work.jira.refresh`, `ticket(key)`). The agent hooks do not hold it open.
  const settings = server.registerSettings(jiraSettings);
  const jira = createJiraService({
    client: createTwgClient({
      run: createTwgRunner(),
      config: () => jira.settings(),
    }),
    settings,
    onError,
  });
  // Tickets, agents and pull requests linked both ways, from the feeds the hub holds and the
  // tickets already read: it never reads Jira itself.
  const links = createLinkFeed({ feed, workspaces, jira, onError });
  serveWork(server, hub, jira, links);

  const push = createBlockingPush({
    send: (input) => server.notifications.send(input),
    rows: hub,
    logger: {
      info: (fields, message) => console.info("Work:", message, fields),
      warn: (fields, message) => console.warn("Work:", message, fields),
    },
  });
  // Pushes need the rows while no client is open (a phone is the point), and the server has no
  // `paseo` of its own: the first hook that runs lends it, and the hub holds its feed open from
  // then on (`createKeepOpen`).
  const keep = createKeepOpen<Parameters<typeof hub.watch>[0]>({
    watch: (paseo) => hub.watch(paseo, () => undefined),
    onError,
  });
  const offHooks = [
    server.addHook("agent.create.after", (payload, context) => keep.hook(payload, context)),
    server.addHook("agent.turn.before", (payload, context) => keep.hook(payload, context)),
    server.addHook("agent.permission.before", async (payload, context) => {
      // Paseo alerts for this request itself: the push must not name it.
      try {
        const { agent, request } = payload as {
          agent?: { id?: unknown };
          request?: { id?: unknown };
        };
        if (typeof agent?.id === "string" && typeof request?.id === "string")
          push.alerted(agent.id, request.id);
      } catch (error) {
        onError(error);
      }
      await keep.hook(payload, context);
    }),
  ];
  return async () => {
    push.stop();
    for (const off of offHooks) off();
    keep.close();
    links.close();
    jira.close();
    await hub.close();
  };
}
