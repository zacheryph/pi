/**
 * My Jira tickets, as Work serves them: one plain shape that names no tool (twg today, a
 * direct OAuth client later), the settings that shape how they are read, and the contracts
 * clients use: `work.tickets` (the cached tickets and the status, then each change) and
 * `work.jira.refresh` (read them now). Nothing here is secret: twg holds the login.
 */
import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const SPRINT_STATES = ["active", "future", "closed"] as const;
export const STATUS_CATEGORIES = ["new", "indeterminate", "done"] as const;

export const jiraSprintSchema = z.object({
  id: z.number(),
  name: z.string(),
  state: z.enum(SPRINT_STATES),
  boardId: z.number(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
});
export type JiraSprint = z.infer<typeof jiraSprintSchema>;

export const jiraTicketSchema = z.object({
  key: z.string(),
  summary: z.string(),
  url: z.string(),
  status: z.object({ name: z.string(), category: z.enum(STATUS_CATEGORIES) }),
  priority: z.string().optional(),
  issueType: z.string().optional(),
  /** When Jira last changed it, as Jira writes it. */
  updated: z.string().optional(),
  /** The sprint that matters for it: the active one, else the next future one, else the last closed. */
  sprint: jiraSprintSchema.optional(),
});
export type JiraTicket = z.infer<typeof jiraTicketSchema>;

export const jiraCommentSchema = z.object({
  author: z.string().optional(),
  created: z.string().optional(),
  /** Plain text. */
  body: z.string(),
});
export type JiraComment = z.infer<typeof jiraCommentSchema>;

/** One ticket in full: its description as plain text, and its comments, oldest first. */
export const jiraTicketDetailSchema = jiraTicketSchema.extend({
  description: z.string(),
  comments: z.array(jiraCommentSchema),
});
export type JiraTicketDetail = z.infer<typeof jiraTicketDetailSchema>;

/** Which of my tickets: the current sprint, the next one, or everything of mine that is not done. */
export const SPRINT_SCOPES = ["current", "next", "any"] as const;
export type SprintScope = (typeof SPRINT_SCOPES)[number];

/**
 * Whether the tickets can be trusted, and why not:
 *
 * - `loading`: nothing has been read yet;
 * - `ok`: the last read worked;
 * - `missing`: `twg` is not installed;
 * - `signed-out`: twg has no usable login (run `twg login`);
 * - `error`: a timeout, output twg should not have sent, or a failure it reported;
 * - `disabled`: switched off in the settings.
 *
 * Every state but `ok` leaves the last tickets in place (they may be stale).
 */
export const JIRA_STATES = ["loading", "ok", "missing", "signed-out", "error", "disabled"] as const;
/** How to sign in: a command for a terminal, and what to call the button. Set by the client in use. */
export const jiraSignInSchema = z.object({ command: z.array(z.string()), label: z.string() });
export type JiraSignIn = z.infer<typeof jiraSignInSchema>;

export const jiraStatusSchema = z.object({
  state: z.enum(JIRA_STATES),
  message: z.string(),
  /** With `signed-out`: how to sign in. */
  signIn: jiraSignInSchema.optional(),
  /** When this status was set, epoch milliseconds. */
  checkedAt: z.number(),
});
export type JiraStatus = z.infer<typeof jiraStatusSchema>;

/** A ticket and the lists it belongs to, so a client filters without asking again. */
export const jiraEntrySchema = z.object({
  ticket: jiraTicketSchema,
  scopes: z.array(z.enum(SPRINT_SCOPES)),
});
export type JiraEntry = z.infer<typeof jiraEntrySchema>;

/** `work.tickets` sends the whole state: first on subscribing, then after every change. */
export const jiraStateSchema = z.object({
  status: jiraStatusSchema,
  tickets: z.array(jiraEntrySchema),
  /** When the tickets were last read, epoch milliseconds; absent before the first read. */
  refreshedAt: z.number().optional(),
  /** A list reached the most one read brings, so some of your tickets may be missing. */
  truncated: z.boolean().optional(),
});
export type JiraState = z.infer<typeof jiraStateSchema>;

export const workTickets = defineSubscription({
  name: "work.tickets",
  input: z.object({}),
  event: jiraStateSchema,
});

/** Read the tickets now (the answer is the state after the read); a read already running is joined. */
export const workJiraRefresh = defineRpc({
  name: "work.jira.refresh",
  input: z.object({}),
  output: jiraStateSchema,
});

/** What `{{name}}` in the prompt template can stand for. Step 11 fills them. */
export const PROMPT_PLACEHOLDERS = ["key", "summary", "url", "description", "comments"] as const;

export const DEFAULT_PROMPT_TEMPLATE = `Work on Jira ticket {{key}}: {{summary}}
{{url}}

Description:
{{description}}

Recent comments:
{{comments}}

Instructions:
- Put {{key}} in the branch name and in the pull request title.
- Say so when you are blocked, and ask rather than guess.`;

const SITE = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;
const PROJECT_KEY = /^[A-Za-z][A-Za-z0-9_]*$/;
const SPRINT_FIELD = /^customfield_\d+$/;

/** The placeholders in a template that Work does not know. */
export function unknownPlaceholders(template: string): string[] {
  const names = [...template.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)].map((match) => match[1] ?? "");
  return [...new Set(names)].filter(
    (name) => !(PROMPT_PLACEHOLDERS as readonly string[]).includes(name),
  );
}

export const jiraSettings = defineSettings({
  id: "jira",
  scope: "host",
  version: 1,
  schema: z.object({
    enabled: z.boolean().default(true),
    /** The Atlassian site (`team` or `team.atlassian.net`); empty lets twg's profile decide. */
    site: z
      .string()
      .trim()
      .regex(SITE, "A site name such as team.atlassian.net")
      .or(z.literal(""))
      .default(""),
    /** Only tickets in these projects; empty means every project. */
    projectKeys: z
      .array(z.string().trim().regex(PROJECT_KEY, "A project key such as WRK"))
      .default([]),
    refreshMinutes: z.number().int().min(1).max(120).default(5),
    /** The sprint field's id (`customfield_10020`); empty finds it by its shape. */
    sprintField: z
      .string()
      .trim()
      .regex(SPRINT_FIELD, "A field id such as customfield_10020")
      .or(z.literal(""))
      .default(""),
    promptTemplate: z
      .string()
      .min(1, "The prompt cannot be empty")
      .max(20_000)
      .superRefine((template, context) => {
        const unknown = unknownPlaceholders(template);
        if (unknown.length)
          context.addIssue({
            code: "custom",
            message: `Unknown placeholders: ${unknown.map((name) => `{{${name}}}`).join(", ")}. Use ${PROMPT_PLACEHOLDERS.map((name) => `{{${name}}}`).join(", ")}.`,
          });
      })
      .default(DEFAULT_PROMPT_TEMPLATE),
  }),
});
export type JiraSettings = z.infer<typeof jiraSettings.schema>;

export const DEFAULT_JIRA_SETTINGS: JiraSettings = jiraSettings.schema.parse({});
