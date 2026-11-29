import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fakePi, resetSessionTree } from "#test-helpers";
import { TASK_LINK_CHANNEL, type TaskLink } from "#foundations/task-links";
import piGit, { mergeWorktree, RETIRED_TYPE } from "#src/index";
import { LEDGER_TYPE, type WorktreeRecord } from "#src/ledger";
import { dueToRetire, retiringPr, type RetirePr, type RetireWorktree } from "#src/retire";
import type { GhRunner } from "#src/status";
import { run, sandbox, type Sandbox } from "#test/support/repos";

const PR = "https://github.com/acme/api/pull";
const KEY = "github.com/acme/api#";

let box: Sandbox;
/** What the fake `gh` answers for each pull request number: its state and head branch. */
let github: Map<number, { state: "OPEN" | "MERGED" | "CLOSED"; head?: string }>;
beforeEach(() => {
  box = sandbox(onTestFinished);
  run(box.api, "remote", "add", "origin", "https://github.com/acme/api.git");
  github = new Map();
});
afterEach(resetSessionTree);

const runGh: GhRunner = async (args) => {
  const number = Number(/pull\/(\d+)/.exec(args.join(" "))?.[1]);
  const pr = github.get(number);
  if (!pr) throw new Error("HTTP 404: Not Found");
  return JSON.stringify({
    number,
    url: `${PR}/${number}`,
    title: `Part ${number}`,
    state: pr.state,
    isDraft: false,
    reviewDecision: "",
    mergeable: "MERGEABLE",
    ...(pr.head ? { headRefName: pr.head } : {}),
    headRefOid: `${number}`.repeat(8),
    statusCheckRollup: [],
  });
};

/** One pi-git session on the sandbox, with a fake `gh` and what retirement needs to be observed. */
function harness(
  options: { sessionId?: string; entries?: unknown[]; retireMergedWorktrees?: boolean } = {},
) {
  const sessionId = options.sessionId ?? "parent";
  const entries: unknown[] = options.entries ?? [];
  const fake = fakePi({
    appendEntry: vi.fn((customType: string, data: unknown) =>
      entries.push({ type: "custom", customType, data }),
    ),
  });
  let idle: () => Promise<void> = async () => undefined;
  piGit(fake.api, {
    loadConfig: () => ({
      worktreeRoot: box.root,
      trackReferenced: true,
      watchIntervalSeconds: 60,
      maxWatches: 10,
      retireMergedWorktrees: options.retireMergedWorktrees ?? true,
    }),
    runGh,
    retry: { sleep: async () => undefined },
    onRetirement: (wait) => {
      idle = wait;
    },
  });
  const ctx = {
    cwd: box.dir,
    hasUI: false,
    mode: "print",
    ui: { notify: vi.fn() },
    sessionManager: {
      getSessionId: () => sessionId,
      getEntries: () => entries,
      getBranch: () => entries,
    },
    isIdle: () => true,
  };
  const emit = (channel: string, data: object) => fake.pi.events.emit(channel, data);
  const h = {
    fake,
    entries,
    fire: (event: string, data: object = {}) => fake.emit(event, data, ctx),
    tool: (name: string, params: Record<string, unknown>) =>
      fake.runTool(name, params, ctx) as Promise<{ content: { text: string }[]; details: unknown }>,
    refresh: () => fake.runCommand("git:refresh", "", ctx),
    /** Wait for the retirement under way to finish, the binding's background measure included. */
    settle: async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      await idle();
    },
    /** What pi-subagent announces on this bus when it starts an agent in `cwd`, and when it ends. */
    spawn(agentId: string, cwd: string) {
      emit("subagent:created", { id: agentId });
      emit("subagent:started", { id: agentId });
      emit("subagent:session:created", {
        sessionId: `${agentId}-s1`,
        parentSessionId: sessionId,
        agentId,
        cwd,
      });
    },
    completed: (agentId: string) =>
      emit("subagent:completed", { id: agentId, status: "completed" }),
    /** Read pull requests from the fake `gh` and record them, as `git_pr_status { pr }` does. */
    status: (...numbers: number[]) =>
      fake.runTool("git_pr_status", { pr: numbers.map((n) => `${PR}/${n}`) }, ctx),
    ledger: () =>
      entries
        .filter((entry) => (entry as { customType?: string }).customType === LEDGER_TYPE)
        .map((entry) => (entry as { data: WorktreeRecord }).data),
    /** The hidden notes retirement wrote, with their options. */
    notes: () =>
      fake.pi.sendMessage.mock.calls.filter(
        ([message]) => (message as { customType?: string }).customType === RETIRED_TYPE,
      ) as unknown as [{ content: string; display: boolean }, { triggerTurn?: boolean }][],
    /** The newest worktree link state announced for `agent`. */
    linkState: (agent: string) =>
      (fake.pi.events.published(TASK_LINK_CHANNEL) as TaskLink[])
        .filter((link) => link.kind === "worktree" && link.agent === agent)
        .at(-1)?.state,
  };
  return h;
}

