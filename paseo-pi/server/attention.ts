/**
 * Every agent's attention, live from the view store or saved on disk, for the plugin's RPC
 * `attention.list` and its subscription `attention.watch` (contracts in
 * `shared/attention-rpc.ts`).
 *
 * An agent is listed while a Personal Pi session runs for it or it has saved attention. Its
 * entry is live once its latest connected session has sent its views; before that (starting,
 * reloading) and after the agent stopped, it is what was saved.
 *
 * Saved attention outlives its agent unless something removes it, so the RPC asks the daemon
 * about each agent that has a file and no session (`createAttentionPruner`): before it answers
 * `attention.list`, before a `attention.watch` subscriber hears anything, and once a minute while
 * one listens. A deleted or archived agent's file is removed, and a watcher hears `removed`.
 */
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";

import { ATTENTION_KINDS } from "../shared/attention.js";
import {
  attentionList,
  attentionWatch,
  type AgentAttention,
  type AttentionEvent,
} from "../shared/attention-rpc.js";
import type { AttentionFiles } from "./attention-files.js";
import type { Logger } from "./logger.js";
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

/** Whether an agent is still there for its saved attention: `unknown` when the daemon can't say. */
export type AgentPresence = "present" | "gone" | "unknown";
export type AgentLookup = (agentId: string) => Promise<AgentPresence>;

type PaseoApi = PluginHandlerContext["paseo"];

/** Ask the daemon (`fetch_agent_request`, which loads nothing): gone when deleted or archived. */
export const lookupAgents =
  (paseo: PaseoApi): AgentLookup =>
  async (agentId) => {
    try {
      const found = await paseo.agents.ref(agentId).refresh();
      if (!found) return "gone";
      return found.agent.archivedAt ? "gone" : "present";
    } catch {
      return "unknown";
    }
  };

/** How long an agent found present is not asked about again. */
export const PRUNE_RECHECK_MS = 30_000;
/** How often a watched list is pruned while someone listens. */
export const PRUNE_INTERVAL_MS = 60_000;
/** How long a list or a new watch waits for pruning at most before it answers anyway. */
export const PRUNE_WAIT_MS = 3_000;

/**
 * Removes the saved attention of agents the daemon no longer has, or has archived. Only agents
 * with a saved file and no session are asked about; one found present is not asked again for
 * `PRUNE_RECHECK_MS`. Calls made while a pruning runs share it.
 */
export function createAttentionPruner(
  store: ViewStore,
  files: AttentionFiles,
  options: { now?: () => number; logger?: Logger; recheckMs?: number } = {},
): (lookup: AgentLookup) => Promise<void> {
  const now = options.now ?? Date.now;
  const recheckMs = options.recheckMs ?? PRUNE_RECHECK_MS;
  const present = new Map<string, number>();
  let running: Promise<void> | undefined;
  const prune = async (lookup: AgentLookup) => {
    const candidates = files
      .list()
      .map(({ agentId }) => agentId)
      .filter((agentId) => store.list({ agentId }).length === 0)
      .filter((agentId) => (present.get(agentId) ?? -Infinity) + recheckMs <= now());
    const answers = await Promise.all(
      candidates.map(async (id) => [id, await lookup(id)] as const),
    );
    for (const [agentId, presence] of answers) {
      if (presence === "present") present.set(agentId, now());
      if (presence !== "gone" || store.list({ agentId }).length) continue;
      present.delete(agentId);
      options.logger?.info(
        { agentId },
        "Personal Pi forgets the saved attention of a deleted or archived agent",
      );
      files.remove(agentId);
    }
  };
  return (lookup) => {
    running ??= prune(lookup).finally(() => {
      running = undefined;
    });
    return running;
  };
}

/** The part of the plugin's server context that serves RPC and subscriptions. */
export type AttentionRpcServer = Pick<PluginServerContext, "handle">;

const bounded = (work: Promise<void>, ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    work.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      () => {
        clearTimeout(timer);
        resolve();
      },
    );
  });

/**
 * Serve `attention.list` and `attention.watch`. With `prune`, each first removes what deleted
 * or archived agents left (through the handler's `paseo`), waiting `PRUNE_WAIT_MS` at most, and
 * a watch prunes again every `PRUNE_INTERVAL_MS` while it lasts.
 */
export function serveAttention(
  server: AttentionRpcServer,
  store: ViewStore,
  files: AttentionFiles,
  options: {
    prune?: (lookup: AgentLookup) => Promise<void>;
    lookup?: (paseo: PaseoApi) => AgentLookup;
    waitMs?: number;
    intervalMs?: number;
  } = {},
): void {
  const { prune } = options;
  const lookup = options.lookup ?? lookupAgents;
  const waitMs = options.waitMs ?? PRUNE_WAIT_MS;
  const intervalMs = options.intervalMs ?? PRUNE_INTERVAL_MS;
  const pruned = (context: Partial<PluginHandlerContext> | undefined) =>
    prune && context?.paseo ? bounded(prune(lookup(context.paseo)), waitMs) : undefined;
  server.handle(attentionList, (input, context) => {
    const list = () => ({ agents: listAttention(store, files, input) });
    const pruning = pruned(context);
    return pruning ? pruning.then(list) : list();
  });
  server.handle(attentionWatch, (input, context) => {
    const { push, signal } = context;
    if (signal.aborted) return;
    let off: (() => void) | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      if (signal.aborted) return;
      off = watchAttention(store, files, input, (event) => {
        // An event pushed after the subscriber left is dropped; nothing to report.
        push(event).catch(() => undefined);
      });
      if (prune && context.paseo) {
        const again = lookup(context.paseo);
        timer = setInterval(() => void prune(again).catch(() => undefined), intervalMs);
        timer.unref?.();
      }
    };
    signal.addEventListener(
      "abort",
      () => {
        off?.();
        if (timer) clearInterval(timer);
      },
      { once: true },
    );
    const pruning = pruned(context);
    if (pruning) void pruning.then(start);
    else start();
  });
}
