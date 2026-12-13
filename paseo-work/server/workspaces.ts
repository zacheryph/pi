/**
 * Every workspace on the daemon, from ONE `paseo.workspaces.list({ subscribe: {} })` held while
 * the feed runs, the way `agents.ts` follows agents: the pull-request source reads each
 * workspace's `githubRuntime.pullRequest` from it. A snapshot (on start and after each
 * reconnect) replaces what the feed knew; `workspace_update` messages then upsert or remove one
 * workspace. A workspace being archived is dropped.
 */
import type { PaseoWorkspace } from "@getpaseo/client";

import { readRemainingPages, type PageInfo } from "./paging.ts";

/** One workspace as Work reads it: a subset of the SDK's workspace descriptor. */
export type WorkWorkspace = Pick<
  PaseoWorkspace,
  | "id"
  | "name"
  | "projectDisplayName"
  | "branch"
  | "githubRuntime"
  | "createdAt"
  | "activityAt"
  | "archivingAt"
>;

/** What a workspace-list subscription delivers, as far as the feed reads it. */
export interface WorkspaceListObserver {
  snapshot(snapshot: { entries: WorkWorkspace[]; pageInfo?: PageInfo }): void;
  update(message: unknown): void;
  error?(error: unknown): void;
}

/** The part of `PaseoApi.workspaces` Work uses. */
export interface WorkspacesApi {
  list(options: { subscribe: {}; page?: { limit: number; cursor?: string } }): Promise<{
    entries: WorkWorkspace[];
    pageInfo?: PageInfo;
    subscription: {
      subscribe(observer: WorkspaceListObserver): () => void;
      release(): Promise<void>;
    };
  }>;
  /** A page of the list with no subscription: the pages after the first. */
  list(options: { page: { limit: number; cursor?: string } }): Promise<{
    entries: WorkWorkspace[];
    pageInfo?: PageInfo;
  }>;
}

export interface WorkspaceFeed {
  /** Every workspace the feed knows, by id; the same map until something changes. */
  workspaces(): ReadonlyMap<string, WorkWorkspace>;
  /** Hear each change. Returns the unsubscribe. */
  listen(listener: () => void): () => void;
  /** Subscribe to the workspace list; resolves once the first snapshot is in. */
  start(paseo: { workspaces: WorkspacesApi }): Promise<void>;
  /** Release the subscription and forget every workspace. */
  stop(): Promise<void>;
}

/**
 * How many workspaces a page brings; the pages after the first are read until none is left.
 * Background workspaces (helpers hidden from the sidebar) are not asked for: none carries a pull
 * request anyone opened, so `includeBackground` stays off.
 */
const PAGE_LIMIT = 200;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function createWorkspaceFeed(
  options: { onError?: (error: unknown) => void } = {},
): WorkspaceFeed {
  let workspaces: ReadonlyMap<string, WorkWorkspace> = new Map();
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
  const replace = (entries: WorkWorkspace[]) => {
    const next = new Map<string, WorkWorkspace>();
    for (const workspace of entries) if (!workspace.archivingAt) next.set(workspace.id, workspace);
    workspaces = next;
    changed();
  };
  /** Add what the pages after the first hold; what the feed already has is newer. */
  const addPage = (entries: WorkWorkspace[]) => {
    const next = new Map(workspaces);
    for (const workspace of entries) {
      if (!workspace.archivingAt && !next.has(workspace.id)) next.set(workspace.id, workspace);
    }
    if (next.size === workspaces.size) return;
    workspaces = next;
    changed();
  };
  const update = (message: unknown) => {
    if (!isRecord(message) || message.type !== "workspace_update" || !isRecord(message.payload))
      return;
    const payload = message.payload;
    const next = new Map(workspaces);
    if (payload.kind === "upsert" && isRecord(payload.workspace)) {
      const workspace = payload.workspace as unknown as WorkWorkspace;
      if (workspace.archivingAt) next.delete(workspace.id);
      else next.set(workspace.id, workspace);
    } else if (payload.kind === "remove" && typeof payload.id === "string") {
      if (!next.delete(payload.id)) return;
    } else return;
    workspaces = next;
    changed();
  };

  return {
    workspaces: () => workspaces,
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async start(paseo) {
      const mine = ++generation;
      const listed = await paseo.workspaces.list({ subscribe: {}, page: { limit: PAGE_LIMIT } });
      if (mine !== generation) {
        await listed.subscription.release().catch(() => undefined);
        return;
      }
      const rest = (first: PageInfo | undefined) =>
        readRemainingPages({
          first,
          fetch: (cursor) => paseo.workspaces.list({ page: { limit: PAGE_LIMIT, cursor } }),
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
      const releasing = release;
      release = null;
      if (workspaces.size) {
        workspaces = new Map();
        changed();
      }
      await releasing?.().catch((error: unknown) => options.onError?.(error));
    },
  };
}
