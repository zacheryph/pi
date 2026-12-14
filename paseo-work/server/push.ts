/**
 * A push for each new blocking row Paseo does not already alert for, from any provider. Every
 * blocking row is a pending permission request (a `question` or a `permission` row), and Paseo
 * alerts once per agent, when its first request appears (`agent_attention_required`, pushed to
 * a phone while no client is active). So a row that appears while its agent has no other
 * blocking row pushes nothing from here: Paseo's alert covers it. One that appears while
 * another of the same agent still waits sends one `notifications.send`, whose `open` target is
 * the agent; once all of an agent's blocking rows are gone, the next one is a first again. The
 * plugin's client handles the tap itself (`onNotificationOpen`) and opens the Work screen on
 * the row; a client without the plugin opens the agent.
 *
 * Only blocking rows. Errors and owed items never push: nothing waits on them.
 *
 * **One push per row.** Every row key ever pushed is remembered with when, in memory and in
 * `$PASEO_HOME/plugin-data/work/notified.json`, for `KEEP_MS`, so the same row heard again (the
 * feed restarting, a plugin restart) never pushes twice. Paseo's own `key` (the same key from a
 * plugin within 60 s is dropped) guards the same row once more. A push Paseo refuses for its
 * rate limit is tried again while the row is still open.
 *
 * Moved from Personal Pi's `server/push.ts`, which watched its own views; this reads the
 * hub's rows.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import type {
  PluginNotificationSendInput,
  PluginNotificationSendResult,
} from "@getpaseo/plugin/server";

import type { WorkRow } from "../shared/rows.ts";
import { permissionKey } from "./sources/paseo-native.ts";

/** The plugin's id in `paseo-plugin.json`. */
export const PLUGIN_ID = "work";
/** How long a pushed row is remembered. */
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** The most rows remembered; the oldest go first. */
export const MAX_REMEMBERED = 1_000;
/** How long to wait before trying a push again that Paseo's rate limit refused. */
export const RETRY_MS = 7_000;

/** `$PASEO_HOME`, `~/.paseo` when unset, as the daemon resolves it. */
function paseoHome(env: NodeJS.ProcessEnv): string {
  const raw = env.PASEO_HOME ?? "~/.paseo";
  const expanded =
    raw === "~" ? homedir() : raw.startsWith("~/") ? path.join(homedir(), raw.slice(2)) : raw;
  return path.resolve(expanded);
}

/** `$PASEO_HOME/plugin-data/work/notified.json`. */
export function notifiedFile(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(paseoHome(env), "plugin-data", PLUGIN_ID, "notified.json");
}

const clip = (value: string, max: number) =>
  value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;

/** The rows that would push: those an agent waits on. */
export const isBlocking = (row: WorkRow): boolean =>
  row.blocking && (row.kind === "question" || row.kind === "permission");

/** What one row pushes. */
export function pushFor(row: WorkRow): Pick<PluginNotificationSendInput, "title" | "body"> {
  const body =
    row.reason?.trim() ||
    (row.kind === "question" ? "An agent is waiting for your answer." : "An agent needs approval.");
  return {
    title: clip(
      row.kind === "question" ? `Asks: ${row.title}` : `Needs approval: ${row.title}`,
      160,
    ),
    body: clip(body, 500),
  };
}

/** What the push needs of the plugin's server context. */
export type SendNotification = (
  input: PluginNotificationSendInput,
) => Promise<PluginNotificationSendResult>;

export interface BlockingPush {
  /** Stop listening; pushes in flight finish. */
  stop(): void;
  /** Wait for what is remembered to reach the disk. */
  flush(): Promise<void>;
  /**
   * `agent.permission.before` reported this request. Paseo alerts only for an agent's first
   * request while none other is pending, yet the hook fires for every one, so the reports give
   * the order in which requests arrived: it breaks ties on `since`.
   */
  alerted(agentId: string, requestId: string): void;
}

/** The rows the push reads: the hub's. */
export interface PushRows {
  rows(): readonly WorkRow[];
  onRows(listener: () => void): () => void;
}

