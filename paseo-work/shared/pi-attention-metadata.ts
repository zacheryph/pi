/**
 * What a Personal Pi agent owes the user, as agent metadata under `pi.attention`: the contract
 * between Personal Pi, which writes it (`server/attention-publisher.ts`), and any reader of
 * Paseo's agent list, such as Work.
 *
 * - **Owner.** Personal Pi owns the key and is its only writer. It writes it whenever what the
 *   agent owes changes, debounced, and the value stays after the agent stops, so a stopped agent
 *   still says what it owes.
 * - **What it holds.** The items of the agent's pi-surface `attention` views. Questions and a
 *   session waiting on a dialog are not here: they travel as Paseo permission requests.
 * - **Cleared.** The key is removed (set to `null`) when the agent owes nothing.
 * - **Versions.** A reader ignores a value whose `version` it does not know, and fields it does
 *   not know in a version it does.
 * - **Size.** Every update to an agent re-sends all of its metadata, so the value stays under
 *   about `MAX_PI_ATTENTION_BYTES` of UTF-8 JSON: items beyond the bound are dropped from the
 *   end of the list, and `total` still counts them.
 * - **Items.** Ready before stale, oldest first. `title` is plain text. `actions` names what
 *   the item offers in Personal Pi (`reply`, `dismiss`, `open`, `loadDetail`), so a reader knows
 *   what a deep link into Personal Pi can do with it; a reader ignores names it does not know.
 *
 * Self-contained (zod only), so a reader can keep a copy of this file.
 */
import { z } from "zod";

/** The agent metadata key. */
export const PI_ATTENTION_KEY = "pi.attention";
/** The value's version: a reader ignores any other. */
export const PI_ATTENTION_VERSION = 1;
/** The largest value, as UTF-8 JSON. */
export const MAX_PI_ATTENTION_BYTES = 4 * 1024;
/** The action names an item may offer. */
export const PI_ATTENTION_ACTIONS = ["reply", "dismiss", "open", "loadDetail"] as const;
export type PiAttentionAction = (typeof PI_ATTENTION_ACTIONS)[number];

export const piAttentionItemSchema = z.object({
  /** The item's id in its view: unique with `viewId`. */
  id: z.string(),
  /** The pi-surface attention view that holds it, e.g. `git.attention`. */
  viewId: z.string(),
  /** What kind of thing it is, e.g. `review`; a reader maps an unknown one to a generic icon. */
  category: z.string(),
  /** Plain text, e.g. "Review acme/web#42". */
  title: z.string(),
  /** Why it needs the user. */
  reason: z.string().optional(),
  /** `stale`: still owed, but what was handed off has changed since. */
  state: z.enum(["ready", "stale"]),
  /** When it became owed, epoch milliseconds. */
  since: z.number(),
  /** A web page about it, `https:` only. */
  link: z.object({ url: z.string(), label: z.string() }).optional(),
  /** What it offers in Personal Pi; names outside `PI_ATTENTION_ACTIONS` are ignored. */
  actions: z.array(z.string()),
});

export const piAttentionSchema = z.object({
  version: z.literal(PI_ATTENTION_VERSION),
  /** Every item the agent owes, those listed and those beyond. */
  total: z.number().int().nonnegative(),
  items: z.array(piAttentionItemSchema),
});

export type PiAttentionItem = z.infer<typeof piAttentionItemSchema>;
export type PiAttention = z.infer<typeof piAttentionSchema>;

/** The value under `pi.attention` in an agent's metadata, or null when absent or not version 1. */
export function readPiAttention(metadata: unknown): PiAttention | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const parsed = piAttentionSchema.safeParse(
    (metadata as Record<string, unknown>)[PI_ATTENTION_KEY],
  );
  return parsed.success ? parsed.data : null;
}
