/**
 * Every agent on the daemon, from ONE `paseo.agents.list({ subscribe: {} })` held while the
 * feed runs: the attention sources read their rows from it. A snapshot (on start and after
 * each reconnect) replaces what the feed knew; `agent_update` messages then upsert or remove
 * one agent. Archived agents are dropped.
 *
 * `WorkPaseo` is the part of the SDK's `PaseoApi` Work uses, so tests pass a fake daemon.
 */
import type { PaseoAgent, PaseoAgentPermissionResponse } from "@getpaseo/client";

import { readRemainingPages, type PageInfo } from "./paging.ts";
import type { WorkspacesApi } from "./workspaces.ts";

/** One agent as Work reads it: a subset of the SDK's agent snapshot. */
export type WorkAgent = Pick<
  PaseoAgent,
  | "id"
  | "workspaceId"
  | "title"
  | "provider"
  | "status"
  | "updatedAt"
  | "pendingPermissions"
  | "requiresAttention"
  | "attentionReason"
  | "attentionTimestamp"
  | "lastError"
  | "metadata"
  | "archivedAt"
>;

/** A permission request as an agent snapshot lists it. */
export type WorkPermissionRequest = WorkAgent["pendingPermissions"][number];

/** What an agent-list subscription delivers, as far as the feed reads it. */
export interface AgentListObserver {
  snapshot(snapshot: { entries: Array<{ agent: WorkAgent }>; pageInfo?: PageInfo }): void;
  update(message: unknown): void;
  error?(error: unknown): void;
}

/** The part of `PaseoApi` Work uses. */
export interface WorkPaseo {
  workspaces: WorkspacesApi;
  agents: {
    list(options: { subscribe: {}; page?: { limit: number; cursor?: string } }): Promise<{
      entries: Array<{ agent: WorkAgent }>;
      pageInfo?: PageInfo;
      subscription: {
        subscribe(observer: AgentListObserver): () => void;
        release(): Promise<void>;
      };
    }>;
    /** A page of the list with no subscription: the pages after the first. */
    list(options: { page: { limit: number; cursor?: string } }): Promise<{
      entries: Array<{ agent: WorkAgent }>;
      pageInfo?: PageInfo;
    }>;
    ref(agentId: string): {
      respondToPermission(options: {
        requestId: string;
        response: PaseoAgentPermissionResponse;
      }): Promise<void>;
    };
  };
}

export interface AgentFeed {
  /** Every agent the feed knows, by id; the same map until something changes. */
  agents(): ReadonlyMap<string, WorkAgent>;
  /** Hear each change. Returns the unsubscribe. */
  listen(listener: () => void): () => void;
  /** The daemon the feed reads from, while it runs. */
  paseo(): WorkPaseo | null;
  /** Subscribe to the agent list; resolves once the first snapshot is in. */
  start(paseo: WorkPaseo): Promise<void>;
  /** Release the subscription and forget every agent. */
  stop(): Promise<void>;
}

/** How many agents a page brings; the pages after the first are read until none is left. */
const PAGE_LIMIT = 200;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function createAgentFeed(options: { onError?: (error: unknown) => void } = {}): AgentFeed {
  let agents: ReadonlyMap<string, WorkAgent> = new Map();
  let current: WorkPaseo | null = null;
  let release: (() => Promise<void>) | null = null;
  let generation = 0;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch (error) {
        options.onError?.(error);
      }
    }
  };
  const replace = (entries: Array<{ agent: WorkAgent }>) => {
    const next = new Map<string, WorkAgent>();
    for (const { agent } of entries) if (!agent.archivedAt) next.set(agent.id, agent);
    agents = next;
    changed();
  };
  /** Add what the pages after the first hold; what the feed already has is newer. */
  const addPage = (entries: Array<{ agent: WorkAgent }>) => {
    const next = new Map(agents);
    for (const { agent } of entries) {
      if (!agent.archivedAt && !next.has(agent.id)) next.set(agent.id, agent);
    }
    if (next.size === agents.size) return;
    agents = next;
    changed();
  };
  const update = (message: unknown) => {
    if (!isRecord(message) || message.type !== "agent_update" || !isRecord(message.payload)) return;
    const payload = message.payload;
    const next = new Map(agents);
    if (payload.kind === "upsert" && isRecord(payload.agent)) {
      const agent = payload.agent as unknown as WorkAgent;
      if (agent.archivedAt) next.delete(agent.id);
      else next.set(agent.id, agent);
    } else if (payload.kind === "remove" && typeof payload.agentId === "string") {
      if (!next.delete(payload.agentId)) return;
    } else return;
    agents = next;
    changed();
  };

  return {
    agents: () => agents,
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    paseo: () => current,
    async start(paseo) {
      const mine = ++generation;
      current = paseo;
      const listed = await paseo.agents.list({ subscribe: {}, page: { limit: PAGE_LIMIT } });
      if (mine !== generation) {
        await listed.subscription.release().catch(() => undefined);
        return;
      }
      const rest = (first: PageInfo | undefined) =>
        readRemainingPages({
          first,
          fetch: (cursor) => paseo.agents.list({ page: { limit: PAGE_LIMIT, cursor } }),
          onPage: addPage,
          alive: () => mine === generation,
          onError: options.onError,
        });
      const unsubscribe = listed.subscription.subscribe({
        snapshot: (snapshot) => {
          if (mine !== generation) return;
          replace(snapshot.entries);
          void rest(snapshot.pageInfo);
        },
        update: (message) => {
          if (mine === generation) update(message);
        },
        error: (error) => options.onError?.(error),
      });
      release = async () => {
        unsubscribe();
        await listed.subscription.release();
      };
      replace(listed.entries);
      void rest(listed.pageInfo);
    },
    async stop() {
      generation += 1;
      current = null;
      const releasing = release;
      release = null;
      if (agents.size) {
        agents = new Map();
        changed();
      }
      await releasing?.().catch((error: unknown) => options.onError?.(error));
    },
  };
}
