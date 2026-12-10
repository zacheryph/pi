/**
 * What the Pi panel shows, worked out from the views `views.watch` sends: which views it lists,
 * in what order, and how a pi-surface explorer or detail model reads as rows, tabs and blocks.
 * Plain functions with no React, so tests run them directly; `panel.tsx` draws the result.
 *
 * The model types below are the parts of pi-surface's `model.ts` this panel reads, repeated so
 * the client bundle needs nothing from that package; `model.test.ts` checks at compile time
 * that pi-surface's own types still fit them. Each producer's models come over the
 * channel as untrusted JSON, so every reader here checks shapes and skips what it does not know.
 */

/** A view as `views.watch` and `views.list` carry it (`shared/views-rpc.ts`). */
export interface PanelView {
  id: string;
  kind: string;
  title: string;
  model: unknown;
  error?: string;
}

/** What `views.watch` sends for the agent the panel shows. */
export type PanelViewsEvent =
  | { type: "views"; sessionId: string; views: readonly PanelView[] }
  | { type: "view"; sessionId: string; id: string; view: PanelView | null }
  | { type: "closed"; sessionId: string };

export type Tone = "default" | "accent" | "muted" | "dim" | "success" | "warning" | "error";
export type StateIcon =
  | "pending"
  | "active"
  | "done"
  | "blocked"
  | "queued"
  | "waiting"
  | "failed"
  | "stopped";
export type Span = string | { text: string; tone?: Tone; bold?: boolean; icon?: StateIcon };
export type Line = Span | readonly Span[];
/** `live`: the badge shows state that lasts only while Pi runs (a running subagent). */
export type Badge = { text: string; tone?: Tone; live?: true | { text: string; tone?: Tone } };
export type Title = string | { label: string; icon?: string; detail?: string };
export type Block =
  | { heading: string }
  | { fields: readonly (readonly [string, Line])[] }
  | { text: string; tone?: Tone }
  | { bullets: readonly string[] }
  | { lines: readonly string[]; numbered?: boolean | number };
export type DetailContent = string | readonly Block[];
export type ActionRef = { action: string; args?: unknown };
export type ExplorerItem = {
  id: string;
  label: Line;
  badge?: Badge;
  marked?: boolean;
  detail?: DetailContent;
};
export type ExplorerTab = { label: string; ids: readonly string[]; emptyText?: string };
export type ExplorerModel = {
  title: Title;
  items: readonly ExplorerItem[];
  noun?: readonly [string, string];
  notices?: readonly Line[];
  tabs?: readonly ExplorerTab[];
  initialTab?: number;
  marker?: { label: string };
  emptyText?: string;
  loadDetail?: ActionRef;
};
export type DetailModel = { title: Title; content: DetailContent };

/** The view kinds the panel browses. */
export const PANEL_KINDS = ["explorer", "detail"] as const;
export type PanelKind = (typeof PANEL_KINDS)[number];

/** Explorers the panel lists first, in this order; any other follows by title. */
export const PANEL_ORDER: readonly string[] = [
  "todo.explorer",
  "subagent.explorer",
  "stash.explorer",
];

/**
 * pi-git's explorers, in the order the Git panel (`git-panel.tsx`) shows them: pull requests
 * with their statuses, then worktrees. They have a panel of their own, so the Pi panel leaves
 * them out.
 */
export const GIT_PANEL_VIEWS: readonly string[] = ["git.prs", "git.worktrees"];

// ---------------------------------------------------------------------------------------------
// The agent's views, kept live from `views.watch`
// ---------------------------------------------------------------------------------------------

/** The views of the agent's current Pi session; `sessionId` is null while none is running. */
export interface AgentViews {
  sessionId: string | null;
  views: readonly PanelView[];
}

export const NO_VIEWS: AgentViews = { sessionId: null, views: [] };

/**
 * The agent's views after one `views.watch` event. The newest session that sent its views is
 * the current one; events of any other session are ignored, and its close leaves no views.
 */
export function applyViewsEvent(state: AgentViews, event: PanelViewsEvent): AgentViews {
  if (event.type === "views") return { sessionId: event.sessionId, views: [...event.views] };
  if (event.sessionId !== state.sessionId) return state;
  if (event.type === "closed") return NO_VIEWS;
  const views = state.views.filter((view) => view.id !== event.id);
  if (event.view) views.push(event.view);
  return { sessionId: state.sessionId, views };
}

