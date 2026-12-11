/**
 * Rows from what Personal Pi agents owe you: each item of an agent's `pi.attention` metadata
 * (`shared/pi-attention-metadata.ts`, a copy of Personal Pi's contract) becomes an owed row.
 * The metadata stays on the agent after it stops, so a stopped agent's items still show.
 *
 * Replying to and dismissing an item need Personal Pi, which only its own panel can reach: so
 * the rows declare no capabilities and deep-link to Personal Pi's `attention` agent panel,
 * opened on the item (`{ agentId, item: "<viewId>/<id>" }`).
 */
import { readPiAttention } from "../../shared/pi-attention-metadata.ts";
import type { WorkDeepLink, WorkRow } from "../../shared/rows.ts";
import type { AgentFeed, WorkAgent } from "../agents.ts";
import type { AttentionSource } from "./types.ts";

export const PI_SOURCE = "pi";
/** Personal Pi's agent panel for one agent's attention items. */
export const PI_ATTENTION_PANEL = "personal-pi/attention";

/** Where an owed item is replied to and dismissed: Personal Pi's panel, on the item. */
export const piDeepLink = (agentId: string, viewId: string, id: string): WorkDeepLink => ({
  panelId: PI_ATTENTION_PANEL,
  params: { agentId, item: `${viewId}/${id}` },
});

const httpsLink = (link: { url: string; label: string } | undefined) =>
  link && link.url.startsWith("https://") ? { link } : {};

/** One agent's owed rows; none without a `pi.attention` value Work can read. */
export function piRows(agent: WorkAgent): WorkRow[] {
  const attention = readPiAttention(agent.metadata);
  if (!attention) return [];
  return attention.items.map((item) => ({
    key: `${agent.id}/pi/${item.viewId}/${item.id}`,
    agentId: agent.id,
    workspaceId: agent.workspaceId ?? "",
    source: PI_SOURCE,
    kind: "owed",
    title: item.title,
    ...(item.reason ? { reason: item.reason } : {}),
    since: item.since,
    blocking: false,
    ...httpsLink(item.link),
    category: item.category,
    ...(item.state === "stale" ? { stale: true } : {}),
    capabilities: [],
    deepLink: piDeepLink(agent.id, item.viewId, item.id),
  }));
}

export function piMetadataSource(feed: AgentFeed): AttentionSource {
  const rows = () => [...feed.agents().values()].flatMap(piRows);
  return {
    id: PI_SOURCE,
    capabilities: [],
    watch(listener) {
      listener(rows());
      return feed.listen(() => listener(rows()));
    },
  };
}
