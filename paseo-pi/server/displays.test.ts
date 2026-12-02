import { describe, expect, test } from "vitest";

import type { ChannelView } from "../shared/channel-protocol.js";
import { PI_HANDLED_BUILTIN_SLASH_COMMANDS } from "./agent.js";
import {
  countMetrics,
  lineText,
  providerCommands,
  todosFromView,
  watchSessionDisplays,
  type ProviderTodo,
} from "./displays.js";
import { SessionEventMapper } from "./events.js";
import { createViewStore } from "./views.js";

/** pi-todo's `todo.explorer` view, as `todoExplorerModel` builds it. */
function todoExplorer(tasks: Array<[key: string, subject: string, status: string]>): ChannelView {
  const glyphs: Record<string, string> = {
    completed: "✓",
    in_progress: "▸",
    waiting: "‖",
    blocked: "○",
    pending: "○",
  };
  return {
    id: "todo.explorer",
    kind: "explorer",
    title: "Todos",
    model: {
      title: "Todos",
      noun: ["task", "tasks"],
      items: tasks.map(([key, subject, status]) => ({
        id: key,
        label: `${key}: ${subject}`,
        badge: { text: `${glyphs[status]} ${status}`, tone: "dim" },
        search: "",
      })),
      loadDetail: { action: "todo.inspect" },
    },
  };
}

function summary(
  id: string,
  title: string,
  counts: Array<{ key: string; label: string; value: number; unit?: string; tone?: string }>,
): ChannelView {
  return { id, kind: "summary", title, model: { counts } };
}

const todoSummary = (total: number, completed: number, inProgress: number) =>
  summary("todo.summary", "Tasks", [
    { key: "total", label: total === 1 ? "task" : "tasks", value: total },
    { key: "completed", label: "completed", value: completed, tone: "success" },
    { key: "in-progress", label: "in progress", value: inProgress, tone: "accent" },
    { key: "waiting", label: "waiting on you", value: 0, tone: "warning" },
    { key: "pending", label: "pending", value: total - completed - inProgress },
  ]);

describe("todos", () => {
  test("map each explorer item to a Paseo task by its key, subject and status", () => {
    const todos = todosFromView(
      todoExplorer([
        ["limit", "Ask for the retry limit", "waiting"],
        ["worker", "Move retries into the worker", "in_progress"],
        ["tests", "Write the tests", "pending"],
        ["docs", "Document it", "blocked"],
        ["plan", "Plan the queue", "completed"],
      ]),
    );
    expect(todos).toEqual<ProviderTodo[]>([
      {
        id: "limit",
        text: "Ask for the retry limit (waiting on you)",
        status: "pending",
        completed: false,
      },
      {
        id: "worker",
        text: "Move retries into the worker",
        status: "in_progress",
        completed: false,
      },
      { id: "tests", text: "Write the tests", status: "pending", completed: false },
      { id: "docs", text: "Document it (blocked)", status: "pending", completed: false },
      { id: "plan", text: "Plan the queue", status: "completed", completed: true },
    ]);
  });

  test("keep what follows the subject and read labels made of spans", () => {
    const view = todoExplorer([]);
    (view.model as { items: unknown[] }).items = [
      {
        id: "t1",
        label: [{ text: "t1: Ship it", tone: "default" }, " ← t0", { text: " → worker" }],
        badge: { text: "▸ in_progress" },
      },
      { id: "t2", label: "Untitled", badge: { text: "odd" } },
      { label: "no id" },
      "not an item",
    ];
    expect(todosFromView(view)).toEqual([
      { id: "t1", text: "Ship it ← t0 → worker", status: "in_progress", completed: false },
      { id: "t2", text: "Untitled", status: "pending", completed: false },
    ]);
    expect(lineText(["a", { text: "b" }, { nope: 1 }, 7])).toBe("ab");
  });

  test("read nothing from a missing, failed or unknown view, but an empty list from an empty one", () => {
    expect(todosFromView(undefined)).toBeNull();
    expect(
      todosFromView({
        id: "todo.explorer",
        kind: "explorer",
        title: "Todos",
        model: null,
        error: "x",
      }),
    ).toBeNull();
    expect(
      todosFromView({ id: "todo.explorer", kind: "widget", title: "Todos", model: { rows: [] } }),
    ).toBeNull();
    expect(todosFromView(todoExplorer([]))).toEqual([]);
  });
});