// ---------------------------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isSpan = (value: unknown): value is Span =>
  typeof value === "string" || (isRecord(value) && typeof value.text === "string");

export const isLine = (value: unknown): value is Line =>
  isSpan(value) || (Array.isArray(value) && value.every(isSpan));

const isTitle = (value: unknown): value is Title =>
  typeof value === "string" || (isRecord(value) && typeof value.label === "string");

/** An explorer model the panel can draw: a title and a list of items with an id and a label. */
export function isExplorerModel(value: unknown): value is ExplorerModel {
  return (
    isRecord(value) &&
    isTitle(value.title) &&
    Array.isArray(value.items) &&
    value.items.every((item) => isRecord(item) && typeof item.id === "string" && isLine(item.label))
  );
}

/** A detail model the panel can draw: a title and text or a list of blocks. */
export function isDetailModel(value: unknown): value is DetailModel {
  return (
    isRecord(value) &&
    isTitle(value.title) &&
    (typeof value.content === "string" || Array.isArray(value.content))
  );
}

// ---------------------------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------------------------

/** A line's spans, each with its text; a span that is only a state glyph keeps its text too. */
export function spans(line: Line): readonly Exclude<Span, string>[] {
  const list: readonly Span[] = Array.isArray(line) ? line : [line as Span];
  return list.map((span) => (typeof span === "string" ? { text: span } : span));
}

export function lineText(line: Line): string {
  return spans(line)
    .map((span) => span.text)
    .join("");
}

/** A title as one line of text: `label / detail`. */
export function titleText(title: Title): string {
  if (typeof title === "string") return title;
  return title.detail ? `${title.label} / ${title.detail}` : title.label;
}

/** The colors a tone may take, from the plugin theme. */
export interface ToneColors {
  foreground: string;
  foregroundMuted: string;
  accent: string;
  statusSuccess: string;
  statusWarning: string;
  statusDanger: string;
}

/** A tone's color: Paseo's theme decides how a pi-surface tone looks. */
export function toneColor(tone: Tone | undefined, colors: ToneColors): string {
  switch (tone) {
    case "accent":
      return colors.accent;
    case "muted":
    case "dim":
      return colors.foregroundMuted;
    case "success":
      return colors.statusSuccess;
    case "warning":
      return colors.statusWarning;
    case "error":
      return colors.statusDanger;
    default:
      return colors.foreground;
  }
}

const plural = (count: number, noun: readonly [string, string]) =>
  `${count} ${count === 1 ? noun[0] : noun[1]}`;

// ---------------------------------------------------------------------------------------------
// The panel's views, in order
// ---------------------------------------------------------------------------------------------

/** One of the panel's views, as its header reads. */
export interface ViewRow {
  id: string;
  kind: PanelKind;
  title: string;
  /** "7 tasks", "No entries" or the reason the view cannot be shown. */
  meta: string;
  /** The view has no model the panel can draw. */
  failed: boolean;
}

const rank = (id: string) => {
  const index = PANEL_ORDER.indexOf(id);
  return index < 0 ? PANEL_ORDER.length : index;
};

const isPanelKind = (kind: string): kind is PanelKind =>
  (PANEL_KINDS as readonly string[]).includes(kind);

/**
 * The views the panel shows, in order: every explorer, then every detail view, the known explorers first
 * and the rest by title. A view whose model is missing or malformed says why in its header. The Git
 * panel's explorers are not the Pi panel's.
 */
export function viewRows(views: readonly PanelView[]): ViewRow[] {
  return views
    .flatMap((view): ViewRow[] => {
      if (!isPanelKind(view.kind) || GIT_PANEL_VIEWS.includes(view.id)) return [];
      return [{ id: view.id, kind: view.kind, title: view.title, ...rowMeta(view) }];
    })
    .sort(
      (a, b) =>
        PANEL_KINDS.indexOf(a.kind) - PANEL_KINDS.indexOf(b.kind) ||
        rank(a.id) - rank(b.id) ||
        a.title.localeCompare(b.title) ||
        a.id.localeCompare(b.id),
    );
}

