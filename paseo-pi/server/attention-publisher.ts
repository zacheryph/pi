/**
 * Announces what each Personal Pi agent owes, its pi-surface `attention` items, outside the
 * plugin, behind one small interface (`AttentionPublisher`), so the transport can change one
 * capability at a time without touching how views are read:
 *
 * - `createMetadataPublisher`: the agent's metadata under `pi.attention`
 *   (`shared/pi-attention-metadata.ts`), written through a `paseo` captured from the
 *   `agent.open.before` hook (`capturePaseo`). Writes are debounced per agent, an unchanged value
 *   is not written again, and nothing throws: failures are logged.
 * - `piAttentionValue`: the value for an agent's views, by `shared/attention.ts`'s rule for
 *   attention views, or `null` when nothing is owed.
 * - `followViews`: feeds a publisher from the view store as each session's views change.
 *
 * Questions are not part of it: they travel as Paseo permission requests.
 */
import {
  MAX_PI_ATTENTION_BYTES,
  PI_ATTENTION_KEY,
  PI_ATTENTION_VERSION,
  type PiAttention,
  type PiAttentionAction,
  type PiAttentionItem,
} from "../shared/pi-attention-metadata.js";
import type { ChannelView, JsonValue } from "../shared/channel-protocol.js";
import type { Logger } from "./logger.js";
import type { ViewStore } from "./views.js";

/** Announces what an agent owes. */
export interface AttentionPublisher {
  /** The agent owes this now. */
  publish(agentId: string, value: PiAttention): void;
  /** The agent owes nothing. */
  clear(agentId: string): void;
  /** Stop announcing; what is pending is sent once, if it can be. */
  stop(): void;
}

// ---------------------------------------------------------------------------------------------
// From views to the value
// ---------------------------------------------------------------------------------------------

type JsonObject = { [key: string]: JsonValue };

const record = (value: JsonValue | undefined): JsonObject | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;

const count = (value: JsonValue | undefined): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

const isAction = (value: JsonValue | undefined) => typeof record(value)?.action === "string";

const ACTIONS: readonly PiAttentionAction[] = ["reply", "dismiss", "open", "loadDetail"];

/** A pi-surface `Line` as plain text: a string, a span, or a list of either. */
export function lineText(line: JsonValue | undefined): string | undefined {
  const span = (value: JsonValue): string | undefined => {
    if (typeof value === "string") return value;
    const text = record(value)?.text;
    return typeof text === "string" ? text : undefined;
  };
  if (Array.isArray(line)) {
    const parts = line.map(span);
    return parts.every((part) => part !== undefined) ? parts.join("") : undefined;
  }
  return line === undefined ? undefined : span(line);
}

const httpsLink = (value: JsonValue | undefined): PiAttentionItem["link"] => {
  const link = record(value);
  if (typeof link?.url !== "string" || typeof link.label !== "string") return undefined;
  try {
    return new URL(link.url).protocol === "https:"
      ? { url: link.url, label: link.label }
      : undefined;
  } catch {
    return undefined;
  }
};

function readItem(viewId: string, value: JsonValue): PiAttentionItem | undefined {
  const item = record(value);
  if (!item || typeof item.id !== "string") return undefined;
  const title = lineText(item.title);
  const since = item.since;
  if (title === undefined || typeof since !== "number" || !Number.isFinite(since)) return undefined;
  const link = httpsLink(item.link);
  return {
    id: item.id,
    viewId,
    category: typeof item.category === "string" ? item.category : "item",
    title,
    ...(typeof item.reason === "string" && item.reason ? { reason: item.reason } : {}),
    state: item.state === "stale" ? "stale" : "ready",
    since,
    ...(link ? { link } : {}),
    actions: ACTIONS.filter((name) => isAction(item[name])),
  };
}

const ordered = (a: PiAttentionItem, b: PiAttentionItem) =>
  (a.state === "ready" ? 0 : 1) - (b.state === "ready" ? 0 : 1) ||
  a.since - b.since ||
  (a.viewId < b.viewId ? -1 : a.viewId > b.viewId ? 1 : 0) ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/**
 * The value held to `limit` bytes: items that do not fit are left out (one too large for the
 * room left is skipped and the ones after it still get theirs); `total` stays.
 */
export function boundedValue(value: PiAttention, limit = MAX_PI_ATTENTION_BYTES): PiAttention {
  let size = bytes({ ...value, items: [] });
  const items: PiAttentionItem[] = [];
  for (const item of value.items) {
    const added = bytes(item) + (items.length ? 1 : 0);
    if (size + added > limit) continue;
    items.push(item);
    size += added;
  }
  return items.length === value.items.length ? value : { ...value, items };
}

/**
 * What the views say the agent owes, or `null` when nothing: each `attention` view counts
 * `max(total, items.length)` (as `owedIn` does), and its readable items are listed, ready before
 * stale and oldest first, within `MAX_PI_ATTENTION_BYTES`. With `running: false` (the session has
 * closed) the items marked `live` are left out and `total` lowered by as many: they ended with the
 * process. A view that arrived with an `error` counts for nothing.
 */
