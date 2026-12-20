/**
 * What each Personal Pi agent owes the user, published in the agent's Paseo metadata, where any
 * plugin can read it (the Attention plugin does; `paseo/attention/client/items.ts` has the
 * contract). Each extension's attention view is a key of its own: pi-todo's `todo.attention`
 * becomes `attention.todo`, pi-git's `git.attention` becomes `attention.git`. Its counts go the
 * same way, as `counts.todo` and `counts.git` (`counts.ts`).
 *
 * Paseo keeps metadata with the agent: it outlasts the session and this process, and goes with the
 * agent. It also travels with every update of the agent, to every client, so items are flattened
 * to plain text and held to `MAX_LIST_BYTES` a key, and a write happens only when they changed.
 * Items marked `live` end with Pi's process, so they are never published; `live` counts are, and
 * go when the session's connection ends.
 *
 * **Nothing in the provider may wait for a write.** The daemon runs metadata changes in the same
 * per-agent queue as opening and closing its session, so waiting for one there would never end.
 *
 * What was last reported also stands in for a session's views while its Pi is between two
 * connections (`stop-gate.ts`).
 */
import type { PluginHandlerContext } from "@getpaseo/plugin/server";

import { owedIn, type Owed } from "../shared/attention.js";
import type { ChannelView, JsonValue } from "../shared/channel-protocol.js";
import { COUNTS_PREFIX, countsKeyOf, publicCounts, settledCounts } from "./counts.js";
import type { Logger } from "./logger.js";

/** The contract's version. */
export const ATTENTION_VERSION = 1;
/** Marks the keys this plugin wrote: it changes and removes no others. */
export const ATTENTION_SOURCE = "personal-pi";
/** The largest list, as UTF-8 JSON. */
export const MAX_LIST_BYTES = 32 * 1024;
/** The longest detail, in UTF-16 units: enough to know what is asked; the agent has the rest. */
export const MAX_DETAIL = 2_000;
/** How long to wait before writing again after a failure; after the last, the next change tries. */
export const RETRY_MS: readonly number[] = [1_000, 2_000, 5_000, 10_000];

/**
 * Detail fields that only say when something was last looked at. They change on every poll, and
 * publishing them would touch the agent each time.
 */
const VOLATILE_FIELDS = new Set(["Observed"]);

type JsonObject = { [key: string]: JsonValue };
type Lists = ReadonlyMap<string, JsonObject>;
type PaseoAgents = Pick<PluginHandlerContext["paseo"], "agents">;

/** An agent's metadata, as the publisher reads and changes it. */
export interface AgentMetadata {
  /** The agent's metadata now, or undefined when Paseo does not have the agent. */
  read(agentId: string): Promise<Readonly<Record<string, unknown>> | undefined>;
  /** Replace these keys; `null` removes one. */
  write(agentId: string, patch: Record<string, JsonValue>): Promise<void>;
}

export const paseoMetadata = (paseo: PaseoAgents): AgentMetadata => ({
  async read(agentId) {
    const found = await paseo.agents.ref(agentId).refresh();
    return found ? (found.agent.metadata ?? {}) : undefined;
  },
  write: (agentId, patch) => paseo.agents.ref(agentId).setMetadata(patch),
});

export interface AttentionPublisher {
  /** Paseo's API, once a hook or handler has it: what was reported before is written now. */
  connect(metadata: AgentMetadata): void;
  /** Every view the agent's session holds now. Returns at once; the write follows. */
  report(agentId: string, views: readonly ChannelView[]): void;
  /** The session's connection ended: what only its process held is gone, what it owes stands. */
  ended(agentId: string): void;
  /** What the agent owed when its session last reported. */
  owed(agentId: string): Owed;
  /** Stop retrying. */
  close(): void;
}

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** `todo.attention` → `attention.todo`; undefined for an id that makes no key. */
export function keyOf(viewId: string): string | undefined {
  const name = viewId.replace(/\.attention$/, "").replaceAll(".", "-");
  return /^[a-z][a-z0-9-]*$/.test(name) ? `attention.${name}` : undefined;
}