function rowMeta(view: PanelView): { meta: string; failed: boolean } {
  if (view.error !== undefined) return { meta: view.error, failed: true };
  if (view.model === null || view.model === undefined)
    return { meta: "Nothing to show", failed: false };
  if (view.kind === "detail")
    return isDetailModel(view.model)
      ? { meta: titleText(view.model.title), failed: false }
      : { meta: "Unreadable view", failed: true };
  if (!isExplorerModel(view.model)) return { meta: "Unreadable view", failed: true };
  const noun = view.model.noun ?? ["item", "items"];
  const count = view.model.items.length;
  return { meta: count ? plural(count, noun) : `No ${noun[1]}`, failed: false };
}

// ---------------------------------------------------------------------------------------------
// One explorer
// ---------------------------------------------------------------------------------------------

/** An explorer's tabs as the panel draws them; one implicit "All" tab when it has none. */
export function explorerTabs(model: ExplorerModel): readonly ExplorerTab[] {
  return model.tabs?.length ? model.tabs : [{ label: "All", ids: model.items.map((i) => i.id) }];
}

/** The tab the explorer opens on, clamped to its tabs. */
export function initialTab(model: ExplorerModel): number {
  const count = explorerTabs(model).length;
  return Math.min(Math.max(0, Math.trunc(model.initialTab ?? 0)), count - 1);
}

/** The items of one tab, in the tab's order; ids the explorer no longer has are skipped. */
export function tabItems(model: ExplorerModel, tab: number): readonly ExplorerItem[] {
  const tabs = explorerTabs(model);
  const chosen = tabs[Math.min(Math.max(0, tab), tabs.length - 1)];
  if (!model.tabs?.length || !chosen) return model.items;
  const byId = new Map(model.items.map((item) => [item.id, item]));
  return chosen.ids.flatMap((id) => byId.get(id) ?? []);
}

/** What a tab with no items says. */
export function emptyText(model: ExplorerModel, tab: number): string {
  const chosen = model.tabs?.[tab];
  return chosen?.emptyText ?? model.emptyText ?? `No ${(model.noun ?? ["item", "items"])[1]}`;
}

/** The status line under an explorer's tabs: "3 of 7 tasks · 1 flagged". */
export function explorerStatus(model: ExplorerModel, tab: number): string {
  const noun = model.noun ?? ["item", "items"];
  const shown = tabItems(model, tab).length;
  const total = model.items.length;
  const count = shown === total ? plural(total, noun) : `${shown} of ${plural(total, noun)}`;
  const marked = model.marker ? model.items.filter((item) => item.marked).length : 0;
  return marked && model.marker ? `${count} · ${marked} ${model.marker.label}` : count;
}

const HTTPS_ONLY = /^https:\/\/\S+$/;

/**
 * The link an item opens: the first field of its own detail whose value is a bare `https:` URL,
 * such as a pull request's. Only `https:`, as bb's renderer allows; none for anything else.
 */
export function itemLink(item: ExplorerItem): string | undefined {
  if (typeof item.detail !== "object") return undefined;
  for (const block of item.detail)
    if ("fields" in block)
      for (const [, value] of block.fields) {
        const text = lineText(value).trim();
        if (HTTPS_ONLY.test(text)) return text;
      }
  return undefined;
}

/**
 * How an item's detail is had: through the view's `loadDetail` action when the panel can run
 * one, else from the item's own blocks; `unavailable` when only the action has it.
 */
export type ItemDetail =
  | { kind: "blocks"; blocks: readonly Block[] }
  | { kind: "action"; action: ActionRef }
  | { kind: "unavailable" }
  | { kind: "none" };

export function itemDetail(model: ExplorerModel, item: ExplorerItem, canLoad: boolean): ItemDetail {
  if (model.loadDetail && canLoad) return { kind: "action", action: model.loadDetail };
  if (item.detail !== undefined) return { kind: "blocks", blocks: detailBlocks(item.detail) };
  return model.loadDetail ? { kind: "unavailable" } : { kind: "none" };
}

/** The arguments a `loadDetail` action runs with: its own, plus the item's id. */
export function detailArgs(action: ActionRef, id: string): Record<string, unknown> {
  return { ...(isRecord(action.args) ? action.args : {}), id };
}

