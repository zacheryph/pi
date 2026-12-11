/**
 * A push for each new blocking item Paseo does not already alert for. Every questionnaire a
 * Personal Pi session opens for the user (pi-ask's `ask.questions` form view) is also a Paseo
 * question request (`pi/questions.ts`), and Paseo alerts once per agent, when its first request
 * appears (`agent_attention_required`, pushed to a phone while no client is active). So the
 * questionnaire that opens while its agent has no other one waiting pushes nothing from here:
 * Paseo's alert covers it. One that opens while another of the same agent still waits sends one
 * `notifications.send`, whose `open` target is the agent; once all of an agent's questionnaires
 * have closed, the next one is a first again. The plugin's client handles the tap itself
 * (`onNotificationOpen`) and opens the Attention screen on the question; a client without the
 * plugin opens the agent.
 *
 * Only questionnaires. A session waiting on another of Pi's own dialogs is blocking too, but
 * Paseo shows that dialog as a permission request and alerts for it itself. Owed items (a task
 * waiting on you, a review) never push: the session goes on without them, and the Attention
 * screen lists them.
 *
 * **One push per item.** An item is a questionnaire of an agent: `<agentId>/<viewId>/<id>`,
 * pi-ask's id being the asking tool call's. Every item ever pushed is remembered with when, in
 * memory and in `$PASEO_HOME/plugin-data/personal-pi/notified.json`, for `KEEP_MS`, so the same
 * questionnaire heard again (its views sent again on a reconnect, a reload in Pi, another
 * session of the agent, a plugin restart) never pushes twice. Paseo's own `key` (the same key
 * from a plugin within 60 s is dropped) guards the same item once more. A push Paseo refuses for
 * its rate limit is tried again while the item is still open.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import type {
  PluginNotificationSendInput,
  PluginNotificationSendResult,
} from "@getpaseo/plugin/server";

import type { ChannelView, JsonValue } from "../shared/channel-protocol.js";
import { paseoHome, PLUGIN_ID } from "./extension-path.js";
import type { Logger } from "./logger.js";
import type { ViewStore } from "./views.js";

/** How long a pushed item is remembered. */
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** The most items remembered; the oldest go first. */
export const MAX_REMEMBERED = 1_000;
/** How long to wait before trying a push again that Paseo's rate limit refused. */
export const RETRY_MS = 7_000;

/** `$PASEO_HOME/plugin-data/personal-pi/notified.json`. */
export function notifiedFile(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(paseoHome(env), "plugin-data", PLUGIN_ID, "notified.json");
}

/** One open questionnaire that would push. */
export interface BlockingItem {
  /** `<agentId>/<viewId>/<questionnaireId>`: the Attention screen's row key too. */
  key: string;
  agentId: string;
  questionnaireId: string;
  title: string;
  body: string;
}

type JsonObject = { [key: string]: JsonValue };
const record = (value: JsonValue | undefined): JsonObject | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
const text = (value: JsonValue | undefined) => (typeof value === "string" ? value.trim() : "");
const clip = (value: string, max: number) =>
  value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;

/** The open questionnaires in an agent's views, as items that push. */
export function blockingItems(agentId: string, views: readonly ChannelView[]): BlockingItem[] {
  const items: BlockingItem[] = [];
  for (const view of views) {
    if (view.kind !== "form" || view.error !== undefined) continue;
    const questionnaires = record(view.model)?.questionnaires;
    if (!Array.isArray(questionnaires)) continue;
    for (const entry of questionnaires) {
      const questionnaire = record(entry);
      const id = text(questionnaire?.id);
      if (!questionnaire || !id) continue;
      const questions = (Array.isArray(questionnaire.questions) ? questionnaire.questions : [])
        .map((question) => text(record(question)?.question))
        .filter(Boolean);
      const title = text(questionnaire.title) || questions[0] || "A question";
      const body =
        questions.length > 1
          ? `${questions.length} questions: ${questions.join(" · ")}`
          : questions[0] && questions[0] !== title
            ? questions[0]
            : "Pi is waiting for your answer.";
      items.push({
        key: `${agentId}/${view.id}/${id}`,
        agentId,
        questionnaireId: id,
        title: clip(`Pi asks: ${title}`, 160),
        body: clip(body, 500),
      });
    }
  }
  return items;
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
}