const start = async (options?: Parameters<typeof harness>[0]) => {
  const h = harness(options);
  await h.fire("session_start", { reason: "startup" });
  return h;
};

/** A started main session with a worktree of src/api on `branch`. */
const withWorktree = async (branch: string, options?: Parameters<typeof harness>[0]) => {
  const h = await start(options);
  await h.tool("git_worktree_create", { repo: "src/api", branch });
  return { h, path: join(box.root, "parent", branch.replaceAll("/", "-"), "api") };
};

/** Every ledger entry that removed the worktree at `path`. */
const removals = (h: ReturnType<typeof harness>, path: string) =>
  h.ledger().filter((record) => record.path === path && record.state === "removed");

const branchKept = (branch: string) =>
  run(box.api, "branch", "--list", branch)
    .trim()
    .replace(/^[*+] /, "") === branch;

describe("which worktrees are due to retire", () => {
  const worktree = (branch: string, agents: string[] = []): RetireWorktree => ({
    path: `/w/${branch}`,
    repo: "/src/api",
    branch,
    agents,
    state: "active",
  });
  const pr = (
    number: number,
    state: "open" | "merged" | "closed",
    headRef?: string,
    createdBy?: string,
  ): RetirePr => ({
    key: `${KEY}${number}`,
    host: "github.com",
    owner: "acme",
    repo: "api",
    number,
    origin: createdBy ? "created" : "referenced",
    ...(createdBy ? { createdBy } : {}),
    status: { state, ...(headRef ? { headRef } : {}) },
  });
  const repositories = new Map([["/src/api", { host: "github.com", owner: "acme", repo: "api" }]]);

  it("needs every joined pull request settled and a merged one on the worktree's own branch", () => {
    const w = worktree("feat/a");
    expect(retiringPr(w, [pr(1, "merged", "feat/a")])?.number).toBe(1);
    expect(retiringPr(w, [pr(1, "closed", "feat/a"), pr(2, "merged", "feat/a")])?.number).toBe(2);
    expect(retiringPr(w, [pr(1, "merged", "feat/a"), pr(2, "open", "feat/a-2")])).toBeUndefined();
    expect(retiringPr(w, [pr(1, "closed", "feat/a")])).toBeUndefined();
    expect(retiringPr(w, [])).toBeUndefined();
    // A merged pull request whose head is another branch, or not known, is not this one's work.
    expect(retiringPr(w, [pr(1, "merged", "feat/b")])).toBeUndefined();
    expect(retiringPr(w, [pr(1, "merged")])).toBeUndefined();
    expect(retiringPr({ ...w, state: "removed" }, [pr(1, "merged", "feat/a")])).toBeUndefined();
  });

  it("never retires the worktrees a merged pull request is joined to only through its author", () => {
    const a = worktree("feat/a", ["agent-7"]);
    const b = worktree("feat/b", ["agent-7"]);
    // Joined to both worktrees of agent-7 through its author, since no worktree is on its head.
    const due = dueToRetire([a, b], [pr(3, "merged", "feat/c", "agent-7")], repositories);
    expect(due.size).toBe(0);
    // Its own branch's pull request merged too: only that worktree goes.
    const both = dueToRetire(
      [a, b],
      [pr(3, "merged", "feat/c", "agent-7"), pr(4, "merged", "feat/a")],
      repositories,
    );
    expect([...both.keys()]).toEqual(["/w/feat/a"]);
    // An open one joined through its author holds both.
    const held = dueToRetire(
      [a, b],
      [pr(3, "open", "feat/c", "agent-7"), pr(4, "merged", "feat/a")],
      repositories,
    );
    expect(held.size).toBe(0);
  });

  it("keeps a worktree this session removed removed when a descendant finds it missing", () => {
    const record: WorktreeRecord = {
      v: 1,
      kind: "worktree",
      path: "/w/a",
      repo: "/src/api",
      branch: "a",
      base: { sha: "abc" },
      agents: [],
      state: "removed",
      createdAt: 1,
      updatedAt: 2,
    };
    expect(mergeWorktree(record, { ...record, state: "missing", updatedAt: 3 }).state).toBe(
      "removed",
    );
    expect(mergeWorktree(record, { ...record, state: "active", updatedAt: 3 }).state).toBe(
      "active",
    );
  });
});