describe("counts", () => {
  test("one row per summary that counts anything, in a fixed order, with zeros left out", () => {
    const metrics = countMetrics([
      summary("git.summary", "Git", [
        { key: "worktrees", label: "worktrees", value: 0 },
        { key: "prs", label: "pull requests", value: 2 },
        { key: "prs-open", label: "open", value: 1, tone: "accent" },
      ]),
      summary("zeta.summary", "Zeta", [{ key: "things", label: "things", value: 3 }]),
      summary("alpha.summary", "Alpha", [{ key: "things", label: "things", value: 0 }]),
      summary("subagent.summary", "Subagents", [
        { key: "running", label: "running", value: 2, tone: "accent" },
        { key: "failed", label: "failed", value: 0, tone: "error" },
        { key: "total", label: "subagents", value: 2 },
      ]),
      todoSummary(7, 2, 1),
      { id: "todo.widget", kind: "widget", title: "Tasks", model: { rows: [] } },
    ]);
    expect(metrics).toEqual([
      { label: "Tasks", value: "2/7 completed · 1 in progress" },
      { label: "Subagents", value: "2 running · 2 subagents" },
      { label: "Git", value: "2 pull requests · 1 open" },
      { label: "Zeta", value: "3 things" },
    ]);
  });

  test("sizes read as sizes, reference counts stay out, and an error colours the row", () => {
    expect(
      countMetrics([
        summary("stash.summary", "Stash", [
          { key: "entries", label: "entry", value: 1 },
          { key: "versions", label: "versions", value: 3, tone: "muted" },
          { key: "bytes", label: "on this branch", value: 887, unit: "bytes", tone: "muted" },
          { key: "store-bytes", label: "in the store", value: 12_700, unit: "bytes" },
          { key: "store-max-bytes", label: "store cap", value: 2 ** 30, unit: "bytes" },
        ]),
        summary("git.summary", "Git", [
          { key: "worktrees", label: "worktree", value: 1 },
          { key: "uncommitted", label: "uncommitted", value: 1, tone: "warning" },
          { key: "other-worktrees", label: "other worktrees", value: 4, tone: "dim" },
        ]),
        summary("subagent.summary", "Subagents", [
          { key: "failed", label: "failed", value: 1, tone: "error" },
          { key: "running", label: "running", value: 12_345 },
        ]),
      ]),
    ).toEqual([
      { label: "Subagents", value: "1 failed · 12k running", tone: "danger" },
      { label: "Stash", value: "1 entry · 887 B on this branch" },
      { label: "Git", value: "1 worktree · 1 uncommitted" },
    ]);
  });

  test("skip summaries whose model is missing or malformed", () => {
    expect(
      countMetrics([
        { id: "a.summary", kind: "summary", title: "A", model: null, error: "too large" },
        { id: "b.summary", kind: "summary", title: "B", model: { counts: "no" } },
        summary("c.summary", "C", [
          { key: "x", label: "x", value: Number.NaN },
          { key: "y", label: "", value: 4 },
        ]),
      ]),
    ).toEqual([{ label: "C", value: "4" }]);
  });
});

describe("commands", () => {
  test("list each command with its description, hint and kind, without an empty hint", () => {
    expect(
      providerCommands([
        ...PI_HANDLED_BUILTIN_SLASH_COMMANDS,
        { name: "todo", description: "Browse tasks", argumentHint: "", kind: "command" },
        { name: "skill:review", description: "Review a diff", argumentHint: "", kind: "skill" },
      ]),
    ).toEqual([
      {
        name: "compact",
        description: "Manually compact the session context",
        argumentHint: "[instructions]",
        kind: "command",
      },
      {
        name: "autocompact",
        description: "Toggle automatic context compaction",
        argumentHint: "[on|off|toggle]",
        kind: "command",
      },
      { name: "todo", description: "Browse tasks", kind: "command" },
      { name: "skill:review", description: "Review a diff", kind: "skill" },
    ]);
  });
});

