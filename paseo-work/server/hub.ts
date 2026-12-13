/**
 * Work's hub: the attention sources' rows merged into one list, served to every client that
 * watches, and the router that sends an answer or an action to the source that owns the row.
 *
 * It holds ONE upstream agent-list subscription (the feed) while at least one client
 * watches, and releases it when the last one leaves. A watcher first gets a `snapshot` of
 * every row, once the feed has its first list, and then each change. The plugin server is
 * given no `paseo` of its own: the first watcher's handler context lends it, and it is the
 * same object for the life of the plugin process.
 */
import {
  sortRows,
  type WorkEvent,
  type WorkOutcome,
  type WorkResponse,
  type WorkRow,
} from "../shared/rows.ts";
import type { AgentFeed, WorkPaseo } from "./agents.ts";
import type { WorkspaceFeed } from "./workspaces.ts";
import { errorText, refused, type AttentionSource } from "./sources/types.ts";

/** How long a workspace list that could not start waits for its first retry. */
export const WORKSPACE_RETRY_MS = 30_000;
/** The longest it waits between retries. */
const WORKSPACE_RETRY_MAX_MS = 5 * 60_000;

export interface HubWatch {
  /** Resolves once the snapshot was sent; rejects when the feed could not start. */
  readonly ready: Promise<void>;
  release(): void;
}

export interface WorkHub {
  /** Watch every row: a snapshot, then each change. */
  watch(paseo: WorkPaseo, listener: (event: WorkEvent) => void): HubWatch;
  answer(paseo: WorkPaseo, key: string, response: WorkResponse): Promise<WorkOutcome>;
  run(paseo: WorkPaseo, key: string, action: string, args: unknown): Promise<WorkOutcome>;
  /** The merged rows, in list order. */
  rows(): WorkRow[];
  /**
   * Hear the merged rows each time they change, and once when the first list is in; the
   * listener reads them with `rows()`. Holds nothing open: rows flow while a watcher (a client,
   * or `keepOpen`) holds the feed. Returns the unsubscribe.
   */
  onRows(listener: () => void): () => void;
  /** How many watchers hold the feed open. */
  watchers(): number;
  /** Release everything. */
  close(): Promise<void>;
}

interface Watcher {
  listener: (event: WorkEvent) => void;
  synced: boolean;
}

