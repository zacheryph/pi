/**
 * The contract other plugins write to: what an agent owes its user, as JSON in the agent's Paseo
 * metadata. Any plugin puts a list under a key of its own, `attention.<name>` (`attention.todo`,
 * `attention.git`), and removes the key when nothing is left:
 *
 *     await paseo.agents.ref(agentId).setMetadata({
 *       "attention.todo": { version: 1, items: [{ id: "limit", title: "Pick the limit" }] },
 *     });
 *
 * Paseo keeps metadata with the agent, sends it to every client as it changes, and deletes it
 * with the agent, so a stopped agent's items still show and nothing needs a connection between
 * the plugins. It travels with every update of the agent: keep the lists small.
 *
 * Metadata is untrusted JSON. A list or item this cannot read is left out, never thrown on.
 */

/** Every key starts with this; the rest names who wrote the list. */
export const ATTENTION_PREFIX = "attention.";
/** The contract's version: a list with another one is not read. */
export const ATTENTION_VERSION = 1;
/** The most items read from one list; `total` still counts the rest. */
export const MAX_ITEMS = 100;

const KEY = /^attention\.[a-z][a-z0-9-]*$/;

/** The most choices read from one question. */
export const MAX_OPTIONS = 8;

/** One answer to choose. */
export interface Choice {
  label: string;
  /** What it means or costs, always shown in full. */
  description?: string;
}

/**
 * Makes an item a question answered from the Attention screen, by picking from `options` or in
 * the user's own words; the item's `detail`, else its `reason`, is the question. The answer goes
 * to the agent in an ordinary message, as a list item that names `ref` (`compose.ts`):
 *
 *     - Pick the limit [todo:limit@12]: 8
 */
export interface AttentionAsk {
  /** Names this question to whoever reads the answer, and changes when the question does. */
  ref: string;
  options?: readonly Choice[];
  /** Several options may be chosen. */
  multiSelect?: boolean;
}

/** One thing the agent's user is asked to do. Text is plain, never Markdown. */
export interface AttentionItem {
  /** Stable while the item lasts, and unique in its list. */
  id: string;
  title: string;
  /** What it is, for the icon and label: `task`, `review`, `findings`, or a word of your own. */
  category?: string;
  /** Why it needs the user, in a line. */
  reason?: string;
  /** The whole of it, line breaks kept. */
  detail?: string;
  /** `stale`: still owed, but what it is about has changed since. Default `ready`. */
  state?: "ready" | "stale";
  /** When it was raised, epoch milliseconds. */
  since?: number;
  /** A page about it; only `https:` opens. */
  link?: { url: string; label: string };
  /** The item is a question to answer here. */
  ask?: AttentionAsk;
  /** The writer left out `detail` or what the choices mean, to keep the list small. */
  shortened?: boolean;
}

/** What sits under one `attention.<name>` key. */
export interface AttentionItems {
  version: typeof ATTENTION_VERSION;
  items: readonly AttentionItem[];
  /** How many there are, when `items` does not hold them all. */
  total?: number;
  /** Who wrote it, so a writer clears only its own keys. Not shown. */
  source?: string;
}

/** A list as read, with the `<name>` of its key. */
export interface NamedItems {
  name: string;
  items: readonly AttentionItem[];
  total: number;
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

const finite = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

function readLink(value: unknown): AttentionItem["link"] {
  if (!isRecord(value)) return undefined;
  const url = text(value.url);
  if (url === undefined) return undefined;
  try {
    if (new URL(url).protocol !== "https:") return undefined;
  } catch {
    return undefined;
  }
  return { url, label: text(value.label) ?? url };
}

function readAsk(value: unknown): AttentionAsk | undefined {
  if (!isRecord(value)) return undefined;
  const ref = text(value.ref);
  if (ref === undefined || /[[\]\r\n]/.test(ref)) return undefined;
  const options = (Array.isArray(value.options) ? value.options.slice(0, MAX_OPTIONS) : []).flatMap(
    (option): Choice[] => {
      const label = isRecord(option) ? text(option.label) : undefined;
      if (label === undefined) return [];
      const description = text((option as Record<string, unknown>).description);
      return [{ label, ...(description === undefined ? {} : { description }) }];
    },
  );
  return {
    ref,
    ...(options.length ? { options } : {}),
    ...(value.multiSelect === true ? { multiSelect: true } : {}),
  };
}

function readItem(value: unknown): AttentionItem | undefined {
  if (!isRecord(value)) return undefined;
  const id = text(value.id);
  const title = text(value.title);
  if (id === undefined || title === undefined) return undefined;
  const category = text(value.category);
  const reason = text(value.reason);
  const detail = text(value.detail);
  const since = finite(value.since);
  const link = readLink(value.link);
  const ask = readAsk(value.ask);
  return {
    id,
    title,
    state: value.state === "stale" ? "stale" : "ready",
    ...(category === undefined ? {} : { category }),
    ...(reason === undefined ? {} : { reason }),
    ...(detail === undefined ? {} : { detail }),
    ...(since === undefined ? {} : { since }),
    ...(link === undefined ? {} : { link }),
    ...(ask === undefined ? {} : { ask }),
    ...(value.shortened === true ? { shortened: true } : {}),
  };
}

/** Every `attention.<name>` list in an agent's metadata that holds something, by name. */
export function readAttention(metadata: unknown): NamedItems[] {
  if (!isRecord(metadata)) return [];
  const lists: NamedItems[] = [];
  for (const [key, value] of Object.entries(metadata)) {
    if (!KEY.test(key) || !isRecord(value)) continue;
    if (value.version !== ATTENTION_VERSION || !Array.isArray(value.items)) continue;
    const byId = new Map<string, AttentionItem>();
    for (const raw of value.items.slice(0, MAX_ITEMS)) {
      const item = readItem(raw);
      if (item && !byId.has(item.id)) byId.set(item.id, item);
    }
    const total = Math.max(byId.size, Math.floor(finite(value.total) ?? 0));
    if (total > 0)
      lists.push({ name: key.slice(ATTENTION_PREFIX.length), items: [...byId.values()], total });
  }
  return lists.sort((a, b) => (a.name < b.name ? -1 : 1));
}
