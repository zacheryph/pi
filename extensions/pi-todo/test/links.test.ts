import { createEventBus, SessionManager, type Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import {
  announceLink,
  TASK_LINK_CHANNEL,
  type TaskLink,
  type TaskLinkInput,
} from "#foundations/task-links";
import {
  dispatchAction,
  isViewModel,
  MAX_VIEW_BYTES,
  readView,
  utf8Bytes,
  type ExplorerModel,
  type WidgetModel,
} from "#surface";
import { renderBlocks, type Block } from "#ui";
import {
  ansiTheme,
  expectBounded,
  expectPadded,
  NARROW_WIDTHS,
  plainTheme,
  resetSessionTree,
  WIDE_TEXT,
} from "#test-helpers";
import { afterEach, describe, expect, it } from "vitest";
import { harness } from "#test/harness";
import { applyTodoOutcomes, TODO_CLAIMS_TYPE } from "#src/claims";
import { TODO_EXPLORER_VIEW, TODO_INSPECT_ACTION, TODO_WIDGET_VIEW } from "#src/events";
import {
  applyTodoLink,
  MAX_AGENT_LINKS,
  MAX_STORED_LINKS,
  MAX_TASK_LINKS,
  taskLinks,
  TODO_LINK_TYPE,
  type TodoLinks,
  type TodoTaskLinks,
} from "#src/links";
import { replayTodoSession } from "#src/replay";
import { MAX_OPEN_TASKS, type TodoState, type TodoTask } from "#src/state";
import { todoExplorerModel } from "#src/ui/browser";
import {
  fitCells,
  linkFields,
  linkNoteLines,
  linkSegmentText,
  MAX_ROW_LABEL,
  MAX_VIEW_URL,
} from "#src/ui/links";
import {
  renderTodoLines,
  renderTodoText,
  todoTaskDetail,
  todoWidgetModel,
  type TodoRenderConfig,
  type TodoWidgetRow,
} from "#src/ui/render";

afterEach(resetSessionTree);

const AGENT = "a3f2b1c4-0000-0000";
const OTHER = "b7e9d0aa-1111-1111";
const T = 1_000;

const worktree = (overrides: Partial<TaskLinkInput> = {}): TaskLinkInput => ({
  agent: AGENT,
  kind: "worktree",
  id: "/work/feat-auth",
  label: "feat/auth",
  state: "clean",
  at: T,
  ...overrides,
});
const pr = (overrides: Partial<TaskLinkInput> = {}): TaskLinkInput => ({
  agent: AGENT,
  kind: "pr",
  id: "github.com/acme/web#42",
  label: "PR #42",
  url: "https://github.com/acme/web/pull/42",
  state: "checks failing",
  at: T,
  ...overrides,
});
const link = (input: TaskLinkInput): TaskLink => ({ version: 1, ...input });

/** One Pi session with pi-todo on its own real bus. */
function session(manager = SessionManager.inMemory("/todo-links")) {
  const bus = createEventBus();
  const env = harness({ session: manager, events: bus });
  env.clock.now = T;
  return {
    ...env,
    manager,
    bus,
    announce: (input: TaskLinkInput) => announceLink(bus, input),
    /** pi-subagent creating an agent for these tasks. */
    spawn: (keys: string[], agentId = AGENT) =>
      bus.emit("subagent:session:created", {
        sessionId: `session-${agentId}`,
        agentId,
        handoff: { todo: { keys } },
      }),
    widget: () => readView(bus, TODO_WIDGET_VIEW) as WidgetModel,
    row: (key: string) =>
      (readView(bus, TODO_WIDGET_VIEW) as WidgetModel).rows.find((row) =>
        JSON.stringify(row.left).includes(`"${key}"`),
      ) as TodoWidgetRow | undefined,
    linkEntries: () =>
      manager
        .getEntries()
        .filter((entry) => entry.type === "custom" && entry.customType === TODO_LINK_TYPE)
        .map((entry) => (entry as { data: unknown }).data),
  };
}
type Session = ReturnType<typeof session>;

async function planned(manager?: SessionManager): Promise<Session> {
  const s = session(manager);
  // A new session: no agents from an earlier run for the next run's start to reconcile.
  await s.emit("session_start", { reason: "new" });
  s.see(
    await s.execute({
      action: "upsert",
      tasks: [
        { key: "a", subject: "Audit auth" },
        { key: "b", subject: "Write tests" },
        { key: "c", subject: "Ship" },
      ],
    }),
  );
  return s;
}

const leftText = (row: TodoWidgetRow | undefined) =>
  (Array.isArray(row?.left) ? row.left : [row?.left])
    .map((span) => (typeof span === "string" ? span : (span?.text ?? "")))
    .join("");

describe("keeping links", () => {
  it("keeps the newest state per agent, kind and id, and says when nothing changed", () => {
    let links: TodoLinks = new Map();
    const first = applyTodoLink(links, link(worktree()));
    expect(first.changed).toBe(true);
    links = first.links;
    // The same label, url and state again: nothing to write, however late it was observed.
    expect(applyTodoLink(links, link(worktree({ at: T + 5 }))).changed).toBe(false);
    // A state observed before the kept one is stale.
    expect(applyTodoLink(links, link(worktree({ state: "dirty", at: T - 1 }))).changed).toBe(false);
    const newer = applyTodoLink(links, link(worktree({ state: "2 unpushed", at: T + 1 })));
    expect(newer.changed).toBe(true);
    expect(newer.links.get(AGENT)).toEqual([link(worktree({ state: "2 unpushed", at: T + 1 }))]);
    // Another agent's link for the same item is its own.
    const other = applyTodoLink(newer.links, link(worktree({ agent: OTHER, state: "merged" })));
    expect([...other.links.keys()]).toEqual([AGENT, OTHER]);
  });

  it.each([
    ["no version", { ...worktree() }],
    ["an http url", link(pr({ url: "http://github.com/acme/web/pull/42" }))],
    ["ANSI in the label", link(worktree({ label: "\x1b[31mred" }))],
    ["a newline in the state", link(worktree({ state: "clean\nnow" }))],
    ["a bad kind", link(worktree({ kind: "Work Tree" }))],
    ["no agent", link(worktree({ agent: "" }))],
    ["not an object", "worktree"],
  ])("ignores a link with %s", (_name, raw) => {
    expect(applyTodoLink(new Map(), raw)).toEqual({ links: new Map(), changed: false });
  });

  it("keeps the newest links of each agent and in total", () => {
    let links: TodoLinks = new Map();
    for (let index = 0; index < MAX_AGENT_LINKS + 5; index++)
      links = applyTodoLink(links, link(worktree({ id: `/w/${index}`, at: T + index }))).links;
    const own = links.get(AGENT)!;
    expect(own).toHaveLength(MAX_AGENT_LINKS);
    expect(own[0]!.id).toBe("/w/5");
    // One observed before every kept link is dropped at once: nothing changed.
    expect(applyTodoLink(links, link(worktree({ id: "/w/old", at: 0 })))).toMatchObject({
      changed: false,
    });
    for (let agent = 0; agent * MAX_AGENT_LINKS <= MAX_STORED_LINKS + 40; agent++)
      for (let index = 0; index < MAX_AGENT_LINKS; index++)
        links = applyTodoLink(
          links,
          link(worktree({ agent: `agent-${agent}`, id: `/w/${index}`, at: T + 100 + agent })),
        ).links;
    const total = [...links.values()].reduce((sum, items) => sum + items.length, 0);
    expect(total).toBe(MAX_STORED_LINKS);
    // The links observed longest ago went first: the first agent's.
    expect(links.has(AGENT)).toBe(false);
  });

  it("joins a task's links through every agent that held it, the newest state of each item", () => {
    const holders = new Map([["a", [AGENT, OTHER]]]);
    let links: TodoLinks = new Map();
    for (const input of [
      pr({ state: "checks failing", at: T }),
      worktree({ at: T }),
      pr({ agent: OTHER, state: "merged", at: T + 9 }),
      worktree({ agent: OTHER, id: "/work/feat-docs", label: "feat/docs", at: T + 2 }),
      { ...worktree(), kind: "job", id: "job-7", label: "nightly build", state: undefined },
    ])
      links = applyTodoLink(links, link(input)).links;
    const joined = taskLinks("a", holders, links, (agent) =>
      agent === OTHER ? "running" : "completed",
    )!;
    expect(joined.agent).toEqual({ id: OTHER, state: "running" });
    expect(joined.agents).toEqual([
      { id: AGENT, state: "completed" },
      { id: OTHER, state: "running" },
    ]);
    // Worktrees, pull requests, then other kinds; newest first within a kind; one PR #42.
    expect(joined.links.map((item) => `${item.label} ${item.state ?? ""}`.trim())).toEqual([
      "feat/docs clean",
      "feat/auth clean",
      "PR #42 merged",
      "nightly build",
    ]);
    expect(joined.more).toBe(0);
    expect(taskLinks("b", holders, links, () => "running")).toBeUndefined();
  });

  it("shows a task's newest links and counts the rest", () => {
    let links: TodoLinks = new Map();
    for (let index = 0; index < MAX_TASK_LINKS + 3; index++)
      links = applyTodoLink(
        links,
        link(pr({ id: `pr-${index}`, label: `PR #${index}`, at: index })),
      ).links;
    const joined = taskLinks("a", new Map([["a", [AGENT]]]), links, () => "running")!;
    expect(joined.links.map((item) => item.label)).toEqual([
      "PR #7",
      "PR #6",
      "PR #5",
      "PR #4",
      "PR #3",
    ]);
    expect(joined.more).toBe(3);
  });

  it("remembers how a released agent ended until it claims again", () => {
    let outcomes = applyTodoOutcomes(new Map(), {
      op: "release",
      agent: AGENT,
      at: 1,
      outcome: "failed",
    });
    outcomes = applyTodoOutcomes(outcomes, { op: "release", agent: OTHER, at: 1 });
    expect([...outcomes]).toEqual([
      [AGENT, "failed"],
      [OTHER, "ended"],
    ]);
    outcomes = applyTodoOutcomes(outcomes, {
      op: "claim",
      agent: AGENT,
      session: "s",
      scope: "assigned",
      keys: ["a"],
      at: 2,
    });
    expect([...outcomes]).toEqual([[OTHER, "ended"]]);
  });
});

describe("links on tasks", () => {
  it("shows a link on every task its agent held, announced before or after the claim", async () => {
    const s = await planned();
    s.announce(worktree());
    s.spawn(["a", "b"]);
    s.announce(pr());
    for (const key of ["a", "b"]) {
      expect(s.row(key)).toMatchObject({
        agent: { id: AGENT, label: "agent a3f2b1c4", state: "running" },
        links: [
          { kind: "worktree", label: "feat/auth", state: "clean" },
          {
            kind: "pr",
            label: "PR #42",
            state: "checks failing",
            url: "https://github.com/acme/web/pull/42",
          },
        ],
      });
      expect(leftText(s.row(key))).toContain(
        " · agent a3f2b1c4 (running) · feat/auth (clean) · PR #42 (checks failing)",
      );
    }
    // A task the agent never held shows nothing new.
    expect(s.row("c")).not.toHaveProperty("links");
    expect(leftText(s.row("c"))).toBe("c: Ship");
  });

  it("keeps the links after the claim is released, with how the agent ended", async () => {
    const s = await planned();
    s.spawn(["a"]);
    s.announce(pr());
    s.bus.emit("subagent:completed", { id: AGENT, status: "completed" });
    expect(s.row("a")).toMatchObject({
      agent: { state: "completed" },
      links: [{ label: "PR #42" }],
    });
    expect(leftText(s.row("a"))).toContain("agent a3f2b1c4 (completed) · PR #42 (checks failing)");
    const next = session();
    await next.emit("session_start");
    next.see(await next.execute({ action: "upsert", tasks: [{ key: "a", subject: "Audit" }] }));
    next.spawn(["a"], OTHER);
    next.announce(pr({ agent: OTHER }));
    next.bus.emit("subagent:failed", { id: OTHER });
    expect(next.row("a")).toMatchObject({ agent: { id: OTHER, state: "failed" } });
  });

  it("lets the newest state win and writes nothing for an unchanged announcement", async () => {
    const s = await planned();
    s.spawn(["a"]);
    s.announce(pr());
    s.announce(pr({ at: T + 1 }));
    s.announce(pr({ at: T + 2 }));
    expect(s.linkEntries()).toHaveLength(1);
    s.announce(pr({ state: "merged", at: T + 3 }));
    // Out of order: a producer's older observation arrives late.
    s.announce(pr({ state: "checks running", at: T + 2 }));
    expect(s.linkEntries()).toHaveLength(2);
    expect(s.row("a")?.links).toEqual([
      {
        kind: "pr",
        label: "PR #42",
        state: "merged",
        url: "https://github.com/acme/web/pull/42",
      },
    ]);
  });

  it("ignores invalid links on the channel", async () => {
    const s = await planned();
    s.spawn(["a"]);
    s.bus.emit(TASK_LINK_CHANNEL, { ...worktree() });
    s.bus.emit(TASK_LINK_CHANNEL, link(worktree({ label: "\x1b]52;c;evil\x07" })));
    s.bus.emit(TASK_LINK_CHANNEL, link(pr({ url: "javascript:alert(1)" })));
    s.bus.emit(TASK_LINK_CHANNEL, null);
    expect(s.linkEntries()).toEqual([]);
    expect(s.row("a")).not.toHaveProperty("links");
  });

  it("survives a reload with no producer running", async () => {
    const s = await planned();
    s.announce(worktree());
    s.spawn(["a"]);
    s.announce(pr());
    s.bus.emit("subagent:completed", { id: AGENT, status: "completed" });
    const before = s.row("a");
    const reloaded = session(s.manager);
    await reloaded.emit("session_start");
    expect(reloaded.row("a")).toEqual(before);
    expect(replayTodoSession({ sessionManager: s.manager }).links.get(AGENT)).toHaveLength(2);
  });

  it("follows the branch on /tree", async () => {
    const s = await planned();
    s.spawn(["a"]);
    const beforeLinks = s.manager.getLeafId()!;
    s.announce(worktree());
    const clean = s.manager.getLeafId()!;
    s.announce(worktree({ state: "2 unpushed", at: T + 1 }));
    expect(s.row("a")?.links).toEqual([
      { kind: "worktree", label: "feat/auth", state: "2 unpushed" },
    ]);
    s.manager.branch(clean);
    await s.emit("session_tree");
    expect(s.row("a")?.links).toEqual([{ kind: "worktree", label: "feat/auth", state: "clean" }]);
    s.manager.branch(beforeLinks);
    await s.emit("session_tree");
    expect(s.row("a")).not.toHaveProperty("links");
  });

  it("skips journaled links that are not valid on replay", () => {
    const manager = SessionManager.inMemory("/todo-links");
    manager.appendCustomEntry(TODO_CLAIMS_TYPE, {
      op: "claim",
      agent: AGENT,
      session: "s",
      scope: "assigned",
      keys: ["a"],
      at: 1,
    });
    manager.appendCustomEntry(TODO_LINK_TYPE, link(worktree({ label: "\x1b[2Jboom" })));
    manager.appendCustomEntry(TODO_LINK_TYPE, { kind: "pr" });
    manager.appendCustomEntry(TODO_LINK_TYPE, link(pr()));
    expect([...replayTodoSession({ sessionManager: manager }).links.values()]).toEqual([
      [link(pr())],
    ]);
  });

  it("publishes the links in the views and the task's detail", async () => {
    const s = await planned();
    s.spawn(["a"]);
    s.announce(worktree());
    s.announce(pr());
    const widget = s.widget();
    expect(isViewModel("widget", widget)).toBe(true);
    expect(JSON.parse(JSON.stringify(widget))).toEqual(widget);
    const explorer = readView(s.bus, TODO_EXPLORER_VIEW) as ExplorerModel;
    expect(isViewModel("explorer", explorer)).toBe(true);
    const item = explorer.items.find((candidate) => candidate.id === "a")!;
    expect(item.label).toBe(
      "a: Audit auth · agent a3f2b1c4 (running) · feat/auth (clean) · PR #42 (checks failing)",
    );
    // The links name the holder with its state, so the row drops its claim badge.
    const linked = widget.rows.find((row) => "agent" in row)!;
    const right = (linked.right ?? [])
      .flat()
      .map((span) => (typeof span === "string" ? span : span.text))
      .join("");
    expect(right).toContain("pending");
    expect(right).not.toContain("→");
    expect(item.search).toContain("feat/auth");
    const blocks = (await dispatchAction(s.bus, TODO_INSPECT_ACTION, { id: "a" })) as Block[];
    const rows = renderBlocks(blocks, 1000, plainTheme as Theme).map((row) => row.trimEnd());
    expect(rows).toEqual(
      expect.arrayContaining([
        "Links",
        expect.stringMatching(/^agent +agent a3f2b1c4 · running$/),
        expect.stringMatching(/^worktree +feat\/auth · clean$/),
        expect.stringMatching(
          /^pr +PR #42 · checks failing · https:\/\/github\.com\/acme\/web\/pull\/42$/,
        ),
      ]),
    );
    // A task without links has no Links section.
    const plain = (await dispatchAction(s.bus, TODO_INSPECT_ACTION, { id: "c" })) as Block[];
    expect(plain).not.toContainEqual({ heading: "Links" });
  });

  it("lists the links in the note after a compaction and in todo_list", async () => {
    const s = await planned();
    s.spawn(["a"]);
    s.announce(worktree());
    s.announce(pr());
    // Links alone are no change to the list.
    expect(await s.sync()).toBeUndefined();
    const listed = JSON.parse(await s.text({ action: "list" })) as {
      tasks: { key: string; links?: string[] }[];
    };
    const lines = [
      `agent ${AGENT} (running)`,
      "worktree feat/auth (clean)",
      "pr PR #42 (checks failing) https://github.com/acme/web/pull/42",
    ];
    expect(listed.tasks.find((task) => task.key === "a")?.links).toEqual(lines);
    expect(listed.tasks.find((task) => task.key === "b")).not.toHaveProperty("links");
    const kept = s.session.appendMessage({ role: "user", content: "Continue", timestamp: 1 });
    s.session.appendCompaction("Summary", kept, 1000);
    await s.emit("session_compact");
    const note = s.notes().at(-1)!.content;
    expect(note).toMatch(/^Current todo list/);
    const full = JSON.parse(note.slice(note.indexOf("{"))) as {
      tasks: { key: string; links?: string[] }[];
    };
    expect(full.tasks.find((task) => task.key === "a")?.links).toEqual(lines);
    expect(full.tasks.find((task) => task.key === "b")).not.toHaveProperty("links");
  });

  it("ends a changed task's line in the note with its links", async () => {
    const s = await planned();
    s.spawn(["a"]);
    s.announce(pr());
    // Unseen by the model: the next run's note reports it.
    await s.execute({ action: "upsert", tasks: [{ key: "a", status: "in_progress" }] });
    s.bus.emit("subagent:completed", { id: AGENT, status: "completed" });
    const note = (await s.sync())!.split("\n");
    expect(note.slice(1)).toEqual([
      // How the agent ended shows on its link; the task's history gets no message for it.
      `- a: pending → in_progress` +
        `; links ${JSON.stringify([`agent ${AGENT} (completed)`, "pr PR #42 (checks failing) https://github.com/acme/web/pull/42"])}`,
      "2 other tasks unchanged; todo_list shows the whole list.",
    ]);
  });
});

const task = (key: string, status: TodoTask["status"] = "pending"): TodoTask => ({
  key,
  subject: `Task ${key}`,
  status,
});
const listOf = (tasks: TodoTask[]): TodoState => ({ schemaVersion: 2, revision: 1, tasks });
const joined = (labels: Partial<TaskLinkInput>[], state = "running"): TodoTaskLinks => ({
  agent: { id: AGENT, state },
  agents: [{ id: AGENT, state }],
  links: labels.map((overrides, index) => link(worktree({ id: `/w/${index}`, ...overrides }))),
  more: 0,
});

describe("rendering links", () => {
  const config = (links: TodoTaskLinks): TodoRenderConfig => ({
    maxVisible: 5,
    showCompleted: true,
    links: new Map([["a", links]]),
    messages: new Map([["a", "Opened the pull request"]]),
  });

  it("draws one bounded segment, keeping the padding at every width", () => {
    const wide = joined([
      { label: WIDE_TEXT.repeat(6), state: WIDE_TEXT },
      { kind: "pr", label: "PR #42", state: "merged" },
      { label: "‮evil⁦", state: "ok" },
      { label: "fourth" },
    ]);
    const s = listOf([task("a", "in_progress"), task("b")]);
    for (const theme of [plainTheme, ansiTheme] as Theme[])
      for (const width of [...NARROW_WIDTHS, 120, 200]) {
        const lines = renderTodoLines(s, config(wide), width, theme);
        expectBounded(lines, width);
        for (const row of lines.slice(1)) expectPadded(row, width);
      }
    const [, row] = renderTodoLines(s, config(wide), 400, plainTheme as Theme);
    // Each label is clipped by cells, bidi controls are gone, the fourth link is counted.
    const label = fitCells(WIDE_TEXT.repeat(6), MAX_ROW_LABEL);
    expect(visibleWidth(label)).toBeLessThanOrEqual(MAX_ROW_LABEL);
    expect(row).toContain(
      ` · agent a3f2b1c4 (running) · ${label} (${WIDE_TEXT}) · PR #42 (merged) · evil (ok) +1 — Opened the pull request`,
    );
    expect(row).not.toMatch(/[‮⁦]/);
  });

  it("strips terminal controls from link text that skipped validation", () => {
    const unsafe = joined(
      [{ label: "\x1b[31mred\x1b[0m\x07", state: "\x1b]52;c;evil\x07ok" }],
      "\x1b[2Jdone",
    );
    const s = listOf([task("a")]);
    const text = [
      ...renderTodoLines(s, config(unsafe), 200, plainTheme as Theme),
      ...renderTodoText(s, config(unsafe)),
      ...renderBlocks(
        todoTaskDetail(task("a"), s, undefined, undefined, unsafe),
        200,
        plainTheme as Theme,
      ),
      JSON.stringify(linkFields(unsafe)),
      ...linkNoteLines(unsafe),
    ].join("\n");
    // oxlint-disable-next-line no-control-regex -- No terminal control may survive.
    expect(text).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/);
    expect(text).toContain("red (ok)");
  });

  it("adds nothing without links", () => {
    const s = listOf([task("a"), task("b", "completed")]);
    const plain: TodoRenderConfig = { maxVisible: 5, showCompleted: true };
    const empty: TodoRenderConfig = { ...plain, links: new Map() };
    expect(todoWidgetModel(s, empty)).toEqual(todoWidgetModel(s, plain));
    expect(renderTodoText(s, empty)).toEqual(renderTodoText(s, plain));
    expect(todoExplorerModel(s, { links: new Map() })).toEqual(todoExplorerModel(s));
  });

  it("writes the segment the RPC widget and /todo listing show", () => {
    const s = listOf([task("a")]);
    const links = joined(
      [
        { label: "feat/auth", state: "clean" },
        { kind: "pr", label: "PR #42", state: "merged" },
      ],
      "completed",
    );
    expect(linkSegmentText(links)).toBe(
      " · agent a3f2b1c4 (completed) · feat/auth (clean) · PR #42 (merged)",
    );
    expect(renderTodoText(s, config(links))[1]).toBe(
      "○ a: Task a [pending] · agent a3f2b1c4 (completed) · feat/auth (clean) · PR #42 (merged) · last: Opened the pull request",
    );
  });

  it("keeps a view of every task with the largest links within the size limit", () => {
    const most = MAX_OPEN_TASKS + 10;
    const tasks = Array.from({ length: most }, (_, index) => ({
      ...task(`task-${index}`),
      subject: "s".repeat(160),
    }));
    const big = (index: number) =>
      link(
        worktree({
          kind: "k".repeat(32),
          id: `/w/${index}`,
          label: "l".repeat(100),
          state: "s".repeat(40),
          url: `https://example.com/${"u".repeat(MAX_VIEW_URL - 20)}`,
        }),
      );
    const heavy: TodoTaskLinks = {
      agent: { id: "a".repeat(128), state: "interrupted by a restart" },
      agents: [{ id: "a".repeat(128), state: "interrupted by a restart" }],
      links: Array.from({ length: MAX_TASK_LINKS }, (_, index) => big(index)),
      more: 99,
    };
    const model = todoWidgetModel(listOf(tasks), {
      maxVisible: 5,
      showCompleted: true,
      links: new Map(tasks.map((item) => [item.key, heavy])),
    });
    expect(utf8Bytes(JSON.stringify(model))).toBeLessThan(MAX_VIEW_BYTES);
    // Links left out are counted for renderers that draw the fields.
    expect(linkFields(heavy).moreLinks).toBe(99);
    // A URL too long for a view is left to the detail.
    const long = {
      ...heavy,
      links: [link(pr({ url: `https://example.com/${"u".repeat(MAX_VIEW_URL)}` }))],
      more: 0,
    };
    expect(linkFields(long).links[0]).not.toHaveProperty("url");
    expect(linkFields(long)).not.toHaveProperty("moreLinks");
    expect(linkNoteLines(long)).toEqual([
      `agent ${"a".repeat(128)} (interrupted by a restart)`,
      "pr PR #42 (checks failing)",
    ]);
    expect(
      JSON.stringify(todoTaskDetail(task("a"), listOf([task("a")]), undefined, undefined, long)),
    ).toContain("u".repeat(MAX_VIEW_URL));
  });
});
