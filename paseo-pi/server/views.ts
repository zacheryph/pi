/**
 * The latest pi-surface views of every Personal Pi session, as the internal extension sends
 * them over each session's channel (`pi/views.ts`), for the plugin's RPC (`views.list`) and its
 * live subscription (`views.watch`; contracts in `shared/views-rpc.ts`).
 *
 * One store serves the whole plugin process: the provider's connections write to it and the
 * RPC handlers read it. It holds what the session's current connection last said, in memory
 * only: a `views` message replaces a session's views, a `view` replaces or removes one, the
 * connection's end empties them, and the session's close forgets it. A session is connected
 * from its connection's `views` message until that connection ends.
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";

import {
  MAX_CHANNEL_VIEW_BYTES,
  type ChannelView,
  type ExtensionMessage,
} from "../shared/channel-protocol.js";
import { viewsList, viewsWatch } from "../shared/views-rpc.js";
import type { Logger } from "./logger.js";

/** One session's views, by id. `agentId` is Paseo's agent id (`PASEO_AGENT_ID`), when it gave one. */
export interface SessionViews {
  sessionId: string;
  agentId: string | null;
  views: ChannelView[];
}

/** What a watcher hears. */
export type ViewsEvent =
  /** Every view of the session now: on watch, on connect, and empty when the connection ends. */
  | { type: "views"; sessionId: string; agentId: string | null; views: ChannelView[] }
  /** One view changed, or was removed (`view: null`). */
  | {
      type: "view";
      sessionId: string;
      agentId: string | null;
      id: string;
      view: ChannelView | null;
    }
  /** The session closed: forget it. */
  | { type: "closed"; sessionId: string; agentId: string | null };

/** Which sessions, and which of their views, a reader wants: every one by default. */
export interface ViewFilter {
  agentId?: string;
  sessionId?: string;
  /** Only these views of each session. */
  ids?: readonly string[];
}

export interface ViewStore {
  /** Start holding a session's views, empty. Opening an id again starts it afresh. */
  open(sessionId: string, agentId: string | null): void;
  /** Replace every view of the session, as its connection sends them: it is connected. */
  replace(sessionId: string, views: readonly ChannelView[]): void;
  /** The session's connection ended: it has no views, and is not connected, until the next. */
  ended(sessionId: string): void;
  /** Whether the session's current connection has sent its views. */
  isConnected(sessionId: string): boolean;
  /** Replace or remove (`null`) one view of the session. */
  set(sessionId: string, id: string, view: ChannelView | null): void;
  /** One view as held now. */
  get(sessionId: string, id: string): ChannelView | undefined;
  /** Forget the session. */
  close(sessionId: string): void;
  /** The sessions the filter selects, each with its views by id. */
  list(filter?: ViewFilter): SessionViews[];
  /**
   * Hear what changes for the sessions the filter selects: first a `views` event for each one
   * now, then each change. Returns the unsubscribe.
   */
  watch(filter: ViewFilter, listener: (event: ViewsEvent) => void): () => void;
}

const matches = (filter: ViewFilter, sessionId: string, agentId: string | null) =>
  (filter.sessionId === undefined || filter.sessionId === sessionId) &&
  (filter.agentId === undefined || filter.agentId === agentId);

const byId = (a: ChannelView, b: ChannelView) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const wants = (filter: ViewFilter, id: string) =>
  filter.ids === undefined || filter.ids.includes(id);

/** The event as the filter's reader hears it: only its views, and no news of any other. */
function narrowed(filter: ViewFilter, event: ViewsEvent): ViewsEvent | undefined {
  if (filter.ids === undefined || event.type === "closed") return event;
  if (event.type === "view") return wants(filter, event.id) ? event : undefined;
  return { ...event, views: event.views.filter((view) => wants(filter, view.id)) };
}

