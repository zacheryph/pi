/**
 * The extension's half of step 8: the session's pi-surface views, sent over the channel one
 * view at a time. Once the provider has accepted the connection, every view goes at once
 * (`views`); after that, each view that announces a change (`onViewChanged`) is read again and
 * sent on its own (`view`), coalesced per view: the announcements a view makes within
 * `delayMs` of its first become one read and at most one message, sent only when what the view
 * shows differs from what was last sent. A removed view is sent as `view: null`.
 *
 * Nothing here keeps a model: only a digest of each view's last sent entry, in the sender's
 * closure, so a view that announces without changing costs one read and no message.
 */
import { createHash } from "node:crypto";

import type { ActionBus } from "pi-surface/actions";
import { utf8Bytes } from "pi-surface/bytes";
import { isViewKind, isViewModel, listViews, onViewChanged, readView } from "pi-surface/views";

import {
  MAX_CHANNEL_LINE_BYTES,
  MAX_CHANNEL_VIEW_BYTES,
  MAX_VIEW_ERROR_LENGTH,
  type ChannelView,
  type JsonValue,
  type ViewMessage,
  type ViewsMessage,
} from "../shared/channel-protocol.js";

/** How long after a view's first announcement in a burst it is read and sent. */
export const VIEW_DELAY_MS = 250;

/** The timer functions the sender uses; tests pass fakes. Defaults to the global ones, unref'd. */
export interface ViewTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const globalTimers: ViewTimers = {
  setTimeout(callback, ms) {
    const handle = setTimeout(callback, ms);
    // A pending send never keeps Pi running on its own.
    handle.unref();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface ViewSenderOptions {
  /** The session's bus (`pi.events`). */
  bus: ActionBus;
  /** Writes one message to the channel. */
  send(message: ViewMessage | ViewsMessage): void;
  delayMs?: number;
  timers?: ViewTimers;
  /** Largest model, as UTF-8 JSON, sent as is. Default `MAX_CHANNEL_VIEW_BYTES`. */
  maxViewBytes?: number;
  /** Longest line the channel takes. Default `MAX_CHANNEL_LINE_BYTES`. */
  maxLineBytes?: number;
}

export interface ViewSender {
  /** Stop listening and drop pending sends. Idempotent. */
  dispose(): void;
}

const kb = (bytes: number) => `${Math.ceil(bytes / 1024)} KB`;

function bounded(text: string): string {
  let cut = text.length > MAX_VIEW_ERROR_LENGTH ? text.slice(0, MAX_VIEW_ERROR_LENGTH) : text;
  const last = cut.charCodeAt(cut.length - 1);
  // Never end in half a surrogate pair.
  if (cut.length < text.length && last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut.trim() ? cut : "The view failed.";
}

/** A view's entry as it travels: its model, or why it has none. `undefined` for an unknown kind. */
export function readEntry(
  bus: ActionBus,
  info: { id: string; kind: string; title: string },
  maxViewBytes = MAX_CHANNEL_VIEW_BYTES,
): ChannelView | undefined {
  const { id, kind, title } = info;
  // A newer producer's kind cannot be checked by this copy of pi-surface: leave it out.
  if (!isViewKind(kind) || typeof title !== "string") return undefined;
  const head = { id, kind, title };
  const failed = (error: string): ChannelView => ({ ...head, model: null, error: bounded(error) });
  let model: unknown;
  try {
    model = readView(bus, id);
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
  if (model === undefined) return { ...head, model: null };
  if (!isViewModel(kind, model)) return failed(`View "${id}" returned a malformed ${kind} model.`);
  const bytes = utf8Bytes(JSON.stringify(model));
  if (bytes > maxViewBytes)
    return failed(`Too large to send: ${kb(bytes)}, over ${kb(maxViewBytes)}.`);
  return { ...head, model: model as unknown as JsonValue };
}

const digest = (entry: ChannelView) =>
  createHash("sha256").update(JSON.stringify(entry)).digest("base64");

/**
 * Send every view now, then each changed view on its own, until disposed. Call it once the
 * provider has accepted the connection. Throws only when the bus does, as one Pi has retired
 * does.
 */
export function sendViews(options: ViewSenderOptions): ViewSender {
  const { bus, send } = options;
  const delayMs = options.delayMs ?? VIEW_DELAY_MS;
  const timers = options.timers ?? globalTimers;
  const maxViewBytes = options.maxViewBytes ?? MAX_CHANNEL_VIEW_BYTES;
  const maxLineBytes = options.maxLineBytes ?? MAX_CHANNEL_LINE_BYTES;
  /** The digest of each view's entry as last sent. */
  const sent = new Map<string, string>();
  /** Views with a send pending, and its timer. */
  const pending = new Map<string, unknown>();
  let disposed = false;

  const sendOne = (id: string) => {
    if (disposed) return;
    // Another copy of pi-surface may answer the list too: the first answer for an id wins.
    const info = listViews(bus).find((view) => view.id === id);
    const entry = info && readEntry(bus, info, maxViewBytes);
    if (!entry) {
      if (sent.delete(id)) send({ type: "view", id, view: null });
      return;
    }
    const hash = digest(entry);
    if (sent.get(id) === hash) return;
    sent.set(id, hash);
    send({ type: "view", id, view: entry });
  };

  const announced = (id: string) => {
    if (disposed || pending.has(id)) return;
    const handle = timers.setTimeout(() => {
      if (pending.get(id) !== handle) return;
      pending.delete(id);
      try {
        sendOne(id);
      } catch {
        // A bus Pi has retired throws; the session is ending and nobody is left to tell.
      }
    }, delayMs);
    pending.set(id, handle);
  };

  const off = onViewChanged(bus, announced);

  // Every view at once, in `listViews`' order (by id), as many as fit one line.
  const seen = new Set<string>();
  const entries: ChannelView[] = [];
  for (const info of listViews(bus)) {
    if (seen.has(info.id)) continue;
    seen.add(info.id);
    const entry = readEntry(bus, info, maxViewBytes);
    if (entry) entries.push(entry);
  }
  const framing = utf8Bytes(JSON.stringify({ type: "views", views: [] }));
  let bytes = framing;
  const first: ChannelView[] = [];
  const rest: ChannelView[] = [];
  for (const entry of entries) {
    sent.set(entry.id, digest(entry));
    const size = utf8Bytes(JSON.stringify(entry)) + 1;
    if (rest.length === 0 && bytes + size < maxLineBytes) {
      first.push(entry);
      bytes += size;
    } else rest.push(entry);
  }
  send({ type: "views", views: first });
  for (const entry of rest) send({ type: "view", id: entry.id, view: entry });

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const handle of pending.values()) timers.clearTimeout(handle);
      pending.clear();
      try {
        off();
      } catch {
        // Unsubscribing from a bus Pi has retired has nothing left to remove.
      }
    },
  };
}
