import { describe, expect, it } from "vitest";
import type { SummaryModel } from "pi-surface/summary";

import {
  applyGitSummaryEvent,
  commonRoot,
  createGitPillStore,
  gitPillText,
  gitSections,
  hasGitViews,
  NO_GIT_PILLS,
  shortPath,
  shortWorktrees,
  type GitSummaryEvent,
} from "./git.js";
import type { LiveSubscription } from "./live.js";
import type { ExplorerItem, PanelView } from "./model.js";

const summary = (counts: Record<string, number>, error?: string): PanelView => {
  const model: SummaryModel = {
    counts: Object.entries(counts).map(([key, value]) => ({ key, label: key, value })),
  };
  return {
    id: "git.summary",
    kind: "summary",
    title: "Git",
    model: error ? null : model,
    ...(error ? { error } : {}),
  };
};

const explorer = (id: string): PanelView => ({
  id,
  kind: "explorer",
  title: id,
  model: { title: id, items: [] },
});

describe("the Git pill's text", () => {
  it("counts active pull requests, and the failing ones among them", () => {
    expect(gitPillText(summary({ "prs-open": 1 }))).toBe("1 PR");
    expect(gitPillText(summary({ "prs-open": 2, "prs-failing": 0, prs: 5 }))).toBe("2 PRs");
    expect(gitPillText(summary({ "prs-open": 3, "prs-failing": 1 }))).toBe("3 PRs · 1 failing");
    expect(gitPillText(summary({ "prs-open": 1, "prs-failing": 4 }))).toBe("1 PR · 1 failing");
  });

  it("shows no pill without an active pull request or a readable summary", () => {
    expect(gitPillText(summary({ "prs-open": 0, prs: 4, worktrees: 2 }))).toBeNull();
    expect(gitPillText(summary({}, "Too large"))).toBeNull();
    expect(gitPillText({ ...summary({ "prs-open": 2 }), kind: "widget" })).toBeNull();
    expect(gitPillText({ ...summary({}), model: { counts: [{ key: "prs-open" }] } })).toBeNull();
    expect(gitPillText({ ...summary({}), model: { counts: "x" } })).toBeNull();
    expect(gitPillText(null)).toBeNull();
    expect(gitPillText(undefined)).toBeNull();
  });
});

describe("the Git panel's sections", () => {
  it("are pull requests, then worktrees, each with the session's view or what stands in for it", () => {
    const prs = explorer("git.prs");
    const sections = gitSections([explorer("todo.explorer"), prs]);
    expect(sections.map(({ id, label, view }) => [id, label, view])).toEqual([
      ["git.prs", "Pull requests", prs],
      ["git.worktrees", "Worktrees", undefined],
    ]);
    expect(sections[1]!.missing).toBe("No worktrees in this session.");
    expect(hasGitViews([prs])).toBe(true);
    expect(hasGitViews([explorer("todo.explorer"), summary({ "prs-open": 1 })])).toBe(false);
  });
});

describe("each agent's Git pill", () => {
  const views = (sessionId: string, agentId: string | null, open: number): GitSummaryEvent => ({
    type: "views",
    sessionId,
    agentId,
    views: [summary({ "prs-open": open })],
  });

  it("follows each agent's newest session, its summary's changes and its close", () => {
    let state = applyGitSummaryEvent(NO_GIT_PILLS, views("s1", "a1", 1));
    state = applyGitSummaryEvent(state, views("s2", "a2", 0));
    state = applyGitSummaryEvent(state, views("s3", null, 4));
    expect([...state]).toEqual([
      ["a1", { sessionId: "s1", text: "1 PR" }],
      ["a2", { sessionId: "s2", text: null }],
    ]);
    state = applyGitSummaryEvent(state, {
      type: "view",
      sessionId: "s1",
      agentId: "a1",
      id: "git.summary",
      view: summary({ "prs-open": 2, "prs-failing": 1 }),
    });
    expect(state.get("a1")?.text).toBe("2 PRs · 1 failing");
    // Another view's change, or an older session's, changes nothing.
    const before = state;
    state = applyGitSummaryEvent(state, {
      type: "view",
      sessionId: "s1",
      agentId: "a1",
      id: "todo.summary",
      view: null,
    });
    state = applyGitSummaryEvent(state, views("s4", "a1", 3));
    expect(state.get("a1")).toEqual({ sessionId: "s4", text: "3 PRs" });
    expect(applyGitSummaryEvent(before, { type: "closed", sessionId: "s9", agentId: "a1" })).toBe(
      before,
    );
    state = applyGitSummaryEvent(state, { type: "closed", sessionId: "s1", agentId: "a1" });
    expect(state.get("a1")?.text).toBe("3 PRs");
    state = applyGitSummaryEvent(state, {
      type: "view",
      sessionId: "s4",
      agentId: "a1",
      id: "git.summary",
      view: null,
    });
    expect(state.get("a1")?.text).toBeNull();
    state = applyGitSummaryEvent(state, { type: "closed", sessionId: "s4", agentId: "a1" });
    expect(state.has("a1")).toBe(false);
  });

  it("are kept from one subscription, and start over after Paseo closes it", async () => {
    const subscriptions: Array<{ emit(event: GitSummaryEvent): void; close(): void }> = [];
    const retries: Array<() => void> = [];
    const store = createGitPillStore(
      (onEvent, onClosed) => {
        subscriptions.push({ emit: onEvent, close: () => onClosed() });
        return Object.assign(() => undefined, { ready: Promise.resolve() }) as LiveSubscription;
      },
      {
        timers: {
          setTimeout: (callback) => retries.push(callback),
          clearTimeout: () => undefined,
        },
      },
    );
    let heard = 0;
    store.listen(() => (heard += 1));
    subscriptions[0]!.emit(views("s1", "a1", 2));
    await Promise.resolve();
    expect(store.get().status).toBe("live");
    expect(store.text("a1")).toBe("2 PRs");
    expect(store.text("a2")).toBeNull();
    // Nothing changed: no news.
    const count = heard;
    subscriptions[0]!.emit({
      type: "view",
      sessionId: "s1",
      agentId: "a1",
      id: "todo.summary",
      view: null,
    });
    expect(heard).toBe(count);
    subscriptions[0]!.close();
    expect(store.get().status).toBe("stale");
    retries.shift()!();
    expect(store.text("a1")).toBeNull();
    subscriptions[1]!.emit(views("s2", "a1", 1));
    expect(store.text("a1")).toBe("1 PR");
    store.stop();
  });
});

