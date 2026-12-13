/**
 * The Jira settings form as text boxes: a draft of strings the screen edits, and the one place
 * that turns it into settings (or says what is wrong), with the same schema the server saves by.
 * Plain code with no React.
 */
import { jiraSettings, type JiraSettings } from "../shared/jira.ts";

export interface JiraDraft {
  site: string;
  /** Keys separated by commas or spaces. */
  projectKeys: string;
  refreshMinutes: string;
  sprintField: string;
  promptTemplate: string;
}

/**
 * The settings screen's text box is one line, so a template's line breaks are shown as `\n` (and
 * a backslash as `\\`) while it is edited, and turned back when saved.
 */
export const escapeBreaks = (text: string): string =>
  text.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n");
export const unescapeBreaks = (text: string): string =>
  text.replace(/\\(\\|n)/g, (_all, kind: string) => (kind === "n" ? "\n" : "\\"));

/** Another client saved while edits here were waiting: the draft was started on an older revision. */
export const changedElsewhere = (draftRevision: string | null, revision: string, edited: boolean) =>
  edited && draftRevision !== null && draftRevision !== revision;

export const draftOf = (values: JiraSettings): JiraDraft => ({
  site: values.site,
  projectKeys: values.projectKeys.join(", "),
  refreshMinutes: String(values.refreshMinutes),
  sprintField: values.sprintField,
  promptTemplate: escapeBreaks(values.promptTemplate),
});

export type DraftResult = { ok: true; values: JiraSettings } | { ok: false; error: string };

/** The settings a draft stands for, with `enabled` as it is saved, or the first thing wrong. */
export function settingsOf(draft: JiraDraft, enabled: boolean): DraftResult {
  const minutes = draft.refreshMinutes.trim();
  const parsed = jiraSettings.schema.safeParse({
    enabled,
    site: draft.site,
    projectKeys: draft.projectKeys.split(/[\s,]+/).filter(Boolean),
    refreshMinutes: /^\d+$/.test(minutes) ? Number(minutes) : Number.NaN,
    sprintField: draft.sprintField,
    promptTemplate: unescapeBreaks(draft.promptTemplate),
  });
  if (parsed.success) return { ok: true, values: parsed.data };
  const issue = parsed.error.issues[0];
  const field = issue?.path[0];
  const message = issue?.message ?? "Invalid";
  return {
    ok: false,
    error:
      field === "refreshMinutes"
        ? "Refresh minutes is a whole number from 1 to 120."
        : `${typeof field === "string" ? `${field}: ` : ""}${message}`,
  };
}
