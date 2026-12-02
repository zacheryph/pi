/**
 * What each Personal Pi agent owes the user, kept on disk so it still shows once Paseo has
 * stopped the agent: one small JSON file per agent, in a directory of the plugin's own under
 * Paseo's home (the plugin API names no data directory; `$PASEO_HOME` is where the daemon keeps
 * its own state, and `extension-path.ts` already reads it):
 *
 *     $PASEO_HOME/plugin-data/personal-pi/attention/<agentId>.json
 *     { "version": 1, "agentId", "sessionId", "savedAt", "views": [ChannelView, …] }
 *
 * `views` are the agent's `attention` views as its Pi last sent them, without the items marked
 * `live` (process-bound: they end with the process) and with `total` lowered to match; a view
 * left owing nothing is not kept. Questions
 * and a session waiting on a dialog are process-bound too, so they are never saved. A view that
 * arrived with an `error` keeps the copy saved before it, if any.
 *
 * The provider saves on every change its sessions' channels report and flushes on close; the
 * file goes when the agent owes nothing, or once it is deleted or archived (`remove`, from the RPC
 * in `attention.ts`). Each write replaces the file whole (a temporary file,
 * then a rename) and is held to `MAX_ATTENTION_FILE_BYTES`: past it, items lose their `detail`,
 * then the longest view loses items from its end (its `total` still counts them).
 */
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { owedIn } from "../shared/attention.js";
import type { ChannelView, JsonValue } from "../shared/channel-protocol.js";
import { paseoHome, PLUGIN_ID } from "./extension-path.js";
import type { Logger } from "./logger.js";

/** The file format's version. */
export const ATTENTION_FILE_VERSION = 1;
/** The largest file, as UTF-8 JSON. */
export const MAX_ATTENTION_FILE_BYTES = 512 * 1024;
/** Agent ids that make a file name: Paseo's are UUIDs. */
const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** One agent's saved attention. */
export interface SavedAttention {
  version: typeof ATTENTION_FILE_VERSION;
  agentId: string;
  /** The provider session whose report last changed it. */
  sessionId: string;
  /** When it last changed, epoch milliseconds. */
  savedAt: number;
  /** The agent's attention views, by id. */
  views: ChannelView[];
}

/** `$PASEO_HOME/plugin-data/personal-pi/attention`. */
export function attentionDirectory(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(paseoHome(env), "plugin-data", PLUGIN_ID, "attention");
}

export interface AttentionFiles {
  /** The agent's saved attention, if it owes anything. */
  get(agentId: string): SavedAttention | undefined;
  /** Every agent's saved attention, by agent id. */
  list(): SavedAttention[];
  /**
   * What the agent's session reports now, every view it holds: its attention views are kept,
   * written when they changed, and the file is removed when they owe nothing.
   */
  save(agentId: string, sessionId: string, views: readonly ChannelView[]): void;
  /** Forget the agent's saved attention and delete its file: the agent is gone or archived. */
  remove(agentId: string): void;
  /** Wait for the agent's writes, or every agent's, to reach the disk. */
  flush(agentId?: string): Promise<void>;
  /** Hear which agent's saved attention changed. Returns the unsubscribe. */
  watch(listener: (agentId: string) => void): () => void;
}