export function createViewStore(): ViewStore {
  const sessions = new Map<
    string,
    { agentId: string | null; views: Map<string, ChannelView>; connected: boolean }
  >();
  const watchers = new Set<{ filter: ViewFilter; listener: (event: ViewsEvent) => void }>();

  const emit = (event: ViewsEvent) => {
    for (const watcher of [...watchers]) {
      if (!matches(watcher.filter, event.sessionId, event.agentId)) continue;
      const heard = narrowed(watcher.filter, event);
      if (!heard) continue;
      try {
        watcher.listener(heard);
      } catch {
        // One watcher's failure never stops the others.
      }
    }
  };
  const snapshot = (
    sessionId: string,
    agentId: string | null,
    views: Map<string, ChannelView>,
  ) => ({
    sessionId,
    agentId,
    views: [...views.values()].sort(byId),
  });

  return {
    open(sessionId, agentId) {
      sessions.set(sessionId, { agentId, views: new Map(), connected: false });
      emit({ type: "views", sessionId, agentId, views: [] });
    },
    replace(sessionId, views) {
      const session = sessions.get(sessionId);
      if (!session) return;
      session.views = new Map(views.map((view) => [view.id, view]));
      session.connected = true;
      emit({ type: "views", ...snapshot(sessionId, session.agentId, session.views) });
    },
    ended(sessionId) {
      const session = sessions.get(sessionId);
      if (!session) return;
      session.views = new Map();
      session.connected = false;
      emit({ type: "views", sessionId, agentId: session.agentId, views: [] });
    },
    isConnected: (sessionId) => sessions.get(sessionId)?.connected === true,
    set(sessionId, id, view) {
      const session = sessions.get(sessionId);
      if (!session) return;
      if (view) session.views.set(id, view);
      else if (!session.views.delete(id)) return;
      emit({ type: "view", sessionId, agentId: session.agentId, id, view });
    },
    get: (sessionId, id) => sessions.get(sessionId)?.views.get(id),
    close(sessionId) {
      const session = sessions.get(sessionId);
      if (!session) return;
      sessions.delete(sessionId);
      emit({ type: "closed", sessionId, agentId: session.agentId });
    },
    list(filter = {}) {
      return [...sessions.entries()]
        .filter(([sessionId, session]) => matches(filter, sessionId, session.agentId))
        .map(([sessionId, session]) => {
          const all = snapshot(sessionId, session.agentId, session.views);
          return { ...all, views: all.views.filter((view) => wants(filter, view.id)) };
        });
    },
    watch(filter, listener) {
      const watcher = { filter, listener };
      for (const [sessionId, session] of sessions) {
        if (!matches(filter, sessionId, session.agentId)) continue;
        const heard = narrowed(filter, {
          type: "views",
          ...snapshot(sessionId, session.agentId, session.views),
        });
        if (heard) listener(heard);
      }
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
  };
}

/** The part of the plugin's server context that serves RPC and subscriptions. */
export type ViewsRpcServer = Pick<PluginServerContext, "handle">;

/** Serve `views.list` and `views.watch` from the store. */
export function serveViews(server: ViewsRpcServer, store: ViewStore): void {
  server.handle(viewsList, (input) => ({ sessions: store.list(input) }));
  server.handle(viewsWatch, (input, { push, signal }) => {
    if (signal.aborted) return;
    const off = store.watch(input, (event) => {
      // An event pushed after the subscriber left is dropped; nothing to report.
      push(event).catch(() => undefined);
    });
    signal.addEventListener("abort", off, { once: true });
  });
}

const kb = (bytes: number) => `${Math.ceil(bytes / 1024)} KB`;

/**
 * What a session's channel does with views: `views` and `view` messages go into the store,
 * each model held to `MAX_CHANNEL_VIEW_BYTES` (a larger one is kept as an error entry), and
 * the connection's end leaves the session no views until its successor sends them. Views that
 * arrive with an error are logged once per error.
 */
export function channelViews(input: { store: ViewStore; sessionId: string; logger: Logger }): {
  message(message: ExtensionMessage): void;
  ended(): void;
} {
  const { store, sessionId, logger } = input;
  const checked = (view: ChannelView): { view: ChannelView; bytes: number } => {
    const bytes = Buffer.byteLength(JSON.stringify(view.model));
    const entry =
      view.error === undefined && bytes > MAX_CHANNEL_VIEW_BYTES
        ? {
            id: view.id,
            kind: view.kind,
            title: view.title,
            model: null,
            error: `Too large to keep: ${kb(bytes)}, over ${kb(MAX_CHANNEL_VIEW_BYTES)}.`,
          }
        : view;
    if (entry.error !== undefined && store.get(sessionId, view.id)?.error !== entry.error)
      logger.warn(
        { sessionId, id: view.id, error: entry.error },
        "Pi channel: a view has no model",
      );
    return { view: entry, bytes };
  };
  return {
    message(message) {
      if (message.type === "views") {
        const views = message.views.map((view) => checked(view));
        store.replace(
          sessionId,
          views.map(({ view }) => view),
        );
        logger.debug(
          {
            sessionId,
            count: views.length,
            bytes: views.reduce((sum, { bytes }) => sum + bytes, 0),
          },
          "Pi channel: views",
        );
      } else if (message.type === "view") {
        if (message.view === null) {
          store.set(sessionId, message.id, null);
          logger.debug({ sessionId, id: message.id, removed: true }, "Pi channel: view");
          return;
        }
        const { view, bytes } = checked(message.view);
        store.set(sessionId, message.id, view);
        logger.debug({ sessionId, id: message.id, bytes }, "Pi channel: view");
      }
    },
    ended() {
      store.ended(sessionId);
    },
  };
}

/**
 * Resolves true once a session of the agent is connected (its connection sent its views), at
 * once when one is, or false after `timeoutMs`.
 */
export function whenConnected(
  store: ViewStore,
  agentId: string,
  timeoutMs: number,
): Promise<boolean> {
  const connected = () =>
    store.list({ agentId }).some(({ sessionId }) => store.isConnected(sessionId));
  if (connected()) return Promise.resolve(true);
  return new Promise((resolve) => {
    let off = () => {};
    const timer = setTimeout(() => {
      off();
      resolve(false);
    }, timeoutMs);
    off = store.watch({ agentId }, () => {
      if (!connected()) return;
      clearTimeout(timer);
      // The watch calls back before it returns for sessions already there; defer the release.
      queueMicrotask(() => off());
      resolve(true);
    });
  });
}
