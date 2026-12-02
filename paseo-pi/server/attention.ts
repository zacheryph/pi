/**
 * Every agent's attention, live from the view store or saved on disk, for the plugin's RPC
 * `attention.list` and its subscription `attention.watch` (contracts in
 * `shared/attention-rpc.ts`).
 *
 * An agent is listed while a Personal Pi session runs for it or it has saved attention. Its
 * entry is live once its latest connected session has sent its views; before that (starting,
 * reloading) and after the agent stopped, it is what was saved.
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";

import { ATTENTION_KINDS } from "../shared/attention.js";
import {
  attentionList,
  attentionWatch,
  type AgentAttention,
  type AttentionEvent,
} from "../shared/attention-rpc.js";
import type { AttentionFiles } from "./attention-files.js";
import type { ViewStore } from "./views.js";

/** One agent's attention now, or undefined when it neither runs nor has anything saved. */
export function agentAttention(
  store: ViewStore,
  files: AttentionFiles,
  agentId: string,
): AgentAttention | undefined {
  const sessions = store.list({ agentId });
  const latest = sessions.at(-1);
  const connected = sessions.filter(({ sessionId }) => store.isConnected(sessionId)).at(-1);
  if (connected)
    return {
      agentId,
      state: "live",
      running: true,
      sessionId: connected.sessionId,
      views: connected.views.filter((view) => ATTENTION_KINDS.includes(view.kind)),
    };
  const saved = files.get(agentId);
  if (!saved && !latest) return undefined;
  return {
    agentId,
    state: "saved",
    running: latest !== undefined,
    sessionId: latest?.sessionId ?? null,
    ...(saved ? { savedAt: saved.savedAt } : {}),
    views: saved?.views ?? [],
  };
}

/** Every agent the filter selects that runs or has saved attention, by id. */
export function listAttention(
  store: ViewStore,
  files: AttentionFiles,
  filter: { agentId?: string } = {},
): AgentAttention[] {
  const ids = new Set<string>();
  for (const { agentId } of store.list(filter)) if (agentId !== null) ids.add(agentId);
  for (const { agentId } of files.list())
    if (filter.agentId === undefined || filter.agentId === agentId) ids.add(agentId);
  return [...ids]
    .sort()
    .map((agentId) => agentAttention(store, files, agentId))
    .filter((entry): entry is AgentAttention => entry !== undefined);
}

/**
 * Hear what changes in the attention of the agents the filter selects: first an `agent` event
 * for each one now, then one each time an agent's entry changes, and `removed` when it goes.
 * Returns the unsubscribe.
 */
export function watchAttention(
  store: ViewStore,
  files: AttentionFiles,
  filter: { agentId?: string },
  listener: (event: AttentionEvent) => void,
): () => void {
  /** What the listener last heard of each agent. */
  const heard = new Map<string, string>();
  const report = (agentId: string) => {
    if (filter.agentId !== undefined && filter.agentId !== agentId) return;
    const entry = agentAttention(store, files, agentId);
    if (!entry) {
      if (heard.delete(agentId)) listener({ type: "removed", agentId });
      return;
    }
    const key = JSON.stringify(entry);
    if (heard.get(agentId) === key) return;
    heard.set(agentId, key);
    listener({ type: "agent", ...entry });
  };
  for (const entry of listAttention(store, files, filter)) {
    heard.set(entry.agentId, JSON.stringify(entry));
    listener({ type: "agent", ...entry });
  }
  const offViews = store.watch(filter, (event) => {
    if (event.agentId !== null) report(event.agentId);
  });
  const offFiles = files.watch(report);
  return () => {
    offViews();
    offFiles();
  };
}

/** The part of the plugin's server context that serves RPC and subscriptions. */
export type AttentionRpcServer = Pick<PluginServerContext, "handle">;

/** Serve `attention.list` and `attention.watch`. */
export function serveAttention(
  server: AttentionRpcServer,
  store: ViewStore,
  files: AttentionFiles,
): void {
  server.handle(attentionList, (input) => ({ agents: listAttention(store, files, input) }));
  server.handle(attentionWatch, (input, { push, signal }) => {
    if (signal.aborted) return;
    const off = watchAttention(store, files, input, (event) => {
      // An event pushed after the subscriber left is dropped; nothing to report.
      push(event).catch(() => undefined);
    });
    signal.addEventListener("abort", off, { once: true });
  });
}
