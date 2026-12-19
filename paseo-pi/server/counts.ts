/**
 * An agent's counts as its Paseo metadata holds them, for a plugin that shows many agents at once
 * (the Workspaces sidebar): one key per extension, `counts.<name>`, beside the `attention.<name>`
 * lists and published by the same publisher (`attention.ts`).
 *
 * pi-todo's `todo.summary` view becomes `counts.todo`, pi-git's `git.summary` becomes
 * `counts.git`, and the questionnaires of a `form` view (`ask.questions`) are counted as
 * `questions` in `counts.ask`:
 *
 *     { "version": 1, "source": "personal-pi", "counts": { "total": 7, "completed": 3 } }
 *
 * A count's name is its key in the view, which never changes meaning. Zeros are left out, and so
 * is a key with nothing to count. What only lasts as long as Pi's process (running subagents and
 * jobs, open questions) is under `live` instead, and goes when the session's connection ends.
 */
import type { ChannelView, JsonValue } from "../shared/channel-protocol.js";

export const COUNTS_PREFIX = "counts.";
export const COUNTS_VERSION = 1;

type JsonObject = { [key: string]: JsonValue };

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `todo.summary` → `counts.todo`, `ask.questions` → `counts.ask`; undefined for any other view. */
export function countsKeyOf(view: Pick<ChannelView, "id" | "kind">): string | undefined {
  if (view.kind !== "form" && !(view.kind === "summary" && view.id.endsWith(".summary")))
    return undefined;
  const name = view.id.split(".", 1)[0]!;
  return /^[a-z][a-z0-9-]*$/.test(name) ? `${COUNTS_PREFIX}${name}` : undefined;
}

/** What a view counts, without zeros and sizes; undefined when that is nothing. */
export function publicCounts(view: ChannelView, source: string): JsonObject | undefined {
  const model = isObject(view.model) ? view.model : {};
  const counts: JsonObject = {};
  const live: JsonObject = {};
  if (view.kind === "form") {
    const open = Array.isArray(model.questionnaires) ? model.questionnaires.length : 0;
    if (open) live.questions = open;
  } else if (Array.isArray(model.counts)) {
    for (const count of model.counts) {
      if (!isObject(count) || typeof count.key !== "string" || count.unit !== undefined) continue;
      if (typeof count.value !== "number" || !(count.value > 0)) continue;
      (count.live === true ? live : counts)[count.key] = count.value;
    }
  }
  return held({ version: COUNTS_VERSION, source, counts, live });
}

/** The counts that outlast Pi's process; undefined when none do. */
export const settledCounts = (entry: JsonObject): JsonObject | undefined =>
  held({ ...entry, live: {} });

/** The entry without an empty `counts` or `live`, or undefined when both are. */
function held({ counts, live, ...entry }: JsonObject): JsonObject | undefined {
  const some = (value: JsonValue | undefined) => isObject(value) && Object.keys(value).length > 0;
  if (!some(counts) && !some(live)) return undefined;
  return {
    ...entry,
    ...(some(counts) ? { counts: counts! } : {}),
    ...(some(live) ? { live: live! } : {}),
  };
}