/** What `actions.run` answers (`shared/actions-rpc.ts`), as far as the panel reads it. */
export type DetailOutcome =
  | { ok: true; result?: unknown }
  | { ok: false; code: string; error: string };

/** A loaded detail as the panel shows it: its blocks, or what went wrong and whether to retry. */
export type LoadedDetail =
  | { kind: "blocks"; blocks: readonly Block[] }
  | { kind: "error"; text: string; retry: boolean };

/**
 * An `actions.run` answer for a `loadDetail` action as the panel shows it. The action resolves
 * to the item's detail content; a failure reads as what the user can do about it.
 */
export function loadedDetail(outcome: DetailOutcome): LoadedDetail {
  if (outcome.ok) return { kind: "blocks", blocks: detailBlocks(outcome.result) };
  return { kind: "error", ...actionError(outcome, "load details", "load the details") };
}

/**
 * A failed `actions.run` as what the user can do about it, and whether trying again may help.
 * `toDo` finishes "open it again to …"; `failed` finishes "Pi couldn't …".
 */
function actionError(
  outcome: Extract<DetailOutcome, { ok: false }>,
  toDo: string,
  failed: string,
): { text: string; retry: boolean } {
  switch (outcome.code) {
    case "not-running":
      return {
        text: `Pi isn't running for this agent. Send it a message or open it again to ${toDo}.`,
        retry: false,
      };
    case "unavailable":
      return { text: "Pi isn't connected yet. Try again in a moment.", retry: true };
    case "timeout":
      return { text: "Pi didn't answer in time.", retry: true };
    case "lost":
      return { text: "Pi stopped before it answered.", retry: true };
    default:
      return { text: `Pi couldn't ${failed}: ${outcome.error}`, retry: true };
  }
}

// ---------------------------------------------------------------------------------------------
// Stopping a subagent
// ---------------------------------------------------------------------------------------------

/** pi-subagent's explorer, whose items are the session's subagents by id. */
export const SUBAGENT_EXPLORER = "subagent.explorer";
/** pi-subagent's action that stops one: `{ id }`, answering `{ id, stopped }`. */
export const STOP_SUBAGENT = "subagent.stop";

/**
 * Whether an item of a view is a subagent the panel offers to stop: one of pi-subagent's
 * explorer whose badge is live, that is running, queued or waiting on work in this Pi.
 */
export function stoppable(viewId: string, item: ExplorerItem): boolean {
  return viewId === SUBAGENT_EXPLORER && item.badge?.live !== undefined;
}

/** How a Stop ended, as the panel shows it until the explorer catches up. */
export type StopResult =
  | { kind: "stopped" }
  | { kind: "done"; text: string }
  | { kind: "error"; text: string };

export function stopResult(outcome: DetailOutcome): StopResult {
  if (!outcome.ok)
    return { kind: "error", text: actionError(outcome, "stop it", "stop the subagent").text };
  const stopped = isRecord(outcome.result) && outcome.result.stopped === true;
  return stopped ? { kind: "stopped" } : { kind: "done", text: "It had already finished." };
}

// ---------------------------------------------------------------------------------------------
// Detail content
// ---------------------------------------------------------------------------------------------

/** Detail content as blocks: a string is one text block, and blocks of no known shape go. */
export function detailBlocks(content: unknown): readonly Block[] {
  if (typeof content === "string") return [{ text: content }];
  if (!Array.isArray(content)) return [];
  return content.filter((block): block is Block => {
    if (!isRecord(block)) return false;
    if (typeof block.heading === "string") return true;
    if (typeof block.text === "string") return true;
    if (Array.isArray(block.bullets)) return block.bullets.every((b) => typeof b === "string");
    if (Array.isArray(block.lines)) return block.lines.every((l) => typeof l === "string");
    if (Array.isArray(block.fields))
      return block.fields.every(
        (field) =>
          Array.isArray(field) &&
          field.length === 2 &&
          typeof field[0] === "string" &&
          isLine(field[1]),
      );
    return false;
  });
}

/** The first line number of a `lines` block, or null when it is not numbered. */
export function firstLineNumber(block: { numbered?: boolean | number }): number | null {
  if (block.numbered === true) return 1;
  if (typeof block.numbered === "number" && Number.isFinite(block.numbered))
    return Math.trunc(block.numbered);
  return null;
}