export function piAttentionValue(
  views: readonly ChannelView[],
  options: { running?: boolean; limit?: number } = {},
): PiAttention | null {
  const running = options.running ?? true;
  let total = 0;
  const items: PiAttentionItem[] = [];
  for (const view of views) {
    if (view.kind !== "attention" || view.error !== undefined) continue;
    const model = record(view.model);
    if (!model) continue;
    const raw = Array.isArray(model.items) ? model.items : [];
    const kept = running ? raw : raw.filter((item) => record(item)?.live !== true);
    total += Math.max(count(model.total) - (raw.length - kept.length), kept.length);
    for (const value of kept) {
      const item = readItem(view.id, value);
      if (item) items.push(item);
    }
  }
  if (total === 0) return null;
  return boundedValue(
    { version: PI_ATTENTION_VERSION, total, items: items.sort(ordered) },
    options.limit,
  );
}

// ---------------------------------------------------------------------------------------------
// The metadata publisher
// ---------------------------------------------------------------------------------------------

/** The part of Paseo's API the publisher writes through. */
export interface MetadataPaseo {
  agents: {
    ref(agentId: string): { setMetadata(patch: Record<string, JsonValue>): Promise<void> };
  };
}

export interface MetadataPublisher extends AttentionPublisher {
  /** A `paseo` is there now: write what waited for one. */
  paseoReady(): void;
  /** The agent is gone (archived): drop everything held for it, written and waiting. */
  forget(agentId: string): void;
}

/** How long a change waits for the next before it is written. */
export const PUBLISH_DEBOUNCE_MS = 500;
/** How long a failed write waits before its first retry; each further retry waits longer. */
export const PUBLISH_RETRY_MS = 5_000;
/** How many times a failed write is retried before it waits for the next change. */
export const PUBLISH_RETRIES = 4;

/**
 * Writes `pi.attention` through `getPaseo()`, at most once per `debounceMs` for each agent, the
 * latest value only, and not at all when the value is the one last written. While `getPaseo()`
 * has none, values wait for `paseoReady()`. Writes to one agent go in order. A failed write is
 * tried again after `retryMs`, then after twice that and so on, up to `PUBLISH_RETRIES` times,
 * unless something newer came meanwhile; `forget` drops an archived agent's entries.
 */
