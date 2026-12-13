/**
 * **Start agent** on a ticket: the contract of `work.ticket.start`, and the pure pieces both
 * sides share: the branch a new worktree gets (`<KEY>-<slug>`) and the metadata key that tags an
 * agent with its ticket (step 12 reads it). Nothing here is secret.
 */
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** The metadata key on every agent started from a ticket; its value is the ticket key, a string. */
export const TICKET_METADATA_KEY = "work.ticket";

/** A Jira key such as `WRK-3`. */
export const TICKET_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

/** The most the appended text may hold. */
export const MAX_EXTRA_CHARS = 20_000;
/** The longest slug a branch name carries after the key. */
export const MAX_SLUG_CHARS = 40;

/** A branch name Git accepts: letters, digits, `-`, `_`, `.` and `/`, starting with a letter or digit. */
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

/** The summary as a branch-name tail: lowercase ASCII words joined by `-`, at most 40 characters. */
export function slugify(summary: string): string {
  const slug = summary
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, MAX_SLUG_CHARS).replace(/-+$/, "");
}

/** `WRK-3-fix-login-redirect`; the key keeps its case. With no usable summary, just the key. */
export function branchName(key: string, summary: string): string {
  const slug = slugify(summary);
  return slug ? `${key}-${slug}` : key;
}

/** Where the agent runs: a workspace you already have, or a new worktree of a project. */
export const startPlacementSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("current"), workspaceId: z.string().min(1) }),
  z.object({
    kind: z.literal("worktree"),
    projectId: z.string().min(1),
    /** Defaults to `<KEY>-<slug>`. */
    branch: z.string().max(200).regex(BRANCH, "A branch name such as WRK-3-fix-login").optional(),
  }),
]);
export type StartPlacement = z.infer<typeof startPlacementSchema>;

/**
 * A branch name that no existing branch has, compared case-insensitively: the daemon names a
 * worktree's branch from a lowercased slug and cuts a branch that already exists from that
 * branch's tip, so Work never asks for a name that is taken. `-2`, `-3`, … follow the wanted one.
 */
export function freeBranchName(wanted: string, existing: Iterable<string>): string {
  const taken = new Set([...existing].map((name) => name.toLowerCase()));
  if (!taken.has(wanted.toLowerCase())) return wanted;
  for (let n = 2; ; n++) {
    const candidate = `${wanted}-${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

export const START_FAILURES = [
  "disabled",
  "settings",
  "signed-out",
  "missing",
  "jira",
  "workspace",
  "worktree",
  "agent",
] as const;

export const workTicketStart = defineRpc({
  name: "work.ticket.start",
  input: z.object({
    key: z.string().regex(TICKET_KEY, "A ticket key such as WRK-3"),
    /** Your own text, appended to the prompt after a separator. */
    extra: z.string().max(MAX_EXTRA_CHARS).default(""),
    placement: startPlacementSchema,
    provider: z.string().min(1).max(200),
    model: z.string().min(1).max(500),
    /** One per press: the same key starts at most one worktree and one agent, so a retry is safe. */
    idempotencyKey: z.string().min(8).max(200),
  }),
  output: z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true),
      agentId: z.string(),
      workspaceId: z.string(),
      /** With a new worktree: the branch the workspace really has. */
      branch: z.string().optional(),
      /** With a new worktree: the branch Work asked for, when it is not the one it got. */
      requestedBranch: z.string().optional(),
    }),
    z.object({
      ok: z.literal(false),
      /** What to show: never a stack, never secret. */
      message: z.string(),
      reason: z.enum(START_FAILURES),
      /** A worktree created before the agent failed, and its branch. */
      workspaceId: z.string().optional(),
      branch: z.string().optional(),
      /**
       * Pressing Start again must take a new idempotency key: the daemon refused the old one for
       * a request that changed (`*_request_key_conflict`), or could not say what became of it.
       */
      freshKey: z.boolean().optional(),
    }),
  ]),
});
export type StartResult = z.infer<typeof workTicketStart.output>;

/** `work.ticket.prompt`: the prompt a start would send now, for the sheet to show. */
export const workTicketPrompt = defineRpc({
  name: "work.ticket.prompt",
  input: z.object({ key: z.string().regex(TICKET_KEY, "A ticket key such as WRK-3") }),
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), prompt: z.string() }),
    z.object({ ok: z.literal(false), message: z.string(), reason: z.enum(START_FAILURES) }),
  ]),
});
export type PromptResult = z.infer<typeof workTicketPrompt.output>;

/**
 * Whether a failure of the daemon's create calls means the same idempotency key must not be
 * used again: the daemon fingerprints a request, so a retry that differs (the ticket changed, a
 * template was edited) is refused with `*_request_key_conflict`, and a request whose outcome
 * is unknown (`outcomeUnknown`, or a lost connection) would be replayed under the same key for
 * good.
 */
export function needsFreshKey(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const fields = error as {
    code?: unknown;
    message?: unknown;
    outcome?: unknown;
    outcomeUnknown?: unknown;
  };
  return (
    (typeof fields.code === "string" && fields.code.endsWith("_request_key_conflict")) ||
    (typeof fields.message === "string" && /_request_key_conflict/.test(fields.message)) ||
    fields.outcome === "unknown" ||
    fields.outcomeUnknown === true
  );
}
