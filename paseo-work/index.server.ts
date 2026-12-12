import type { PluginServerContext } from "@getpaseo/plugin/server";

import { createAgentFeed } from "./server/agents.ts";
import { createLinkFeed } from "./server/links.ts";
import { createWorkHub } from "./server/hub.ts";
import { createJiraService } from "./server/jira/service.ts";
import { createTwgClient, createTwgRunner } from "./server/jira/twg.ts";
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

  // Pushes need the rows while no client is open (a phone is the point), and the server has no
  // `paseo` of its own. A hook hands over the same one on every call and it stays usable after
  // the hook returns, so the first hook that runs lends it: the hub holds its feed open from
  // then on. A hook never throws (that would fail the agent's creation) and returns nothing.
  let held: { release(): void } | null = null;
  let closed = false;
  const keepOpen = async (
    _payload: unknown,
    context: { paseo?: Parameters<typeof hub.watch>[0] },
  ) => {
    try {
      if (held || closed || !context?.paseo) return;
      const watch = hub.watch(context.paseo, () => undefined);
      held = watch;
      watch.ready.catch((error: unknown) => {
        onError(error);
        // The feed could not start: the next hook tries again.
        if (held === watch) held = null;
        watch.release();
      });
    } catch (error) {
      onError(error);
    }
  };
  const offHooks = [
    server.addHook("agent.create.after", keepOpen),
    server.addHook("agent.turn.before", keepOpen),
    server.addHook("agent.permission.before", keepOpen),
  ];
  const push = createBlockingPush({
    send: (input) => server.notifications.send(input),
    rows: hub,
    logger: {
      info: (fields, message) => console.info("Work:", message, fields),
      warn: (fields, message) => console.warn("Work:", message, fields),
    },
  });
  return async () => {
    closed = true;
    push.stop();
    for (const off of offHooks) off();
    held?.release();
    links.close();
    jira.close();
    await hub.close();
  };
}