type JsonObject = { [key: string]: JsonValue };
const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The view as it is kept: no `live` items, `total` lowered by as many. */
function keep(view: ChannelView): ChannelView {
  const model = isObject(view.model) ? view.model : null;
  const items = model && Array.isArray(model.items) ? model.items : [];
  const kept = items.filter((item) => !(isObject(item) && item.live === true));
  const total = typeof model?.total === "number" ? model.total : items.length;
  return {
    id: view.id,
    kind: view.kind,
    title: view.title,
    model: { items: kept, total: Math.max(kept.length, total - (items.length - kept.length)) },
  };
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** The views held to `limit` bytes in a file: details go first, then the longest view's last items. */
export function bounded(record: SavedAttention, limit = MAX_ATTENTION_FILE_BYTES): SavedAttention {
  if (bytes(record) <= limit) return record;
  const views = record.views.map((view) => {
    const model = view.model as JsonObject;
    const items = (model.items as JsonValue[]).map((item) => {
      if (!isObject(item) || item.detail === undefined) return item;
      const { detail: _detail, ...rest } = item;
      return rest;
    });
    return { ...view, model: { ...model, items } };
  });
  const trimmed = { ...record, views };
  // Each item is measured once; the sizes then move by arithmetic, so trimming is linear in the
  // items, not quadratic. An array of n items is `[` + items + (n - 1) commas + `]`.
  let size = bytes(trimmed);
  if (size <= limit) return trimmed;
  const lists = views.map((view) => {
    const items = (view.model as JsonObject).items as JsonValue[];
    const sizes = items.map(bytes);
    return {
      items,
      sizes,
      total: 2 + sizes.reduce((sum, each) => sum + each, 0) + items.length - 1,
    };
  });
  while (size > limit) {
    let longest: (typeof lists)[number] | undefined;
    for (const list of lists)
      if (list.items.length && (!longest || list.total > longest.total)) longest = list;
    if (!longest) break;
    longest.items.pop();
    const dropped = (longest.sizes.pop() ?? 0) + (longest.items.length ? 1 : 0);
    longest.total -= dropped;
    size -= dropped;
  }
  return trimmed;
}

function readSaved(file: string, agentId: string): SavedAttention | undefined {
  const raw = readFileSync(file, "utf8");
  if (Buffer.byteLength(raw) > MAX_ATTENTION_FILE_BYTES * 2) return undefined;
  const data: unknown = JSON.parse(raw);
  if (
    !isObject(data) ||
    data.version !== ATTENTION_FILE_VERSION ||
    data.agentId !== agentId ||
    typeof data.sessionId !== "string" ||
    typeof data.savedAt !== "number" ||
    !Array.isArray(data.views)
  )
    return undefined;
  const views = data.views.filter(
    (view): view is ChannelView & JsonObject =>
      isObject(view) &&
      typeof view.id === "string" &&
      view.kind === "attention" &&
      typeof view.title === "string" &&
      isObject(view.model) &&
      Array.isArray(view.model.items),
  );
  return { ...(data as unknown as SavedAttention), views: views.map(keep) };
}

export function createAttentionFiles(
  options: { directory?: string; logger?: Logger; now?: () => number } = {},
): AttentionFiles {
  const directory = options.directory ?? attentionDirectory();
  const { logger } = options;
  const now = options.now ?? Date.now;
  const fileOf = (agentId: string) => path.join(directory, `${agentId}.json`);
  let saved: Map<string, SavedAttention> | undefined;
  const listeners = new Set<(agentId: string) => void>();
  /** Each agent's chain of writes, and the agents whose next write has not started. */
  const writes = new Map<string, Promise<void>>();
  const scheduled = new Set<string>();

  /** What is on disk, read once, on first use. */
  const loaded = (): Map<string, SavedAttention> => {
    if (saved) return saved;
    saved = new Map();
    let names: string[] = [];
    try {
      names = readdirSync(directory);
    } catch {
      return saved;
    }
    for (const name of names) {
      const agentId = name.endsWith(".json") ? name.slice(0, -5) : "";
      if (!AGENT_ID.test(agentId)) continue;
      try {
        const record = readSaved(path.join(directory, name), agentId);
        if (record) saved.set(agentId, record);
        else
          logger?.warn({ file: name }, "Personal Pi ignores a saved attention file it cannot read");
      } catch (error) {
        logger?.warn(
          { file: name, err: error },
          "Personal Pi ignores a saved attention file it cannot read",
        );
      }
    }
    return saved;
  };

  const write = async (agentId: string) => {
    scheduled.delete(agentId);
    const record = loaded().get(agentId);
    const file = fileOf(agentId);
    if (!record) {
      await unlink(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      return;
    }
    await mkdir(directory, { recursive: true });
    const temporary = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await writeFile(temporary, `${JSON.stringify(bounded(record))}\n`, "utf8");
    await rename(temporary, file).catch(async (error: unknown) => {
      await unlink(temporary).catch(() => undefined);
      throw error;
    });
  };

  const persist = (agentId: string) => {
    if (scheduled.has(agentId)) return;
    scheduled.add(agentId);
    const next = (writes.get(agentId) ?? Promise.resolve())
      .then(() => write(agentId))
      .catch((error: unknown) => {
        logger?.warn({ agentId, err: error }, "Personal Pi could not save an agent's attention");
      });
    writes.set(agentId, next);
    void next.then(() => {
      if (writes.get(agentId) === next) writes.delete(agentId);
    });
  };

  const announce = (agentId: string) => {
    for (const listener of [...listeners]) {
      try {
        listener(agentId);
      } catch {
        // One listener's failure never stops the others.
      }
    }
  };

  return {
    get: (agentId) => loaded().get(agentId),
    list: () => [...loaded().values()].sort((a, b) => (a.agentId < b.agentId ? -1 : 1)),
    save(agentId, sessionId, views) {
      if (!AGENT_ID.test(agentId)) return;
      const all = loaded();
      const previous = all.get(agentId);
      const kept: ChannelView[] = [];
      for (const view of views) {
        if (view.kind !== "attention") continue;
        if (view.error === undefined) {
          const held = keep(view);
          if (owedIn([held]).owed > 0) kept.push(held);
        } else {
          const before = previous?.views.find((saved) => saved.id === view.id);
          if (before) kept.push(before);
        }
      }
      kept.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const owes = owedIn(kept).owed > 0;
      if (!owes) {
        if (!previous) return;
        all.delete(agentId);
      } else {
        // The same items from a later session (a reopen) are no change: the file stays as it is.
        if (previous && JSON.stringify(previous.views) === JSON.stringify(kept)) return;
        all.set(agentId, {
          version: ATTENTION_FILE_VERSION,
          agentId,
          sessionId,
          savedAt: now(),
          views: kept,
        });
      }
      persist(agentId);
      announce(agentId);
    },
    remove(agentId) {
      if (!loaded().delete(agentId)) return;
      persist(agentId);
      announce(agentId);
    },
    async flush(agentId) {
      if (agentId !== undefined) await writes.get(agentId);
      else await Promise.all([...writes.values()]);
    },
    watch(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
