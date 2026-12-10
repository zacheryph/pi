/**
 * What the Git panel and the Git pill show, from pi-git's views: the panel's sections (its pull
 * requests, then its worktrees, as bb's Pi Git tab has them) and the pill's text, from the
 * `git.summary` counts of every agent, which one `views.watch` subscription (`{ ids }`) keeps in
 * a store for as long as the plugin runs in this client. Plain code with no React.
 */
import { keepWatching, type LiveStatus, type LiveTimers, type Subscribe } from "./live.js";
import { GIT_PANEL_VIEWS, type PanelView } from "./model.js";

/** pi-git's summary view: the session's worktree and pull request totals. */
export const GIT_SUMMARY = "git.summary";

/** One section of the Git panel: an explorer of pi-git's, or what stands in its place. */
export interface GitSection {
  id: string;
  label: string;
  view: PanelView | undefined;
  /** What the section says when the session has no such view. */
  missing: string;
}

const SECTIONS: Record<string, { label: string; missing: string }> = {
  "git.prs": { label: "Pull requests", missing: "No pull requests in this session." },
  "git.worktrees": { label: "Worktrees", missing: "No worktrees in this session." },
};

/** The Git panel's sections in order, each with the session's view of it, if it has one. */
export function gitSections(views: readonly PanelView[]): GitSection[] {
  return GIT_PANEL_VIEWS.map((id) => ({
    id,
    ...SECTIONS[id]!,
    view: views.find((view) => view.id === id),
  }));
}

/** Whether the session publishes any of the Git panel's views: none without pi-git. */
export const hasGitViews = (views: readonly PanelView[]) =>
  views.some((view) => GIT_PANEL_VIEWS.includes(view.id));

const count = (model: unknown, key: string): number => {
  if (typeof model !== "object" || model === null) return 0;
  const counts = (model as { counts?: unknown }).counts;
  if (!Array.isArray(counts)) return 0;
  const found = counts.find(
    (each): each is { key: string; value: number } =>
      typeof each === "object" &&
      each !== null &&
      each.key === key &&
      typeof each.value === "number" &&
      Number.isFinite(each.value),
  );
  return found ? Math.max(0, Math.trunc(found.value)) : 0;
};

/**
 * The Git pill's label from a session's `git.summary` view: its active pull requests (opened in
 * the session and neither merged nor closed, the first tab of the pull request explorer), and
 * how many fail their checks: "2 PRs", "1 PR · 1 failing". Null, so no pill, when it has none.
 */
export function gitPillText(view: PanelView | null | undefined): string | null {
  if (!view || view.kind !== "summary" || view.error !== undefined) return null;
  const open = count(view.model, "prs-open");
  if (!open) return null;
  const failing = Math.min(open, count(view.model, "prs-failing"));
  const prs = `${open} ${open === 1 ? "PR" : "PRs"}`;
  return failing ? `${prs} · ${failing} failing` : prs;
}

/** What a `views.watch` subscription for `git.summary` sends, with the session's agent. */
export type GitSummaryEvent =
  | { type: "views"; sessionId: string; agentId: string | null; views: readonly PanelView[] }
  | {
      type: "view";
      sessionId: string;
      agentId: string | null;
      id: string;
      view: PanelView | null;
    }
  | { type: "closed"; sessionId: string; agentId: string | null };

/** Each agent's pill text, from the newest session that sent its views. */
export type GitPills = ReadonlyMap<string, { sessionId: string; text: string | null }>;

export const NO_GIT_PILLS: GitPills = new Map();

/**
 * The pills after one event. As in the Pi panel, an agent's newest session is the one that sent
 * its views last; another session's events are ignored, and its close leaves the agent no pill.
 * A session Paseo gave no agent has no composer, so no pill.
 */
export function applyGitSummaryEvent(state: GitPills, event: GitSummaryEvent): GitPills {
  const { agentId } = event;
  if (agentId === null) return state;
  const held = state.get(agentId);
  if (event.type !== "views" && held?.sessionId !== event.sessionId) return state;
  const next = new Map(state);
  if (event.type === "closed") next.delete(agentId);
  else if (event.type === "views")
    next.set(agentId, {
      sessionId: event.sessionId,
      text: gitPillText(event.views.find((view) => view.id === GIT_SUMMARY)),
    });
  else if (event.id === GIT_SUMMARY)
    next.set(agentId, { sessionId: event.sessionId, text: gitPillText(event.view) });
  else return state;
  return next;
}

export interface GitPillSnapshot {
  pills: GitPills;
  status: LiveStatus;
}

export interface GitPillStore {
  /** The latest snapshot; the same object until something changes. */
  get(): GitPillSnapshot;
  /** The pill text of one agent: null while it has no active pull request. */
  text(agentId: string): string | null;
  /** Hear each change. Returns the unsubscribe. */
  listen(listener: () => void): () => void;
  /** Stop watching. */
  stop(): void;
}

/**
 * Every agent's Git pill, kept from one `views.watch` subscription for `git.summary` alone, as
 * the attention store does: started over by `keepWatching` after Paseo closes it.
 */
export function createGitPillStore(
  subscribe: Subscribe<GitSummaryEvent>,
  options: { timers?: LiveTimers } = {},
): GitPillStore {
  const listeners = new Set<() => void>();
  let snapshot: GitPillSnapshot = { pills: NO_GIT_PILLS, status: "connecting" };
  const set = (next: Partial<GitPillSnapshot>) => {
    if (next.pills === snapshot.pills && (next.status ?? snapshot.status) === snapshot.status)
      return;
    snapshot = { ...snapshot, ...next };
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // One reader's failure never stops the others.
      }
    }
  };
  const stop = keepWatching<GitSummaryEvent>(
    subscribe,
    {
      reset: () => set({ pills: NO_GIT_PILLS }),
      event: (event) => set({ pills: applyGitSummaryEvent(snapshot.pills, event) }),
      status: (status) => set({ status }),
    },
    options,
  );
  return {
    get: () => snapshot,
    text: (agentId) => snapshot.pills.get(agentId)?.text ?? null,
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stop() {
      stop();
      listeners.clear();
    },
  };
}