/** A pi-surface line (text, a span or several) as plain text. */
function plain(line: JsonValue | undefined): string {
  if (typeof line === "string") return line;
  if (Array.isArray(line)) return line.map(plain).join("");
  return isObject(line) && typeof line.text === "string" ? line.text : "";
}

/** A pi-surface detail (text, or blocks) as plain text. */
export function plainDetail(detail: JsonValue | undefined): string {
  if (typeof detail === "string") return detail;
  if (!Array.isArray(detail)) return "";
  const paragraphs = detail.map((block) => {
    if (!isObject(block)) return "";
    if (typeof block.heading === "string") return block.heading;
    if (typeof block.text === "string") return block.text;
    if (Array.isArray(block.bullets)) return block.bullets.map((b) => `• ${plain(b)}`).join("\n");
    if (Array.isArray(block.lines)) return block.lines.map(plain).join("\n");
    if (Array.isArray(block.fields))
      return block.fields
        .flatMap((field) =>
          Array.isArray(field) && !VOLATILE_FIELDS.has(plain(field[0]))
            ? [`${plain(field[0])}: ${plain(field[1])}`]
            : [],
        )
        .join("\n");
    return "";
  });
  return paragraphs.filter(Boolean).join("\n\n");
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

function publicItem(item: JsonObject): JsonObject | undefined {
  const title = plain(item.title);
  if (typeof item.id !== "string" || !title) return undefined;
  const detail = clip(plainDetail(item.detail), MAX_DETAIL);
  return {
    id: item.id,
    title,
    ...(typeof item.category === "string" ? { category: item.category } : {}),
    ...(typeof item.reason === "string" && item.reason ? { reason: item.reason } : {}),
    ...(detail ? { detail } : {}),
    ...(item.state === "stale" ? { state: "stale" } : {}),
    ...(typeof item.since === "number" ? { since: item.since } : {}),
    ...(isObject(item.link) ? { link: item.link } : {}),
    ...(isObject(item.ask) ? { ask: item.ask } : {}),
  };
}

/** The item without its long parts: its detail and what each choice means. */
function shorten({ detail, ask, ...item }: JsonObject): JsonObject {
  const options = isObject(ask) && Array.isArray(ask.options) ? ask.options : undefined;
  const explained = options?.some((option) => isObject(option) && "description" in option);
  return {
    ...item,
    ...(isObject(ask)
      ? {
          ask: {
            ...ask,
            ...(options
              ? { options: options.map((o) => (isObject(o) ? { label: o.label ?? "" } : o)) }
              : {}),
          },
        }
      : {}),
    ...(detail !== undefined || explained ? { shortened: true } : {}),
  };
}

/** An attention view as its key holds it, or undefined when it owes nothing that lasts. */
export function publicList(view: ChannelView, limit = MAX_LIST_BYTES): JsonObject | undefined {
  const model = isObject(view.model) ? view.model : {};
  const all = Array.isArray(model.items) ? model.items : [];
  const lasting = all.filter((item) => !(isObject(item) && item.live === true));
  const counted = typeof model.total === "number" ? model.total : all.length;
  const total = Math.max(lasting.length, counted - (all.length - lasting.length));
  if (total <= 0) return undefined;
  let items: JsonObject[] = lasting.flatMap((item) => {
    const found = isObject(item) ? publicItem(item) : undefined;
    return found ? [found] : [];
  });
  const list = () => ({ version: ATTENTION_VERSION, source: ATTENTION_SOURCE, items, total });
  // Too large: the last items lose their long parts first, as many as it takes, and say so;
  // then the last items go, and `total` still counts them.
  for (let at = items.length - 1; at >= 0 && bytes(list()) > limit; at--)
    items = items.with(at, shorten(items[at]!));
  while (items.length && bytes(list()) > limit) items = items.slice(0, -1);
  return list();
}

/**
 * JSON with sorted keys, so a list read back from Paseo compares equal however it was stored.
 */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, each: unknown) =>
    isObject(each)
      ? Object.fromEntries(Object.entries(each).sort(([a], [b]) => (a < b ? -1 : 1)))
      : each,
  ) ?? "";

