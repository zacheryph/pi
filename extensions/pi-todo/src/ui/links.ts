import type { TaskLink } from "#foundations/task-links";
import { visibleWidth } from "@earendil-works/pi-tui";
import { sanitizeLine, type Block, type Line, type Span, type Tone } from "#ui";
import { agentLabel } from "#src/claims";
import type { TodoLinkAgent, TodoTaskLinks } from "#src/links";

/**
 * How a task's links read: one bounded segment on its row, full rows in its
 * detail, plain fields in the surface views and short lines in the model's note.
 * Link text comes from other extensions: every string is sanitized here.
 */

/** Links a row's segment names; the rest are counted. */
export const MAX_ROW_LINKS = 3;
/** Widest label in a row's segment, in terminal cells. */
export const MAX_ROW_LABEL = 32;
/** Widest state in a row's segment, in terminal cells. */
export const MAX_ROW_STATE = 24;
/**
 * Longest URL a view or the model's note carries, so a list of linked tasks stays
 * well within a view's size limit; a longer one is left to the task's detail.
 */
export const MAX_VIEW_URL = 200;

/**
 * The claim badge a row shows beside its links: none when the links already name
 * that agent as the task's newest holder, with its state.
 */
export function rowAssignee(
  assignee: string | undefined,
  links: TodoTaskLinks | undefined,
): string | undefined {
  return links && agentLabel(links.agent.id) === assignee ? undefined : assignee;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Untrusted text on one line, whitespace collapsed, at most `max` cells wide with the ellipsis. */
export function fitCells(text: string, max: number): string {
  const line = sanitizeLine(text).replace(/\s+/g, " ").trim();
  if (visibleWidth(line) <= max) return line;
  let kept = "";
  let used = 0;
  for (const { segment } of graphemes.segment(line)) {
    const width = visibleWidth(segment);
    if (used + width > max - 1) break;
    kept += segment;
    used += width;
  }
  return `${kept}…`;
}

const clean = (text: string) => sanitizeLine(text).replace(/\s+/g, " ").trim();

/** Tone for an agent's state: running is accent, a clean end success, a failure an error. */
function agentTone(state: string): Tone {
  if (state === "running") return "accent";
  if (state === "completed") return "success";
  if (/fail|error/i.test(state)) return "error";
  return "muted";
}

const agentText = (agent: TodoLinkAgent, max = Infinity) =>
  `${agentLabel(agent.id)} (${fitCells(agent.state, max)})`;

const linkText = (link: TaskLink) =>
  fitCells(link.label, MAX_ROW_LABEL) +
  (link.state ? ` (${fitCells(link.state, MAX_ROW_STATE)})` : "");

/**
 * A row's link segment, after the task's identity: ` · agent ab12cd34 (running) ·
 * feat/x (clean) · PR #42 (checks failing)`, then `+N` for links left out.
 */
export function linkSegmentSpans(links: TodoTaskLinks): Span[] {
  const spans: Span[] = [
    { text: " · ", tone: "dim" },
    { text: agentText(links.agent, MAX_ROW_STATE), tone: agentTone(links.agent.state) },
  ];
  for (const link of links.links.slice(0, MAX_ROW_LINKS))
    spans.push({ text: " · ", tone: "dim" }, { text: linkText(link), tone: "muted" });
  const more = links.links.length - Math.min(links.links.length, MAX_ROW_LINKS) + links.more;
  if (more) spans.push({ text: ` +${more}`, tone: "dim" });
  return spans;
}

/** The segment as plain text, for the RPC widget, the `/todo` listing and explorer labels. */
export function linkSegmentText(links: TodoTaskLinks): string {
  return linkSegmentSpans(links)
    .map((span) => (typeof span === "string" ? span : span.text))
    .join("");
}

/** One link as a view carries it. */
export type TodoLinkField = { kind: string; label: string; state?: string; url?: string };
/** What a task row in a view carries about its links. */
export type TodoLinkFields = {
  /** The newest holder: its id, display label and state. */
  agent: { id: string; label: string; state: string };
  links: TodoLinkField[];
  /** Links left out beyond those in `links`; absent when none are. */
  moreLinks?: number;
};

/** Plain JSON fields for a row in pi-todo's surface views, so other renderers can draw the links. */
export function linkFields(links: TodoTaskLinks): TodoLinkFields {
  return {
    agent: {
      id: clean(links.agent.id),
      label: agentLabel(links.agent.id),
      state: clean(links.agent.state),
    },
    links: links.links.map((link) => ({
      kind: link.kind,
      label: clean(link.label),
      ...(link.state ? { state: clean(link.state) } : {}),
      ...(link.url && link.url.length <= MAX_VIEW_URL ? { url: link.url } : {}),
    })),
    ...(links.more ? { moreLinks: links.more } : {}),
  };
}

/** Searchable text for the `/todo` browser. */
export function linkSearchText(links: TodoTaskLinks): string {
  return [
    agentLabel(links.agent.id),
    ...links.links.flatMap((link) => [link.kind, clean(link.label), clean(link.state ?? "")]),
  ]
    .filter(Boolean)
    .join(" ");
}

/** Holders the model's note names, the newest; the detail lists every one. */
export const MAX_NOTE_AGENTS = 3;

/**
 * The links as the model reads them in its note and `todo_list`: the newest
 * agents with their full ids, then each link with its kind, label, state and URL
 * (`worktree feat/x (clean)`, `pr PR #42 (merged) https://…`).
 */
export function linkNoteLines(links: TodoTaskLinks): string[] {
  const earlier = links.agents.length - Math.min(links.agents.length, MAX_NOTE_AGENTS);
  return [
    ...links.agents
      .slice(-MAX_NOTE_AGENTS)
      .map((agent) => `agent ${clean(agent.id)} (${clean(agent.state)})`),
    ...(earlier ? [`+${earlier} earlier agent${earlier === 1 ? "" : "s"}`] : []),
    ...links.links.map(
      (link) =>
        `${link.kind} ${clean(link.label)}` +
        (link.state ? ` (${clean(link.state)})` : "") +
        (link.url && link.url.length <= MAX_VIEW_URL ? ` ${link.url}` : ""),
    ),
    ...(links.more ? [`+${links.more} older link${links.more === 1 ? "" : "s"}`] : []),
  ];
}

/** {@link linkNoteLines} for every linked task, by key. */
export function linkNotes(
  links: ReadonlyMap<string, TodoTaskLinks>,
): Map<string, readonly string[]> {
  return new Map([...links].map(([key, joined]) => [key, linkNoteLines(joined)]));
}

/** The detail's Links section: each holder with its state, then each link's kind, label, state and URL. */
export function linkDetailBlocks(links: TodoTaskLinks): Block[] {
  const fields: [string, Line][] = links.agents.map((agent) => [
    "agent",
    [
      agentLabel(agent.id),
      { text: ` · ${clean(agent.state)}`, tone: agentTone(agent.state) },
    ] as Span[],
  ]);
  for (const link of links.links)
    fields.push([
      link.kind,
      [
        clean(link.label),
        ...(link.state ? [{ text: ` · ${clean(link.state)}`, tone: "muted" as const }] : []),
        ...(link.url ? [{ text: ` · ${link.url}`, tone: "dim" as const }] : []),
      ],
    ]);
  return [
    { heading: "Links" },
    { fields },
    ...(links.more
      ? [{ text: `+${links.more} older link${links.more === 1 ? "" : "s"}`, tone: "dim" as const }]
      : []),
  ];
}