export function createWorkHub(options: {
  feed: AgentFeed;
  /**
   * The workspace list, started and stopped with the agent feed. Pull requests are not urgent,
   * so a list that cannot start is reported and the rows that need you still flow.
   */
  workspaces?: WorkspaceFeed;
  sources: readonly AttentionSource[];
  onError?: (error: unknown) => void;
  /** How long a workspace list that failed to start waits before it tries again, doubling. */
  workspaceRetryMs?: number;
}): WorkHub {
  const { feed, sources } = options;
  const report = (error: unknown) => options.onError?.(error);
  const workspaceRetryMs = options.workspaceRetryMs ?? WORKSPACE_RETRY_MS;
  const retries = new Set<ReturnType<typeof setTimeout>>();
  const watchers = new Set<Watcher>();
  const rowListeners = new Set<() => void>();
  const rowsChanged = () => {
    for (const listener of rowListeners) {
      try {
        listener();
      } catch (error) {
        report(error);
      }
    }
  };
  /** Each source's latest rows. */
  const bySource = new Map<string, readonly WorkRow[]>();
  /** The merged rows by key, and each one's JSON, to send only what changed. */
  let merged = new Map<string, { row: WorkRow; json: string }>();
  let unwatch: Array<() => void> = [];
  let starting: Promise<void> | null = null;
  let ready = false;

  const send = (watcher: Watcher, event: WorkEvent) => {
    try {
      watcher.listener(event);
    } catch (error) {
      report(error);
    }
  };
  const snapshot = (): WorkEvent => ({
    type: "snapshot",
    rows: sortRows([...merged.values()].map(({ row }) => row)),
  });
  const remerge = () => {
    const next = new Map<string, { row: WorkRow; json: string }>();
    for (const rows of bySource.values())
      for (const row of rows)
        if (!next.has(row.key)) next.set(row.key, { row, json: JSON.stringify(row) });
    const upsert: WorkRow[] = [];
    for (const [key, entry] of next)
      if (merged.get(key)?.json !== entry.json) upsert.push(entry.row);
    const remove = [...merged.keys()].filter((key) => !next.has(key));
    merged = next;
    if (!ready || (!upsert.length && !remove.length)) return;
    const event: WorkEvent = { type: "changed", upsert, remove };
    for (const watcher of watchers) if (watcher.synced) send(watcher, event);
    rowsChanged();
  };
  const syncAll = () => {
    for (const watcher of watchers)
      if (!watcher.synced) {
        watcher.synced = true;
        send(watcher, snapshot());
      }
  };

  /** Bumped by every stop, so a start that finishes after it changes nothing. */
  let epoch = 0;
  const start = (paseo: WorkPaseo): Promise<void> => {
    const mine = epoch;
    unwatch = sources.map((source) =>
      source.watch((rows) => {
        bySource.set(source.id, rows);
        remerge();
      }),
    );
    // Pull requests are not urgent: a failed start is reported and tried again, while rows that
    // need you flow.
    const startWorkspaces = (wait: number): Promise<void> =>
      options.workspaces!.start(paseo).catch((error: unknown) => {
        report(error);
        if (mine !== epoch) return;
        const timer = setTimeout(() => {
          retries.delete(timer);
          if (mine === epoch) void startWorkspaces(Math.min(wait * 2, WORKSPACE_RETRY_MAX_MS));
        }, wait);
        timer.unref?.();
        retries.add(timer);
      });
    const workspaceStart = options.workspaces
      ? startWorkspaces(workspaceRetryMs)
      : Promise.resolve();
    return Promise.all([feed.start(paseo), workspaceStart]).then(() => {
      if (mine !== epoch) return;
      ready = true;
      syncAll();
      rowsChanged();
    });
  };
  const stop = async () => {
    epoch += 1;
    starting = null;
    ready = false;
    for (const timer of retries) clearTimeout(timer);
    retries.clear();
    for (const off of unwatch) off();
    unwatch = [];
    bySource.clear();
    merged = new Map();
    await Promise.all([feed.stop(), options.workspaces?.stop()]);
  };

  const watch = (paseo: WorkPaseo, listener: (event: WorkEvent) => void): HubWatch => {
    const watcher: Watcher = { listener, synced: false };
    watchers.add(watcher);
    if (!starting) {
      const started = start(paseo);
      starting = started;
      started.catch(async (error: unknown) => {
        report(error);
        if (starting === started) await stop();
      });
    }
    const current = starting;
    if (ready) syncAll();
    let released = false;
    return {
      ready: current.then(() => {
        if (!watchers.has(watcher)) return;
        if (!watcher.synced) syncAll();
      }),
      release() {
        if (released) return;
        released = true;
        watchers.delete(watcher);
        if (!watchers.size) void stop();
      },
    };
  };

  /** Act on a row with the feed open: borrowed for the call when no client watches. */
  const withRows = async <T>(paseo: WorkPaseo, act: () => Promise<T>): Promise<T> => {
    const held = watch(paseo, () => undefined);
    try {
      await held.ready;
      return await act();
    } finally {
      held.release();
    }
  };

  const owner = (key: string): { row: WorkRow; source: AttentionSource } | WorkOutcome => {
    const row = merged.get(key)?.row;
    if (!row) return refused("gone", "It no longer needs you.");
    const source = sources.find((each) => each.id === row.source);
    if (!source) return refused("unavailable", `No source ${row.source}.`);
    return { row, source };
  };
  const can = (row: WorkRow, source: AttentionSource, capability: string) =>
    (source.capabilities as readonly string[]).includes(capability) &&
    (row.capabilities as readonly string[]).includes(capability);

  return {
    watch,
    answer: (paseo, key, response) =>
      withRows(paseo, async () => {
        const found = owner(key);
        if (!("source" in found)) return found;
        const { row, source } = found;
        if (!source.answer || !can(row, source, "answer"))
          return refused("unsupported", "This can't be answered here; open it in its agent.");
        try {
          return await source.answer(row, response);
        } catch (error) {
          return refused("failed", errorText(error));
        }
      }),
    run: (paseo, key, action, args) =>
      withRows(paseo, async () => {
        const found = owner(key);
        if (!("source" in found)) return found;
        const { row, source } = found;
        if (!source.run || !can(row, source, action))
          return refused("unsupported", `${action} isn't available here; open it in its agent.`);
        try {
          return await source.run(row, action, args);
        } catch (error) {
          return refused("failed", errorText(error));
        }
      }),
    rows: () => sortRows([...merged.values()].map(({ row }) => row)),
    onRows(listener) {
      rowListeners.add(listener);
      return () => void rowListeners.delete(listener);
    },
    watchers: () => watchers.size,
    async close() {
      watchers.clear();
      await stop();
    },
  };
}