export interface PushLogger {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

export function createBlockingPush(options: {
  send: SendNotification;
  rows: PushRows;
  /** Where pushed rows are remembered; `null` keeps them in memory only. */
  file?: string | null;
  now?: () => number;
  logger?: PushLogger;
  timers?: {
    setTimeout(callback: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
}): BlockingPush {
  const { send, logger } = options;
  const file = options.file === undefined ? notifiedFile() : options.file;
  const now = options.now ?? Date.now;
  const timers = options.timers ?? {
    setTimeout: (callback: () => void, ms: number) => {
      const handle = setTimeout(callback, ms);
      handle.unref();
      return handle;
    },
    clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  /** Rows Paseo confirmed sent or deduplicated, with when. */
  const pushed = new Map<string, number>(read(file, logger));
  const inFlight = new Set<string>();
  const retries = new Map<string, unknown>();
  let stopped = false;
  let writing: Promise<void> = Promise.resolve();
  let dirty = false;

  const forgetOld = () => {
    const cutoff = now() - KEEP_MS;
    for (const [key, at] of pushed) if (at < cutoff) pushed.delete(key);
    while (pushed.size > MAX_REMEMBERED) pushed.delete(pushed.keys().next().value as string);
  };
  forgetOld();
  const save = () => {
    if (!file || dirty) return;
    dirty = true;
    writing = writing
      .then(async () => {
        dirty = false;
        forgetOld();
        await mkdir(path.dirname(file), { recursive: true });
        const temporary = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
        await writeFile(temporary, `${JSON.stringify({ version: 1, pushed: [...pushed] })}\n`);
        await rename(temporary, file).catch(async (error: unknown) => {
          await unlink(temporary).catch(() => undefined);
          throw error;
        });
      })
      .catch((error: unknown) =>
        logger?.warn({ err: error }, "Work could not save which rows it pushed"),
      );
  };

  /** The row if it still waits. */
  const stillOpen = (row: WorkRow) => options.rows.rows().some(({ key }) => key === row.key);
  /** The order in which `agent.permission.before` reported each agent's requests. */
  const reported = new Map<string, string[]>();
  /** Each agent's blocking rows when last heard, by key. */
  const waiting = new Map<string, Set<string>>();

  const retry = (row: WorkRow) => {
    if (stopped || retries.has(row.key)) return;
    retries.set(
      row.key,
      timers.setTimeout(() => {
        retries.delete(row.key);
        if (!stopped && stillOpen(row)) void push(row);
      }, RETRY_MS),
    );
  };

  const push = async (row: WorkRow) => {
    if (stopped || pushed.has(row.key) || inFlight.has(row.key)) return;
    inFlight.add(row.key);
    let result: PluginNotificationSendResult;
    try {
      result = await send({
        ...pushFor(row),
        key: `w-${createHash("sha256").update(row.key).digest("hex").slice(0, 40)}`,
        open: { type: "agent", agentId: row.agentId },
        data: { kind: "work", agentId: row.agentId, key: row.key },
      });
    } catch (error) {
      logger?.warn(
        { agentId: row.agentId, key: row.key, err: error },
        "Work could not send a notification for a blocking row",
      );
      retry(row);
      return;
    } finally {
      inFlight.delete(row.key);
    }
    logger?.info(
      { agentId: row.agentId, key: row.key, status: result.status },
      "Work sent a notification for a blocking row",
    );
    if (result.status === "rate_limited") {
      retry(row);
      return;
    }
    pushed.set(row.key, now());
    save();
  };

  const off = options.rows.onRows(() => {
    if (stopped) return;
    const byAgent = new Map<string, WorkRow[]>();
    for (const row of options.rows.rows()) {
      if (!isBlocking(row)) continue;
      const list = byAgent.get(row.agentId) ?? [];
      list.push(row);
      byAgent.set(row.agentId, list);
    }
    for (const agentId of waiting.keys()) if (!byAgent.has(agentId)) waiting.delete(agentId);
    for (const [agentId, items] of byAgent) {
      const before = waiting.get(agentId) ?? new Set<string>();
      /** How many of the agent's blocking rows wait beside the next new one. */
      let others = items.filter(({ key }) => before.has(key)).length;
      // Oldest first, so an agent's first request is the one Paseo alerts for. Two that tie on
      // `since` (first seen in the same list) go in the order the hook reported them; one it
      // never reported (Work started while it was pending) counts as the oldest.
      const order = reported.get(agentId) ?? [];
      const rank = (row: WorkRow) =>
        order.findIndex((id) => permissionKey(agentId, id) === row.key);
      for (const row of [...items].sort(
        (a, b) => a.since - b.since || rank(a) - rank(b) || a.key.localeCompare(b.key),
      )) {
        if (before.has(row.key)) continue;
        // The agent's first waiting request: Paseo's own alert for it covers it.
        if (others++ === 0) continue;
        if (!pushed.has(row.key) && !inFlight.has(row.key) && !retries.has(row.key)) void push(row);
      }
      waiting.set(agentId, new Set(items.map(({ key }) => key)));
    }
  });

  return {
    stop() {
      stopped = true;
      off();
      for (const handle of retries.values()) timers.clearTimeout(handle);
      retries.clear();
    },
    flush: () => writing,
    alerted(agentId, requestId) {
      if (stopped) return;
      const order = (reported.get(agentId) ?? []).filter((id) => id !== requestId);
      order.push(requestId);
      reported.delete(agentId);
      reported.set(agentId, order.slice(-50));
      while (reported.size > MAX_REMEMBERED) reported.delete(reported.keys().next().value!);
    },
  };
}

/** What was remembered on disk, if anything readable. */
function read(file: string | null, logger: PushLogger | undefined): Array<[string, number]> {
  if (!file) return [];
  try {
    const data = JSON.parse(readFileSync(file, "utf8")) as { version?: unknown; pushed?: unknown };
    if (data.version !== 1 || !Array.isArray(data.pushed)) return [];
    return data.pushed.filter(
      (entry): entry is [string, number] =>
        Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "number",
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      logger?.warn({ err: error }, "Work ignores a list of pushed rows it cannot read");
    return [];
  }
}
