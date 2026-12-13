/**
 * What needs you, as one row per thing: the only shape Work's screen reads. Every attention
 * source (`server/sources/`) produces these rows, the server merges them and serves them
 * through `work.watch`, and `work.answer` and `work.run` act on one by its key.
 *
 * - `question`: an agent waits on answers to a Paseo `question` permission request, from any
 *   provider (Personal Pi raises its questionnaires this way). `questions` holds them.
 * - `permission`: an agent waits on any other permission request; `actions` are its buttons.
 * - `error`: an agent stopped on an error (`requiresAttention`, `attentionReason: "error"`).
 * - `owed`: something an agent owes you that does not block it, such as a pull request to
 *   review, from Personal Pi's `pi.attention` agent metadata.
 * - `pr`: a pull request (draft, open or merged) and its status, from Paseo's workspace list. It is
 *   not something that needs you: it never blocks, the screen lists it in its own "Pull
 *   requests" section, and it is left out of the sidebar's count, the agents' pills and pushes.
 *   It has no agent (`agentId` is empty) and `pr` holds what the section shows.
 *
 * `capabilities` says what the row's source can do with it here. What it cannot do happens
 * in another plugin's panel, which `deepLink` names (`workspaceLayout(workspaceId).open(deepLink)`).
 */
import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const WORK_KINDS = ["question", "permission", "error", "owed", "pr"] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

/** What a source can do with a row: answer it, reply to it, dismiss it, open it, load more. */
export const WORK_CAPABILITIES = ["answer", "reply", "dismiss", "open", "loadDetail"] as const;
export type WorkCapability = (typeof WORK_CAPABILITIES)[number];

export const workQuestionSchema = z.object({
  question: z.string(),
  /** What Paseo keys the answer by: unique within the request. */
  header: z.string(),
  options: z.array(z.object({ label: z.string(), description: z.string().optional() })),
  multiSelect: z.boolean(),
});
export type WorkQuestion = z.infer<typeof workQuestionSchema>;

/** A button a permission request offers, as Paseo describes it. */
export const workActionSchema = z.object({
  id: z.string(),
  label: z.string(),
  behavior: z.enum(["allow", "deny"]),
  variant: z.enum(["primary", "secondary", "danger"]).optional(),
});
export type WorkAction = z.infer<typeof workActionSchema>;

/** A panel in another plugin that can do what Work cannot: `<pluginId>/<panelId>` and its params. */
export const workDeepLinkSchema = z.object({
  panelId: z.string(),
  params: z.record(z.string(), z.union([z.string(), z.number()])),
});
export type WorkDeepLink = z.infer<typeof workDeepLinkSchema>;

/**
 * A pull request's group, in the order the section lists them and the order that decides it
 * when several apply (`shared/pull-requests.ts`): the first that fits wins.
 */
export const PR_GROUPS = [
  "failing",
  "changes",
  "conflicting",
  "ready",
  "waiting",
  "draft",
  "merged",
] as const;
export type PrGroup = (typeof PR_GROUPS)[number];

/**
 * A listed pull request's state, which the Pull requests filter chooses by. A closed pull
 * request that was not merged has none and is not listed.
 */
export const PR_STATES = ["draft", "open", "merged"] as const;
export type PrState = (typeof PR_STATES)[number];

/** What a `pr` row shows about its pull request. */
export const workPrSchema = z.object({
  group: z.enum(PR_GROUPS),
  state: z.enum(PR_STATES),
  number: z.number().optional(),
  /** `owner/name`, when Paseo knows the repository. */
  repo: z.string().optional(),
  branch: z.string().optional(),
  /** The workspace's name: the most recently active of the workspaces on this pull request. */
  workspaceName: z.string(),
  /**
   * Every workspace on this pull request (two on one branch share it), the row's own first.
   * The pull request is one row, and each of them finds it.
   */
  workspaceIds: z.array(z.string()),
  draft: z.boolean(),
  conflicting: z.boolean(),
  review: z.enum(["approved", "changes_requested", "pending"]).optional(),
  checksStatus: z.enum(["success", "pending", "failure", "none"]).optional(),
  /** Counts of the checks that ran (skipped and cancelled ones left out). */
  checks: z.object({ passed: z.number(), failed: z.number(), pending: z.number() }).optional(),
  /** The agents in those workspaces, each of which the pane can open. */
  agentIds: z.array(z.string()),
  /**
   * Personal Pi review requests for this same pull request (`pi.attention` owed items of
   * category `review` whose link is the PR's URL). Each is folded into this row: the screen
   * lists the PR once and opens the item's `deepLink` from here.
   */
  reviews: z.array(
    z.object({
      /** The owed row's key. */
      key: z.string(),
      agentId: z.string(),
      /** The agent's workspace: where the deep link opens. */
      workspaceId: z.string(),
      title: z.string(),
      deepLink: workDeepLinkSchema.optional(),
    }),
  ),
});
export type WorkPr = z.infer<typeof workPrSchema>;

