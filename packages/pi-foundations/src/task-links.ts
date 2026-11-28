import type { EventBus } from "@earendil-works/pi-coding-agent";
import { isRecord } from "#src/guards";

/**
 * Task links: one extension says "this is part of the work agent X does" about
 * something it owns (a worktree, a pull request), and another attaches it to
 * whatever that agent works on (pi-todo's tasks), without either holding the
 * other's identifiers. The agent ID is pi-subagent's, the one identity both
 * sides already share.
 *
 * Links travel on one session's own event bus (`pi.events`). A producer
 * announces a link whenever it binds something to an agent or that thing's
 * state changes; announcing the same `kind` and `id` again replaces the
 * earlier state. Consumers keep what they need: nothing here stores links.
 */

/** Channel on `pi.events` that carries every link. */
export const TASK_LINK_CHANNEL = "task-links:announce";
export const TASK_LINK_VERSION = 1;

/** Longest agent ID. */
export const MAX_LINK_AGENT = 200;
/** Longest kind. */
export const MAX_LINK_KIND = 32;
/** Longest id within a kind. */
export const MAX_LINK_ID = 500;
/** Longest label, the text a row shows. */
export const MAX_LINK_LABEL = 100;
/** Longest URL. */
export const MAX_LINK_URL = 2_000;
/** Longest state. */
export const MAX_LINK_STATE = 40;

/** A kind: lowercase words joined by hyphens, e.g. `worktree`, `pr`. */
export const LINK_KIND = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** One link, as it travels on {@link TASK_LINK_CHANNEL}. */
export interface TaskLink {
  version: typeof TASK_LINK_VERSION;
  /** The pi-subagent agent ID whose work this is part of. */
  agent: string;
  /** What it is, e.g. `worktree` or `pr`. A consumer shows kinds it does not know as plain links. */
  kind: string;
  /** Stable and opaque within its kind, e.g. a worktree path or `github.com/acme/web#42`. */
  id: string;
  /** One line a row shows, e.g. a branch name or `PR #42`. */
  label: string;
  /** A web page about it; `https:` only. */
  url?: string;
  /** Its current state in one short line, e.g. `clean`, `checks failing`, `merged`. */
  state?: string;
  /** When the producer observed this state, in epoch milliseconds. */
  at: number;
}

/** What a producer passes to {@link announceLink}: a link without its version. */
export type TaskLinkInput = Omit<TaskLink, "version">;

/** Any C0 or C1 control character, newlines and tabs included. */
// oxlint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** A non-empty single line within `max` UTF-16 units. */
const isLine = (max: number) => (value: unknown) =>
  typeof value === "string" && value.length > 0 && value.length <= max && !CONTROL.test(value);

function isLinkUrl(value: unknown): boolean {
  if (typeof value !== "string" || value.length > MAX_LINK_URL) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/** Why `value` is not a link, or undefined when it is one. */
function linkProblem(value: unknown): string | undefined {
  if (!isRecord(value)) return "a link must be an object";
  if (value.version !== TASK_LINK_VERSION) return `version must be ${TASK_LINK_VERSION}`;
  if (!isLine(MAX_LINK_AGENT)(value.agent))
    return `agent must be one line of at most ${MAX_LINK_AGENT} characters`;
  if (!isLine(MAX_LINK_KIND)(value.kind) || !LINK_KIND.test(value.kind as string))
    return `kind must be lowercase words joined by hyphens, at most ${MAX_LINK_KIND} characters`;
  if (!isLine(MAX_LINK_ID)(value.id))
    return `id must be one line of at most ${MAX_LINK_ID} characters`;
  if (!isLine(MAX_LINK_LABEL)(value.label))
    return `label must be one line of at most ${MAX_LINK_LABEL} characters`;
  if (value.url !== undefined && !isLinkUrl(value.url))
    return `url must be an https: URL of at most ${MAX_LINK_URL} characters`;
  if (value.state !== undefined && !isLine(MAX_LINK_STATE)(value.state))
    return `state must be one line of at most ${MAX_LINK_STATE} characters`;
  if (typeof value.at !== "number" || !Number.isFinite(value.at) || value.at < 0)
    return "at must be a time in epoch milliseconds";
  return undefined;
}

/** A copy of `value` holding only the link's fields, or undefined when it is not a valid link. */
export function readLink(value: unknown): TaskLink | undefined {
  if (linkProblem(value) !== undefined) return undefined;
  const raw = value as TaskLink;
  return {
    version: raw.version,
    agent: raw.agent,
    kind: raw.kind,
    id: raw.id,
    label: raw.label,
    ...(raw.url !== undefined ? { url: raw.url } : {}),
    ...(raw.state !== undefined ? { state: raw.state } : {}),
    at: raw.at,
  };
}

/**
 * Announce `link` on this session's bus. Throws when it breaks the contract: a
 * producer builds links from its own data, so a bad one is a bug to see, not a
 * link to drop quietly. Bound long text first (`oneLine` in `#foundations/format`).
 */
export function announceLink(events: Pick<EventBus, "emit">, link: TaskLinkInput): void {
  const candidate = { version: TASK_LINK_VERSION, ...link };
  const problem = linkProblem(candidate);
  if (problem !== undefined) throw new Error(`task link: ${problem}`);
  events.emit(TASK_LINK_CHANNEL, readLink(candidate));
}

/**
 * Call `handler` with every valid link announced on this session's bus; anything
 * else on the channel is ignored. Returns the unsubscribe.
 */
export function onLink(
  events: Pick<EventBus, "on">,
  handler: (link: TaskLink) => void,
): () => void {
  return events.on(TASK_LINK_CHANNEL, (data) => {
    const link = readLink(data);
    if (link) handler(link);
  });
}