/** What to change in the agent's metadata to hold exactly these lists, leaving others' keys. */
export function metadataPatch(
  metadata: Readonly<Record<string, unknown>>,
  lists: Lists,
): Record<string, JsonValue> {
  const patch: Record<string, JsonValue> = {};
  for (const [key, list] of lists)
    if (canonical(metadata[key]) !== canonical(list)) patch[key] = list;
  for (const [key, value] of Object.entries(metadata))
    if (
      (key.startsWith("attention.") || key.startsWith(COUNTS_PREFIX)) &&
      !lists.has(key) &&
      isObject(value) &&
      value.source === ATTENTION_SOURCE
    )
      patch[key] = null;
  return patch;
}

export function createAttentionPublisher(
  options: { logger?: Logger; retryMs?: readonly number[] } = {},
): AttentionPublisher {
  const { logger } = options;
  const retryMs = options.retryMs ?? RETRY_MS;
  const agents = new Map<
    string,
    {
      lists: Lists;
      owed: Owed;
      /** The lists changed since the last write that went through. */
      dirty: boolean;
      writing: boolean;
      failures: number;
      timer: ReturnType<typeof setTimeout> | undefined;
    }
  >();
  let metadata: AgentMetadata | undefined;
  let closed = false;

  const sync = async (agentId: string) => {
    const agent = agents.get(agentId);
    if (!agent || !metadata || agent.writing || agent.timer || closed) return;
    agent.writing = true;
    try {
      while (agent.dirty) {
        agent.dirty = false;
        const now = await metadata.read(agentId);
        // A new agent's session reports before Paseo can look the agent up.
        if (!now) throw new Error("Paseo does not have the agent");
        const patch = metadataPatch(now, agent.lists);
        if (Object.keys(patch).length) await metadata.write(agentId, patch);
        agent.failures = 0;
      }
    } catch (error) {
      agent.dirty = true;
      const wait = retryMs[agent.failures];
      agent.failures += 1;
      if (wait === undefined) {
        agent.failures = 0;
        logger?.warn({ agentId, err: error }, "Personal Pi could not publish what an agent owes");
      } else if (!closed) {
        agent.timer = setTimeout(() => {
          agent.timer = undefined;
          void sync(agentId);
        }, wait);
        agent.timer.unref?.();
      }
    } finally {
      agent.writing = false;
    }
  };

  /** Hold these lists for the agent, and write them when they are not what it held. */
  const hold = (agentId: string, lists: Lists) => {
    const before = agents.get(agentId);
    if (before && canonical([...before.lists]) === canonical([...lists])) return;
    const owed = { blocking: 0, owed: 0 };
    for (const [key, list] of lists)
      if (!key.startsWith(COUNTS_PREFIX)) owed.owed += Number(list.total);
    if (before) Object.assign(before, { lists, owed, dirty: true });
    else
      agents.set(agentId, {
        lists,
        owed,
        dirty: true,
        writing: false,
        failures: 0,
        timer: undefined,
      });
    void sync(agentId);
  };

  return {
    connect(next) {
      metadata = next;
      for (const agentId of agents.keys()) void sync(agentId);
    },
    report(agentId, views) {
      const before = agents.get(agentId);
      const lists = new Map<string, JsonObject>();
      for (const view of views) {
        const owes = view.kind === "attention";
        const key = owes ? keyOf(view.id) : countsKeyOf(view);
        if (key === undefined) continue;
        // A view that failed says nothing: what it last held stands.
        const list =
          view.error !== undefined
            ? before?.lists.get(key)
            : owes
              ? publicList(view)
              : publicCounts(view, ATTENTION_SOURCE);
        if (list) lists.set(key, list);
      }
      hold(agentId, lists);
    },
    ended(agentId) {
      const before = agents.get(agentId);
      if (!before) return;
      const lists = new Map<string, JsonObject>();
      for (const [key, list] of before.lists) {
        const kept = key.startsWith(COUNTS_PREFIX) ? settledCounts(list) : list;
        if (kept) lists.set(key, kept);
      }
      hold(agentId, lists);
    },
    owed: (agentId) => agents.get(agentId)?.owed ?? owedIn([]),
    close() {
      closed = true;
      for (const { timer } of agents.values()) clearTimeout(timer);
    },
  };
}