export const workRowSchema = z.object({
  /** Unique across every source and agent. */
  key: z.string(),
  agentId: z.string(),
  /** The agent's workspace; empty when Paseo did not say. */
  workspaceId: z.string(),
  /** The source that produced it, e.g. `paseo` or `pi`. */
  source: z.string(),
  kind: z.enum(WORK_KINDS),
  title: z.string(),
  reason: z.string().optional(),
  /** When it started needing you, epoch milliseconds. */
  since: z.number(),
  /** The agent cannot carry on until you act. */
  blocking: z.boolean(),
  /** A web page about it, `https:` only. */
  link: z.object({ url: z.string(), label: z.string() }).optional(),
  /** An owed item's kind, such as `review` or `task`. */
  category: z.string().optional(),
  /** An owed item that changed since it was handed off. */
  stale: z.boolean().optional(),
  /** The permission request a `question` or `permission` row answers. */
  requestId: z.string().optional(),
  /** A `question` row's questions. */
  questions: z.array(workQuestionSchema).optional(),
  /** A `permission` row's buttons; empty means plain Allow and Deny. */
  actions: z.array(workActionSchema).optional(),
  capabilities: z.array(z.enum(WORK_CAPABILITIES)),
  deepLink: workDeepLinkSchema.optional(),
  /** A `pr` row's pull request. */
  pr: workPrSchema.optional(),
});
export type WorkRow = z.infer<typeof workRowSchema>;

/**
 * What answers a row:
 *
 * - `answers`: a `question` row's answers, keyed by each question's `header` (a multi-select
 *   answer is the chosen labels joined with `", "`, then any typed words), with optional
 *   `notes` per header and one `note` for the whole; Paseo passes them through untouched.
 * - `decision`: allow or deny a `permission` row, through one of its `actions` when it has them;
 *   deny also declines a `question` row.
 */
export const workResponseSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("answers"),
    answers: z.record(z.string(), z.string()),
    notes: z.record(z.string(), z.string()).optional(),
    note: z.string().optional(),
  }),
  z.object({
    type: z.literal("decision"),
    behavior: z.enum(["allow", "deny"]),
    actionId: z.string().optional(),
    message: z.string().optional(),
  }),
]);
export type WorkResponse = z.infer<typeof workResponseSchema>;

/** What `work.answer` and `work.run` answer. */
export const workOutcomeSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: z.unknown().optional() }),
  z.object({ ok: z.literal(false), code: z.string(), error: z.string() }),
]);
export type WorkOutcome = z.infer<typeof workOutcomeSchema>;

/**
 * `work.watch`'s events: first a `snapshot` of every row, then each change as the rows that
 * were added or changed (`upsert`) and the keys that went (`remove`).
 */
export const workEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), rows: z.array(workRowSchema) }),
  z.object({
    type: z.literal("changed"),
    upsert: z.array(workRowSchema),
    remove: z.array(z.string()),
  }),
]);
export type WorkEvent = z.infer<typeof workEventSchema>;

export const workWatch = defineSubscription({
  name: "work.watch",
  input: z.object({}),
  event: workEventSchema,
});

export const workAnswer = defineRpc({
  name: "work.answer",
  input: z.object({ key: z.string(), response: workResponseSchema }),
  output: workOutcomeSchema,
});

/** Run one of a row's source actions (`reply`, `dismiss`, `loadDetail`, …) for a source that declares it. */
export const workRun = defineRpc({
  name: "work.run",
  input: z.object({ key: z.string(), action: z.string(), args: z.unknown().optional() }),
  output: workOutcomeSchema,
});

/**
 * The rows in the order the screen lists them: blocking first, then by kind, oldest first; the
 * pull requests come last, by group.
 */
export function sortRows(rows: Iterable<WorkRow>): WorkRow[] {
  const order: Record<WorkKind, number> = { question: 0, permission: 1, error: 2, owed: 3, pr: 4 };
  const group = (row: WorkRow) => (row.pr ? PR_GROUPS.indexOf(row.pr.group) : 0);
  return [...rows].sort(
    (a, b) =>
      Number(b.blocking) - Number(a.blocking) ||
      order[a.kind] - order[b.kind] ||
      group(a) - group(b) ||
      Number(!!a.stale) - Number(!!b.stale) ||
      a.since - b.since ||
      a.key.localeCompare(b.key),
  );
}
