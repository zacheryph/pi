// Task links on a widget row: what pi-todo's `todo.widget` rows carry beside
// the text they draw (`agent` and `links`, see pi-todo's README). The terminal
// reads them in the row's text as one segment; bb draws them as a second line
// under the row's text: the agent and its state, each worktree with its state
// and each pull request as a link. Any widget row with these fields gets the
// line, so the renderer names no view.
import { Icon } from "@/components/ui/icon";
import type { Line, Span, WidgetRow } from "../contract.ts";

/** Links one row's line names; the rest are counted. */
export const MAX_ROW_LINKS = 5;

/** The newest agent holding the row's task. */
export interface RowAgent {
  /** As pi-todo labels it: `agent a3f2b1c4`. */
  label: string;
  /** `running` while it holds the task, else how its run ended. */
  state: string;
}

/** One link as a row carries it. */
export interface RowLink {
  kind: string;
  label: string;
  state?: string;
  /** Only an `https:` URL is kept. */
  url?: string;
}

/** What a row shows of its links, with the row's text minus the segment that names them. */
export interface RowLinks {
  agent?: RowAgent;
  links: RowLink[];
  /** Links left out: those the row counts in `moreLinks`, and any beyond {@link MAX_ROW_LINKS}. */
  more: number;
  /** The row's `left` without its link segment. */
  left: Line;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

/** `url` when it is an `https:` URL, else undefined. */
export function httpsUrl(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  try {
    return new URL(url).protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}

function readAgent(value: unknown): RowAgent | undefined {
  if (!isObject(value)) return undefined;
  const label = text(value.label);
  const state = text(value.state);
  return label && state ? { label, state } : undefined;
}

function readLink(value: unknown): RowLink | undefined {
  if (!isObject(value)) return undefined;
  const kind = text(value.kind);
  const label = text(value.label);
  if (!kind || !label) return undefined;
  const state = text(value.state);
  const url = httpsUrl(value.url);
  return { kind, label, ...(state ? { state } : {}), ...(url ? { url } : {}) };
}

const spans = (line: Line): readonly Span[] => (Array.isArray(line) ? line : [line as Span]);
const spanText = (span: Span | undefined) =>
  span === undefined ? "" : typeof span === "string" ? span : span.text;

/**
 * `left` without the segment pi-todo appends after the task's identity
 * (` · agent a3f2b1c4 (running) · feat/x (clean) · PR #42 +2`), found by its
 * agent. A row whose segment is not found keeps its text as it is.
 */
export function withoutLinkSegment(left: Line, agent: RowAgent | undefined): Line {
  if (!agent) return left;
  const list = spans(left);
  const start = list.findIndex(
    (span, index) =>
      spanText(span) === " · " && spanText(list[index + 1]).startsWith(`${agent.label} (`),
  );
  if (start < 0) return left;
  // The segment runs to the row's message (` — …`), which pi-todo puts after it, or to the end.
  const found = list.findIndex((span, index) => index > start && spanText(span).startsWith(" — "));
  return [...list.slice(0, start), ...(found < 0 ? [] : list.slice(found))];
}

/** A widget row's links, or undefined when it carries none. */
export function readRowLinks(row: WidgetRow): RowLinks | undefined {
  const fields = row as WidgetRow & { agent?: unknown; links?: unknown; moreLinks?: unknown };
  const agent = readAgent(fields.agent);
  const all = Array.isArray(fields.links) ? fields.links.flatMap((raw) => readLink(raw) ?? []) : [];
  if (!agent && !all.length) return undefined;
  const links = all.slice(0, MAX_ROW_LINKS);
  const counted = fields.moreLinks;
  const more =
    typeof counted === "number" && Number.isSafeInteger(counted) && counted > 0 ? counted : 0;
  return {
    ...(agent ? { agent } : {}),
    links,
    more: more + all.length - links.length,
    left: withoutLinkSegment(row.left, agent),
  };
}

/** bb's icon for each kind of link it knows; any other kind is a plain label. */
const KIND_ICONS: Readonly<Record<string, string>> = {
  worktree: "FolderGit",
  pr: "GitPullRequest",
};

/** An agent's state in colour: running is accent, a clean end success, a failure an error. */
export function agentStateClass(state: string): string {
  if (state === "running") return "text-primary";
  if (state === "completed") return "text-success";
  if (/fail|error/i.test(state)) return "text-destructive";
  return "text-muted-foreground";
}

/** A link's state: a failure in the error colour, anything else muted. */
const linkStateClass = (state: string) =>
  /fail|error/i.test(state) ? "text-destructive" : "text-muted-foreground";

/**
 * One item on the line: an icon, its label (a link when it has a URL and bb can
 * open one) and its state. The state truncates before the label does.
 */
function Item({
  icon,
  kind,
  label,
  state,
  stateClass,
  url,
  openUrl,
}: {
  icon?: string;
  kind: string;
  label: string;
  state?: string;
  stateClass: string;
  url?: string;
  openUrl?: (url: string) => void;
}) {
  return (
    <span
      className="flex min-w-0 max-w-full items-center gap-1"
      data-link-kind={kind}
      title={[label, state, url].filter(Boolean).join(" · ")}
    >
      {icon ? <Icon name={icon} className="size-3 shrink-0" aria-hidden /> : null}
      {url && openUrl ? (
        // Underlined, so it reads as a link beside plain labels in the same colour.
        <button
          type="button"
          className="min-w-0 truncate text-left text-foreground underline decoration-muted-foreground/60 underline-offset-2 hover:decoration-current"
          onClick={() => openUrl(url)}
        >
          {label}
        </button>
      ) : (
        <span className="min-w-0 truncate text-foreground">{label}</span>
      )}
      {state ? (
        <>
          <span className="shrink-0 text-muted-foreground/70" aria-hidden>
            ·
          </span>
          <span className={`min-w-0 shrink-[2] truncate ${stateClass}`}>{state}</span>
        </>
      ) : null}
    </span>
  );
}

/**
 * A row's links under its text, in the text's column: the agent,
 * then each link, then `+N` for those left out. Where the card is too narrow
 * for one line the items wrap, and one too wide alone truncates within itself,
 * so the links never widen the card.
 */
export function RowLinksLine({
  links,
  openUrl,
}: {
  links: RowLinks;
  openUrl?: (url: string) => void;
}) {
  return (
    <div
      className="flex min-w-0 basis-full flex-wrap items-center gap-x-3 gap-y-0.5 overflow-hidden pl-5 text-xs text-muted-foreground"
      style={{ whiteSpace: "pre" }}
      aria-label="Links"
      data-pi-surface="links"
    >
      {links.agent ? (
        <Item
          icon="Bot"
          kind="agent"
          label={links.agent.label}
          state={links.agent.state}
          stateClass={agentStateClass(links.agent.state)}
        />
      ) : null}
      {links.links.map((link, index) => (
        <Item
          key={`${link.kind}-${index}`}
          {...(KIND_ICONS[link.kind] ? { icon: KIND_ICONS[link.kind] } : {})}
          kind={link.kind}
          label={link.label}
          {...(link.state ? { state: link.state } : {})}
          stateClass={link.state ? linkStateClass(link.state) : ""}
          {...(link.url ? { url: link.url } : {})}
          {...(openUrl ? { openUrl } : {})}
        />
      ))}
      {links.more ? (
        <span className="shrink-0 text-muted-foreground/70">{`+${links.more}`}</span>
      ) : null}
    </div>
  );
}
