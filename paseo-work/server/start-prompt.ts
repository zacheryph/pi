/**
 * The prompt an agent starts from: the settings template with the ticket filled in, then your own
 * text after a separator. Pure: the server reads the ticket fresh and hands it here.
 *
 * What the ticket says is bounded again here (the Jira client bounds what it reads, but the
 * prompt has its own budget), and filled in one pass, so a description that contains `{{key}}`
 * is never expanded.
 */
import type { JiraComment, JiraTicketDetail } from "../shared/jira.ts";

/** The longest description the prompt carries. */
export const PROMPT_DESCRIPTION_CHARS = 6_000;
/** How many of the latest comments the prompt carries. */
export const PROMPT_COMMENTS = 5;
/** The longest one comment may be. */
export const PROMPT_COMMENT_CHARS = 1_000;

/** What stands in for an empty description. */
export const NO_DESCRIPTION = "(The ticket has no description.)";
/** What stands in for no comments. */
export const NO_COMMENTS = "(No comments.)";
/** Between the template and your text. */
export const EXTRA_HEADER = "Additional instructions from me:";
export const EXTRA_SEPARATOR = "\n\n---\n\n";

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max).trimEnd()}\n[cut: too long]` : text;
}

/** One comment: `- Author (date): body`, with its lines indented under the bullet. */
function commentText(comment: JiraComment): string {
  const body = cut(comment.body.trim(), PROMPT_COMMENT_CHARS).replace(/\n/g, "\n  ");
  const date = comment.created?.slice(0, 10);
  const who = [comment.author, date ? `(${date})` : ""].filter(Boolean).join(" ");
  return who ? `- ${who}: ${body}` : `- ${body}`;
}

export function descriptionText(ticket: JiraTicketDetail): string {
  const text = ticket.description.trim();
  return text ? cut(text, PROMPT_DESCRIPTION_CHARS) : NO_DESCRIPTION;
}

export function commentsText(ticket: JiraTicketDetail): string {
  const comments = ticket.comments.filter((comment) => comment.body.trim());
  if (comments.length === 0) return NO_COMMENTS;
  return comments.slice(-PROMPT_COMMENTS).map(commentText).join("\n");
}

/** The template with its placeholders filled in; one it does not know stays as written. */
export function fillTemplate(template: string, ticket: JiraTicketDetail): string {
  const values: Record<string, string> = {
    key: ticket.key,
    summary: ticket.summary,
    url: ticket.url,
    description: descriptionText(ticket),
    comments: commentsText(ticket),
  };
  return template.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (whole, name: string) =>
    Object.hasOwn(values, name) ? (values[name] as string) : whole,
  );
}

/** The whole prompt: the filled template, and your text after a separator when you wrote any. */
export function buildPrompt(template: string, ticket: JiraTicketDetail, extra: string): string {
  const base = fillTemplate(template, ticket).trim();
  const own = extra.trim();
  return own ? `${base}${EXTRA_SEPARATOR}${EXTRA_HEADER}\n${own}` : base;
}
