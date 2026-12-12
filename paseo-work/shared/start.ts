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

export const START_FAILURES = [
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
      /** With a new worktree: its branch. */
      branch: z.string().optional(),
    }),
    z.object({
      ok: z.literal(false),
      /** What to show: never a stack, never secret. */
      message: z.string(),
      reason: z.enum(START_FAILURES),
      /** A worktree created before the agent failed: a retry with the same key reuses it. */
      workspaceId: z.string().optional(),
    }),
  ]),
});
export type StartResult = z.infer<typeof workTicketStart.output>;