describe("retiring a merged worktree", () => {
  it("removes it once its pull request merges, keeping the branch, without a model call", async () => {
    const { h, path } = await withWorktree("feat/one");
    h.spawn("agent-1", path);
    h.completed("agent-1");
    github.set(1, { state: "OPEN", head: "feat/one" });
    await h.status(1);
    await h.settle();
    expect(existsSync(path)).toBe(true);

    github.set(1, { state: "MERGED", head: "feat/one" });
    await h.status(1);
    await vi.waitFor(() => expect(removals(h, path)).toHaveLength(1));
    expect(existsSync(path)).toBe(false);
    expect(branchKept("feat/one")).toBe(true);
    expect(h.notes()).toEqual([
      [
        expect.objectContaining({
          display: false,
          content: `pi-git removed worktree ${path}: acme/api#1 merged and every pull request joined to it has settled. Branch feat/one is kept in ${box.api}.`,
        }),
        { triggerTurn: false },
      ],
    ]);
    expect(h.fake.pi.sendUserMessage).not.toHaveBeenCalled();
    expect(h.linkState("agent-1")).toBe("removed");
  });

  it("waits for a stack's second pull request, joined through its author, to settle", async () => {
    const parent = await start();
    await parent.tool("git_worktree_create", { repo: "src/api", branch: "feat/a" });
    const path = join(box.root, "parent", "feat-a", "api");
    parent.spawn("agent-7", path);
    const child = await start({ sessionId: "agent-7-s1" });
    const shell = (command: string, output: string) =>
      child.fire("tool_result", {
        toolName: "bash",
        toolCallId: `call-${command}`,
        input: { command },
        content: [{ type: "text", text: output }],
        isError: false,
      });
    // Two pull requests the worker opened: one from its branch, one from a branch it made there.
    github.set(1, { state: "OPEN", head: "feat/a" });
    github.set(2, { state: "OPEN", head: "feat/a-2" });
    await shell("gh pr create --fill", `${PR}/1`);
    await shell("gh pr create --fill --head feat/a-2", `${PR}/2`);
    parent.completed("agent-7");
    await parent.status(1, 2);

    github.set(1, { state: "MERGED", head: "feat/a" });
    await parent.status(1, 2);
    await parent.settle();
    expect(existsSync(path)).toBe(true);
    const listed = (await parent.tool("git_worktree_list", {})).content[0]!.text;
    expect(listed).toContain("  pr acme/api#2 — open");
    expect(listed).not.toContain("retire:");

    github.set(2, { state: "MERGED", head: "feat/a-2" });
    await parent.status(2);
    await vi.waitFor(() => expect(removals(parent, path)).toHaveLength(1));
    expect(existsSync(path)).toBe(false);
    // The subagent's session never removes it: only the main session retires.
    expect(child.notes()).toEqual([]);
    expect(parent.notes()).toHaveLength(1);
  });

  it("retires one whose pull requests merged and closed, and keeps one whose all closed", async () => {
    const merged = await withWorktree("feat/b");
    await merged.h.tool("git_worktree_create", { repo: "src/api", branch: "feat/c" });
    const closedPath = join(box.root, "parent", "feat-c", "api");
    github.set(1, { state: "CLOSED", head: "feat/b" });
    github.set(2, { state: "MERGED", head: "feat/b" });
    github.set(3, { state: "CLOSED", head: "feat/c" });
    github.set(4, { state: "CLOSED", head: "feat/c" });
    await merged.h.status(1, 2, 3, 4);
    await vi.waitFor(() => expect(removals(merged.h, merged.path)).toHaveLength(1));
    await merged.h.settle();
    expect(existsSync(closedPath)).toBe(true);
    expect(removals(merged.h, closedPath)).toEqual([]);
    expect(merged.h.notes()).toHaveLength(1);
    expect(merged.h.notes()[0]![0].content).toContain("acme/api#2 merged");
  });

  it("waits for a running agent bound to it and goes when that agent ends", async () => {
    const { h, path } = await withWorktree("feat/run");
    h.spawn("agent-1", path);
    github.set(1, { state: "MERGED", head: "feat/run" });
    await h.status(1);
    await h.settle();
    expect(existsSync(path)).toBe(true);
    expect((await h.tool("git_worktree_list", {})).content[0]!.text).toContain(
      "  retire: PR #1 merged; removed once no agent bound to it is running",
    );

    h.completed("agent-1");
    await vi.waitFor(() => expect(removals(h, path)).toHaveLength(1));
    expect(existsSync(path)).toBe(false);
  });

  it("keeps a worktree with uncommitted changes, says why, and retires it once it is clean", async () => {
    const { h, path } = await withWorktree("feat/dirty");
    h.spawn("agent-1", path);
    h.completed("agent-1");
    await h.settle();
    writeFileSync(join(path, "wip.txt"), "wip");
    github.set(1, { state: "MERGED", head: "feat/dirty" });
    await h.status(1);
    await h.settle();
    expect(existsSync(join(path, "wip.txt"))).toBe(true);
    expect(h.linkState("agent-1")).toBe("merged; kept: uncommitted changes");
    expect((await h.tool("git_worktree_list", {})).content[0]!.text).toContain(
      "  retire: PR #1 merged; kept: uncommitted changes",
    );
    expect(h.notes()).toEqual([]);

    rmSync(join(path, "wip.txt"));
    await h.refresh();
    await vi.waitFor(() => expect(removals(h, path)).toHaveLength(1));
    expect(existsSync(path)).toBe(false);
  });

  it("keeps a worktree whose only merged pull request is joined through its author", async () => {
    const parent = await start();
    await parent.tool("git_worktree_create", { repo: "src/api", branch: "feat/own" });
    const path = join(box.root, "parent", "feat-own", "api");
    parent.spawn("agent-7", path);
    const child = await start({ sessionId: "agent-7-s1" });
    github.set(5, { state: "MERGED", head: "feat/elsewhere" });
    await child.fire("tool_result", {
      toolName: "bash",
      toolCallId: "call-create",
      input: { command: "gh pr create --fill --head feat/elsewhere" },
      content: [{ type: "text", text: `${PR}/5` }],
      isError: false,
    });
    parent.completed("agent-7");
    await parent.status(5);
    await parent.settle();
    const listed = (await parent.tool("git_worktree_list", {})).content[0]!.text;
    expect(listed).toContain("  pr acme/api#5 — merged");
    expect(listed).not.toContain("retire:");
    expect(existsSync(path)).toBe(true);
  });

  it("does nothing with retireMergedWorktrees off", async () => {
    const { h, path } = await withWorktree("feat/off", { retireMergedWorktrees: false });
    github.set(1, { state: "MERGED", head: "feat/off" });
    await h.status(1);
    await h.refresh();
    await h.settle();
    expect(existsSync(path)).toBe(true);
    expect(removals(h, path)).toEqual([]);
    expect((await h.tool("git_worktree_list", {})).content[0]!.text).not.toContain("retire:");
    expect(h.notes()).toEqual([]);
  });

  it("removes a worktree that merged before a reload on the next session start", async () => {
    const { h, path } = await withWorktree("feat/reload");
    // Still running when the session goes away, so it is not removed before the reload.
    h.spawn("agent-1", path);
    github.set(1, { state: "MERGED", head: "feat/reload" });
    await h.status(1);
    await h.settle();
    await h.fire("session_shutdown");
    expect(existsSync(path)).toBe(true);

    const again = await start({ entries: [...h.entries] });
    await vi.waitFor(() => expect(removals(again, path)).toHaveLength(1));
    expect(existsSync(path)).toBe(false);
    expect(again.notes()).toHaveLength(1);
  });

  it("removes it once when two triggers race", async () => {
    const { h, path } = await withWorktree("feat/race");
    h.spawn("agent-1", path);
    github.set(1, { state: "MERGED", head: "feat/race" });
    await h.status(1);
    await h.settle();
    // The agent ending, a refresh and another read all ask at once.
    h.completed("agent-1");
    await Promise.all([h.refresh(), h.status(1), h.tool("git_worktree_list", {})]);
    await vi.waitFor(() => expect(removals(h, path)).toHaveLength(1));
    await h.settle();
    expect(removals(h, path)).toHaveLength(1);
    expect(h.notes()).toHaveLength(1);
  });

  it("drops a removal whose session shuts down while git answers, without an unhandled error", async () => {
    const { h, path } = await withWorktree("feat/gone");
    github.set(1, { state: "MERGED", head: "feat/gone" });
    await h.status(1);
    await h.fire("session_shutdown");
    await h.settle();
    // Whether git got there first or not, nothing was written after the shutdown.
    expect(h.notes()).toEqual([]);
    expect(existsSync(path) || removals(h, path).length === 0).toBe(true);
  });
});