export function createMetadataPublisher(options: {
  getPaseo: () => MetadataPaseo | null | undefined;
  logger: Logger;
  debounceMs?: number;
  retryMs?: number;
}): MetadataPublisher {
  const { getPaseo, logger } = options;
  const debounceMs = options.debounceMs ?? PUBLISH_DEBOUNCE_MS;
  const retryMs = options.retryMs ?? PUBLISH_RETRY_MS;
  /** What each agent should carry next, `null` to clear. */
  const pending = new Map<string, PiAttention | null>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** The JSON last written for each agent. */
  const written = new Map<string, string>();
  /** Each agent's chain of writes. */
  const writes = new Map<string, Promise<void>>();
  /** How many times in a row each agent's write has failed. */
  const failures = new Map<string, number>();
  /** Bumped by each new value and by `forget`: a failed write retries only if it is still current. */
  const generations = new Map<string, number>();
  const bump = (agentId: string) => generations.set(agentId, (generations.get(agentId) ?? 0) + 1);
  /** The agents whose timer is a retry's, which a newer value does not wait for. */
  const retrying = new Set<string>();
  let stopped = false;
  let waitingLogged = false;

  const arm = (agentId: string, ms: number, retry = false) => {
    if (timers.has(agentId)) return;
    if (retry) retrying.add(agentId);
    const timer = setTimeout(() => flush(agentId), ms);
    timer.unref?.();
    timers.set(agentId, timer);
  };

  const write = async (agentId: string, value: PiAttention | null) => {
    const json = JSON.stringify(value);
    if (written.get(agentId) === json) return;
    const generation = generations.get(agentId) ?? 0;
    const paseo = getPaseo();
    if (!paseo) {
      // Nothing to write through yet: keep it, unless something newer came meanwhile.
      if (!pending.has(agentId)) pending.set(agentId, value);
      return;
    }
    try {
      await paseo.agents.ref(agentId).setMetadata({ [PI_ATTENTION_KEY]: value });
      written.set(agentId, json);
      failures.delete(agentId);
      logger.debug({ agentId, total: value?.total ?? 0 }, "Personal Pi published what is owed");
    } catch (error) {
      logger.warn({ agentId, err: error }, "Personal Pi could not publish what an agent owes");
      // Try again unless something newer is waiting, the publisher stopped or retries ran out.
      const failed = (failures.get(agentId) ?? 0) + 1;
      failures.set(agentId, failed);
      if (
        !stopped &&
        !pending.has(agentId) &&
        (generations.get(agentId) ?? 0) === generation &&
        failed <= PUBLISH_RETRIES
      ) {
        pending.set(agentId, value);
        arm(agentId, retryMs * 2 ** (failed - 1), true);
      }
    }
  };

  const flush = (agentId: string) => {
    timers.delete(agentId);
    retrying.delete(agentId);
    if (!pending.has(agentId)) return;
    if (!getPaseo()) {
      if (!waitingLogged)
        logger.debug({ agentId }, "Personal Pi waits for Paseo to publish what is owed");
      waitingLogged = true;
      return;
    }
    const value = pending.get(agentId)!;
    pending.delete(agentId);
    const next = (writes.get(agentId) ?? Promise.resolve()).then(() => write(agentId, value));
    writes.set(agentId, next);
    void next.then(() => {
      if (writes.get(agentId) === next) writes.delete(agentId);
    });
  };

  const schedule = (agentId: string, value: PiAttention | null) => {
    try {
      if (stopped) return;
      pending.set(agentId, value);
      bump(agentId);
      // A new value starts the count of failures again, and replaces a retry's longer wait.
      failures.delete(agentId);
      const waiting = timers.get(agentId);
      if (waiting && retrying.has(agentId)) {
        clearTimeout(waiting);
        timers.delete(agentId);
      }
      retrying.delete(agentId);
      arm(agentId, debounceMs);
    } catch (error) {
      logger.warn({ agentId, err: error }, "Personal Pi could not publish what an agent owes");
    }
  };

  return {
    publish: (agentId, value) => schedule(agentId, value),
    clear: (agentId) => schedule(agentId, null),
    forget(agentId) {
      try {
        clearTimeout(timers.get(agentId));
        for (const map of [timers, pending, written, writes, failures]) map.delete(agentId);
        bump(agentId);
        retrying.delete(agentId);
      } catch (error) {
        logger.warn({ agentId, err: error }, "Personal Pi could not forget an archived agent");
      }
    },
    paseoReady() {
      try {
        waitingLogged = false;
        for (const agentId of [...pending.keys()]) if (!timers.has(agentId)) flush(agentId);
      } catch (error) {
        logger.warn({ err: error }, "Personal Pi could not publish what agents owe");
      }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      try {
        for (const timer of timers.values()) clearTimeout(timer);
        timers.clear();
        for (const agentId of [...pending.keys()]) flush(agentId);
      } catch (error) {
        logger.warn({ err: error }, "Personal Pi could not publish what agents owe");
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------------------------

/**
 * The `agent.open.before` handler that hands over the hook's `paseo`, which stays usable after
 * the hook returns. It never throws and returns nothing: a thrown error, or returned metadata,
 * fails the agent's open.
 */
export function capturePaseo<Paseo>(
  onPaseo: (paseo: Paseo) => void,
  logger: Logger,
): (payload: unknown, context: { paseo?: Paseo }) => Promise<void> {
  return async (_payload, context) => {
    try {
      if (context?.paseo) onPaseo(context.paseo);
    } catch (error) {
      logger.warn({ err: error }, "Personal Pi could not keep Paseo's API from a hook");
    }
  };
}

/**
 * Feeds the publisher from the view store: each time a connected session's views change, its
 * agent's value is published, or cleared when it owes nothing. A view that arrives with an error
 * keeps the copy the session sent before it. When the connection ends (a reload in Pi) the value
 * stays; when the session closes, the items marked `live` go. Sessions with no agent id are
 * skipped. Returns the unsubscribe; with `{ settle: true }` (the plugin is disposed, which can
 * happen before the sessions close) every session still connected is announced as closed first.
 */
export function followViews(
  store: ViewStore,
  publisher: AttentionPublisher,
): (options?: { settle?: boolean }) => void {
  /** Each session's agent and the attention views it last sent while connected. */
  const sessions = new Map<string, { agentId: string; views: Map<string, ChannelView> }>();
  const announce = (agentId: string, views: Iterable<ChannelView>, running: boolean) => {
    const value = piAttentionValue([...views], { running });
    if (value) publisher.publish(agentId, value);
    else publisher.clear(agentId);
  };
  const unwatch = store.watch({}, (event) => {
    const { sessionId, agentId } = event;
    if (!agentId) return;
    if (event.type === "closed") {
      const session = sessions.get(sessionId);
      sessions.delete(sessionId);
      if (session) announce(agentId, session.views.values(), false);
      return;
    }
    if (!store.isConnected(sessionId)) return;
    const before = sessions.get(sessionId)?.views;
    // Another kind of view changed: what is owed did not.
    if (
      event.type === "view" &&
      sessions.has(sessionId) &&
      event.view?.kind !== "attention" &&
      !before?.has(event.id)
    )
      return;
    const views = new Map<string, ChannelView>();
    for (const view of store.list({ sessionId })[0]?.views ?? []) {
      if (view.kind !== "attention") continue;
      const kept = view.error === undefined ? view : before?.get(view.id);
      if (kept) views.set(view.id, kept);
    }
    sessions.set(sessionId, { agentId, views });
    announce(agentId, views.values(), true);
  });
  return (options) => {
    unwatch();
    if (!options?.settle) return;
    for (const { agentId, views } of sessions.values()) announce(agentId, views.values(), false);
    sessions.clear();
  };
}