describe("a session's displays", () => {
  function watch() {
    const store = createViewStore();
    store.open("session-1", "agent-1");
    const heard: Array<[string, unknown]> = [];
    const stop = watchSessionDisplays(store, "session-1", {
      todos: (items) => heard.push(["todos", items.map((item) => `${item.id}:${item.status}`)]),
      counts: (metrics) => heard.push(["counts", metrics.map((metric) => metric.value)]),
      connected: () => heard.push(["connected", null]),
    });
    return { store, heard, stop };
  }

  test("hear each change of the tasks and counts once, and each connection", () => {
    const { store, heard, stop } = watch();
    expect(heard).toEqual([]);

    store.replace("session-1", [todoExplorer([["a", "A", "pending"]]), todoSummary(1, 0, 0)]);
    expect(heard.splice(0)).toEqual([
      ["todos", ["a:pending"]],
      ["counts", ["0/1 completed"]],
      ["connected", null],
    ]);

    // A view that changed nothing Paseo shows is not news.
    store.set("session-1", "todo.widget", {
      id: "todo.widget",
      kind: "widget",
      title: "Tasks",
      model: { rows: [] },
    });
    store.set("session-1", "todo.explorer", todoExplorer([["a", "A", "pending"]]));
    expect(heard).toEqual([]);

    store.set("session-1", "todo.explorer", todoExplorer([["a", "A", "in_progress"]]));
    store.set("session-1", "todo.summary", todoSummary(1, 0, 1));
    expect(heard.splice(0)).toEqual([
      ["todos", ["a:in_progress"]],
      ["counts", ["0/1 completed · 1 in progress"]],
    ]);

    // The connection ends: the counts go, the tasks stay as last shown.
    store.replace("session-1", []);
    expect(heard.splice(0)).toEqual([["counts", []]]);

    // The next connection (a reload) sends the same tasks again: only the counts and the
    // connection are news.
    store.replace("session-1", [todoExplorer([["a", "A", "in_progress"]]), todoSummary(1, 0, 1)]);
    expect(heard.splice(0)).toEqual([
      ["counts", ["0/1 completed · 1 in progress"]],
      ["connected", null],
    ]);

    // Cleared: an empty list is news.
    store.set("session-1", "todo.explorer", todoExplorer([]));
    expect(heard.splice(0)).toEqual([["todos", []]]);

    stop();
    store.set("session-1", "todo.explorer", todoExplorer([["b", "B", "pending"]]));
    expect(heard).toEqual([]);
  });

  test("an empty list before any task was shown is not news, and another session's views are not heard", () => {
    const { store, heard } = watch();
    store.open("session-2", "agent-2");
    store.replace("session-2", [todoExplorer([["x", "X", "pending"]])]);
    store.replace("session-1", [todoExplorer([])]);
    expect(heard).toEqual([["connected", null]]);
  });

  test("hear the views the session already has when watching starts", () => {
    const store = createViewStore();
    store.open("session-1", "agent-1");
    store.replace("session-1", [todoExplorer([["a", "A", "completed"]])]);
    const heard: string[] = [];
    watchSessionDisplays(store, "session-1", {
      todos: (items) => heard.push(`todos ${items.length}`),
      counts: () => heard.push("counts"),
      connected: () => heard.push("connected"),
    });
    expect(heard).toEqual(["todos 1", "connected"]);
  });
});

describe("the session's event mapper", () => {
  test("puts the count rows after Pi's usage metrics, whichever changes", () => {
    const mapper = new SessionEventMapper("session-1");
    const usage = [{ label: "Cost", value: "$0.012" }];
    const counts = [{ label: "Tasks", value: "3 tasks" }];
    expect(mapper.setCounts(counts)).toEqual({
      type: "session.metrics",
      sessionId: "session-1",
      metrics: counts,
    });
    expect(
      mapper.map({ type: "session_metrics_updated", provider: "personal-pi", metrics: usage }),
    ).toEqual([
      { type: "session.metrics", sessionId: "session-1", metrics: [...usage, ...counts] },
    ]);
    expect(mapper.setCounts([])).toEqual({
      type: "session.metrics",
      sessionId: "session-1",
      metrics: usage,
    });
  });

  test("sends the tasks as one todo item, re-sent under the same id", () => {
    const mapper = new SessionEventMapper("session-1");
    const first = mapper.todoEvent([{ id: "a", text: "A", completed: false, status: "pending" }]);
    const second = mapper.todoEvent([{ id: "a", text: "A", completed: true, status: "completed" }]);
    expect(first).toMatchObject({
      type: "timeline.item",
      sessionId: "session-1",
      item: { type: "todo", id: "todo:session-1", items: [{ id: "a", status: "pending" }] },
    });
    expect(second).toMatchObject({ item: { id: "todo:session-1", items: [{ completed: true }] } });
  });

  test("lists commands only when they changed", () => {
    const mapper = new SessionEventMapper("session-1");
    const commands = [{ name: "todo", description: "Browse tasks" }];
    expect(mapper.commandsEvent(commands)).toEqual({
      type: "session.commands",
      sessionId: "session-1",
      commands,
    });
    expect(mapper.commandsEvent([...commands])).toBeNull();
    expect(mapper.commandsEvent([])).toMatchObject({ commands: [] });
  });
});