export function createBlockingPush(options: {
  send: SendNotification;
  store: ViewStore;
  /** Where pushed items are remembered; `null` keeps them in memory only. */
  file?: string | null;
  now?: () => number;
  logger?: Logger;
  timers?: {
    setTimeout(callback: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
}): BlockingPush {
  const { send, store, logger } = options;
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
  /** Items Paseo confirmed sent or deduplicated, with when. */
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
        logger?.warn({ err: error }, "Personal Pi could not save which questions it pushed"),
      );
  };

  /** The agent's open questionnaires, in its connected sessions, each once. */
  const openItems = (agentId: string): BlockingItem[] => {
    const items = new Map<string, BlockingItem>();
    for (const { sessionId, views } of store.list({ agentId })) {
      if (!store.isConnected(sessionId)) continue;
      for (const item of blockingItems(agentId, views))
        if (!items.has(item.key)) items.set(item.key, item);
    }
    return [...items.values()];
  };
  /** The item if it is still open in a connected session of its agent. */
  const stillOpen = (item: BlockingItem) =>
    openItems(item.agentId).some(({ key }) => key === item.key);
  /** Each agent's questionnaires open when last heard, by key. */
  const waiting = new Map<string, Set<string>>();

  const retry = (item: BlockingItem) => {
    if (stopped || retries.has(item.key)) return;
    retries.set(
      item.key,
      timers.setTimeout(() => {
        retries.delete(item.key);
        if (!stopped && stillOpen(item)) void push(item);
      }, RETRY_MS),
    );
  };

  const push = async (item: BlockingItem) => {
    if (stopped || pushed.has(item.key) || inFlight.has(item.key)) return;
    inFlight.add(item.key);
    let result: PluginNotificationSendResult;
    try {
      result = await send({
        title: item.title,
        body: item.body,
        key: `q-${createHash("sha256").update(item.key).digest("hex").slice(0, 40)}`,
        open: { type: "agent", agentId: item.agentId },
        data: { kind: "question", agentId: item.agentId, key: item.key },
      });
    } catch (error) {
      logger?.warn(
        { agentId: item.agentId, questionnaireId: item.questionnaireId, err: error },
        "Personal Pi could not send a notification for an open question",
      );
      retry(item);
      return;
    } finally {
      inFlight.delete(item.key);
    }
    logger?.info(
      { agentId: item.agentId, questionnaireId: item.questionnaireId, status: result.status },
      "Personal Pi sent a notification for an open question",
    );
    if (result.status === "rate_limited") {
      retry(item);
      return;
    }
    pushed.set(item.key, now());
    save();
  };

  const off = store.watch({}, (event) => {
    if (stopped || event.agentId === null) return;
    const { agentId } = event;
    const items = openItems(agentId);
    const before = waiting.get(agentId) ?? new Set<string>();
    /** How many of the agent's questionnaires wait beside the next new one. */
    let others = items.filter(({ key }) => before.has(key)).length;
    for (const item of items) {
      if (before.has(item.key)) continue;
      // The agent's first waiting questionnaire: Paseo's own alert for its request covers it.
      if (others++ === 0) continue;
      if (!pushed.has(item.key) && !inFlight.has(item.key) && !retries.has(item.key))
        void push(item);
    }
    if (items.length) waiting.set(agentId, new Set(items.map(({ key }) => key)));
    else waiting.delete(agentId);
  });

  return {
    stop() {
      stopped = true;
      off();
      for (const handle of retries.values()) timers.clearTimeout(handle);
      retries.clear();
    },
    flush: () => writing,
  };
}

/** What was remembered on disk, if anything readable. */
function read(file: string | null, logger: Logger | undefined): Array<[string, number]> {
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
      logger?.warn({ err: error }, "Personal Pi ignores a list of pushed questions it cannot read");
    return [];
  }
}