const ROOT = "/home/me/.pi/agent/worktrees";
const worktree = (session: string, branch: string, repo: string): ExplorerItem => {
  const path = `${ROOT}/${session}/${branch}/${repo}`;
  return {
    id: path,
    label: [
      { text: `${repo} @ ${branch}`, tone: "accent" },
      { text: ` — ${path}`, tone: "muted" },
    ],
    badge: { text: "uncommitted changes", tone: "warning" },
    detail: [
      {
        fields: [
          ["Path", path],
          ["Branch", branch],
        ],
      },
    ],
  };
};

describe("worktree paths", () => {
  it("are cut to the branch's directory and the repository", () => {
    expect(shortPath(`${ROOT}/s1/feat-backoff/api`)).toBe("…/feat-backoff/api");
    expect(shortPath("C:\\wt\\s1\\feat-x\\api")).toBe("…\\feat-x\\api");
    expect(shortPath("/api")).toBe("/api");
    expect(shortPath("feat/api")).toBe("feat/api");
  });

  it("share the session's directory, or the root when they span sessions", () => {
    expect(commonRoot([`${ROOT}/s1/a/api`, `${ROOT}/s1/b/api`])).toBe(`${ROOT}/s1`);
    expect(commonRoot([`${ROOT}/s1/a/api`, `${ROOT}/s2/b/web`])).toBe(ROOT);
    expect(commonRoot([`${ROOT}/s1/a/api`])).toBe(`${ROOT}/s1`);
    expect(commonRoot(["C:\\wt\\s1\\a\\api", "C:\\wt\\s1\\b\\web"])).toBe("C:\\wt\\s1");
    expect(commonRoot(["/a/b/r", "/c/d/r"])).toBeUndefined();
    expect(commonRoot([])).toBeUndefined();
  });

  it("read short in the Git panel's worktrees, with the shared root under the heading", () => {
    const model = {
      title: "Git worktrees",
      items: [
        worktree("s1", "feat-backoff", "api"),
        worktree("s1", "feat-dlq", "api"),
        { id: "odd", label: "no details" },
      ],
    };
    const short = shortWorktrees(model);
    expect(short.root).toBe(`${ROOT}/s1`);
    expect(short.model.items.map((item) => item.label)).toEqual([
      [
        { text: "api @ feat-backoff", tone: "accent" },
        { text: " — …/feat-backoff/api", tone: "muted" },
      ],
      [
        { text: "api @ feat-dlq", tone: "accent" },
        { text: " — …/feat-dlq/api", tone: "muted" },
      ],
      "no details",
    ]);
    // The details keep the whole path; the badge is untouched.
    expect(short.model.items[0]!.detail).toEqual(model.items[0]!.detail);
    expect(short.model.items[0]!.badge).toEqual(model.items[0]!.badge);

    const [prs, worktrees] = gitSections([
      { id: "git.worktrees", kind: "explorer", title: "Worktrees", model },
      explorer("git.prs"),
    ]);
    expect(prs!.note).toBeUndefined();
    expect(worktrees!.note).toBe(`Under ${ROOT}/s1`);
    expect(worktrees!.view?.model).toEqual(short.model);
  });
});
