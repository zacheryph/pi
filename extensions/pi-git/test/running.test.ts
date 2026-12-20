import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fakePi, resetSessionTree } from "#test-helpers";
import piGit, { type WorktreeRuns } from "#src/index";
import { listenForRuns, runningAgents } from "#src/running";
import { sandbox, type Sandbox } from "#test/support/repos";

let box: Sandbox;
beforeEach(() => {
  box = sandbox(onTestFinished);
});
afterEach(resetSessionTree);

/** One pi-git session; `runs` is what step 12's retirement will ask. */
function harness(entries: unknown[] = [], sessionId = "parent") {
  const fake = fakePi({
    appendEntry: vi.fn((customType: string, data: unknown) =>
      entries.push({ type: "custom", customType, data }),
    ),
  });
  let runs: WorktreeRuns | undefined;
  piGit(fake.api, {
    loadConfig: () => ({
      worktreeRoot: box.root,
      trackReferenced: true,
      watchIntervalSeconds: 60,
      maxWatches: 10,
      retireMergedWorktrees: true,
    }),
    retry: { sleep: async () => undefined },
    onWorktreeRuns: (handed) => {
      runs = handed;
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
  const ended: string[] = [];
  runs!.onEnd((agentId) => ended.push(agentId));
  const emit = (channel: string, data: object) => fake.pi.events.emit(channel, data);
  /** What pi-subagent announces on the spawning session's bus, in the order it does. */
  const subagent = {
    spawn(agentId: string, cwd: string, sessionId = `${agentId}-s1`) {
      emit("subagent:created", { id: agentId });
      emit("subagent:started", { id: agentId });
      emit("subagent:session:created", { sessionId, parentSessionId: "parent", agentId, cwd });
    },
    completed: (agentId: string) =>
      emit("subagent:completed", { id: agentId, status: "completed" }),
    failed: (agentId: string) => emit("subagent:failed", { id: agentId, status: "error" }),
    waiting: (agentId: string) => emit("subagent:waiting", { id: agentId, reason: "job" }),
    queued: (agentId: string) => emit("subagent:queued", { id: agentId }),
    resuming: (agentId: string) => emit("subagent:resuming", { id: agentId }),
    resumed: (agentId: string) => emit("subagent:resumed", { id: agentId, status: "completed" }),
    sessionCreated: (agentId: string, sessionId: string, cwd: string) =>
      emit("subagent:session:created", { sessionId, parentSessionId: "parent", agentId, cwd }),
    disposed: (agentId: string, sessionId: string, kept = false) =>
      emit("subagent:session:disposed", { sessionId, agentId, ...(kept ? { kept: true } : {}) }),
  };
  return {
    entries,
    runs: runs!,
    ended,
    subagent,
    fire: (event: string, data: object = {}) => fake.emit(event, data, ctx),
    tool: (name: string, params: Record<string, unknown>) => fake.runTool(name, params, ctx),
  };
}

const start = async (entries?: unknown[], sessionId?: string) => {
  const h = harness(entries, sessionId);
  await h.fire("session_start", { reason: "startup" });
  return h;
};

/** A started session with one worktree on `branch`, returning its path. */
const withWorktree = async (branch = "fix") => {
  const h = await start();
  await h.tool("git_worktree_create", { repo: "src/api", branch });
  return { h, path: join(box.root, "parent", branch, "api") };
};

describe("agents running in a worktree", () => {
  it("counts a first run from its start until it completes", async () => {
    const { h, path } = await withWorktree();
    expect(h.runs.runningIn(path)).toEqual([]);

    h.subagent.spawn("agent-1", path);
    expect(h.runs.runningIn(path)).toEqual(["agent-1"]);

    h.subagent.completed("agent-1");
    expect(h.runs.runningIn(path)).toEqual([]);
    expect(h.ended).toEqual(["agent-1"]);
  });

  it("ends a run that fails", async () => {
    const { h, path } = await withWorktree();
    h.subagent.spawn("agent-1", path);

    h.subagent.failed("agent-1");
    expect(h.runs.runningIn(path)).toEqual([]);
    expect(h.ended).toEqual(["agent-1"]);
  });

  it("keeps an agent idle on open work running until it reports", async () => {
    const { h, path } = await withWorktree();
    h.subagent.spawn("agent-1", path);

    h.subagent.waiting("agent-1");
    expect(h.runs.runningIn(path)).toEqual(["agent-1"]);

    h.subagent.completed("agent-1");
    expect(h.runs.runningIn(path)).toEqual([]);
  });

  it("counts a subagent_send to a live idle agent, which opens no session, until it reports", async () => {
    const { h, path } = await withWorktree();
    h.subagent.spawn("agent-1", path);
    h.subagent.completed("agent-1");

    h.subagent.resuming("agent-1");
    expect(h.runs.runningIn(path)).toEqual(["agent-1"]);

    // A resumed run reports on its own channel, not on subagent:completed.
    h.subagent.resumed("agent-1");
    expect(h.runs.runningIn(path)).toEqual([]);
    expect(h.ended).toEqual(["agent-1", "agent-1"]);
  });

  it("counts a resume that waits for a slot from the moment it is queued", async () => {
    const { h, path } = await withWorktree();
    h.subagent.spawn("agent-1", path);
    h.subagent.completed("agent-1");

    h.subagent.queued("agent-1");
    expect(h.runs.runningIn(path)).toEqual(["agent-1"]);
    h.subagent.resuming("agent-1");
    h.subagent.resumed("agent-1");
    expect(h.runs.runningIn(path)).toEqual([]);
  });

  it("counts a resume of a released agent, and is not ended by the old session's teardown", async () => {
    const { h, path } = await withWorktree();
    h.subagent.spawn("agent-1", path);
    h.subagent.completed("agent-1");

    // The resume starts while the retention release of the first session is still finishing:
    // its disposal lands after the run began, then the transcript is reopened, under the same id.
    h.subagent.resuming("agent-1");
    h.subagent.disposed("agent-1", "agent-1-s1");
    expect(h.runs.runningIn(path)).toEqual(["agent-1"]);
    h.subagent.sessionCreated("agent-1", "agent-1-s1", path);
    expect(h.runs.runningIn(path)).toEqual(["agent-1"]);
    expect(h.ended).toEqual(["agent-1"]);

    h.subagent.resumed("agent-1");
    expect(h.runs.runningIn(path)).toEqual([]);
  });

  it("ends a run whose own session is disposed, once", async () => {
    const { h, path } = await withWorktree();
    // The session failed to initialize: it is disposed, then the run reports its failure.
    h.subagent.spawn("agent-1", path);
    h.subagent.disposed("agent-1", "agent-1-s1");
    expect(h.runs.runningIn(path)).toEqual([]);
    h.subagent.failed("agent-1");
    expect(h.ended).toEqual(["agent-1"]);
  });

  it("drops the agents whose sessions go with the spawning session, telling no listener", async () => {
    const { h, path } = await withWorktree();
    h.subagent.spawn("agent-1", path);
    h.subagent.spawn("agent-2", path);
    expect(h.runs.runningIn(path)).toEqual(["agent-1", "agent-2"]);

    h.subagent.disposed("agent-1", "agent-1-s1", true);
    expect(h.runs.runningIn(path)).toEqual(["agent-2"]);
    await h.fire("session_shutdown");
    expect(h.runs.runningIn(path)).toEqual([]);
    expect(h.ended).toEqual([]);
  });

  it("starts empty after a reload but for the agents pi-subagent reopens", async () => {
    const { h, path } = await withWorktree();
    for (const agentId of ["agent-1", "agent-2", "agent-3"]) h.subagent.spawn(agentId, path);
    h.subagent.waiting("agent-2");
    for (const agentId of ["agent-1", "agent-2", "agent-3"])
      h.subagent.disposed(agentId, `${agentId}-s1`, true);
    await h.fire("session_shutdown");

    const reloaded = harness([...h.entries]);
    // pi-subagent's session_start, ahead of pi-git's in the bundle, reopens the agents that were
    // waiting on work or cut short, from their transcripts and without a run. agent-2 still
    // holds work; agent-3 holds none, so its session is released at once.
    reloaded.subagent.sessionCreated("agent-2", "agent-2-s1", path);
    reloaded.subagent.sessionCreated("agent-3", "agent-3-s1", path);
    reloaded.subagent.disposed("agent-3", "agent-3-s1");
    await reloaded.fire("session_start", { reason: "reload" });
    expect(reloaded.runs.runningIn(path)).toEqual(["agent-2"]);

    // Its work done, it reports; agent-1 never came back.
    reloaded.subagent.completed("agent-2");
    expect(reloaded.runs.runningIn(path)).toEqual([]);
  });

  it("forgets every run when the session ends, before the next one starts", async () => {
    const { h, path } = await withWorktree();
    h.subagent.spawn("agent-1", path);
    await h.fire("session_shutdown");
    await h.fire("session_start", { reason: "resume" });
    expect(h.runs.runningIn(path)).toEqual([]);
  });

  it("shows an agent bound to two worktrees as running in both", async () => {
    const h = await start();
    await h.tool("git_worktree_create", { repo: "src/api", branch: "pair" });
    await h.tool("git_worktree_create", { repo: "src/web", branch: "pair" });
    const api = join(box.root, "parent", "pair", "api");
    const web = join(box.root, "parent", "pair", "web");
    // The branch directory holds both: an agent there is bound to each.
    h.subagent.spawn("agent-1", join(box.root, "parent", "pair"));
    h.subagent.spawn("agent-2", api);

    expect(h.runs.runningIn(api)).toEqual(["agent-1", "agent-2"]);
    expect(h.runs.runningIn(web)).toEqual(["agent-1"]);
    h.subagent.completed("agent-1");
    expect(h.runs.runningIn(api)).toEqual(["agent-2"]);
    expect(h.runs.runningIn(web)).toEqual([]);
  });

  it("ignores an agent bound to no worktree", async () => {
    const { h, path } = await withWorktree();
    h.subagent.spawn("agent-elsewhere", box.dir);

    expect(h.runs.runningIn(path)).toEqual([]);
    expect(h.runs.runningIn(box.dir)).toEqual([]);
  });

  it("counts the subagent that created a worktree while its run lasts", async () => {
    const parent = await start();
    parent.subagent.spawn("agent-7", box.dir, "child");
    const child = await start([], "child");
    await child.tool("git_worktree_create", { repo: "src/api", branch: "child-work" });
    const path = join(box.root, "parent", "child-work", "api");
    // The child's worktree reaches the parent's ledger with agent-7 as its creator: the agent
    // works in it through tool arguments, never with it as its cwd.
    expect(parent.entries).toContainEqual(
      expect.objectContaining({
        data: expect.objectContaining({ path, createdBy: "agent-7", agents: [] }),
      }),
    );
    expect(parent.runs.runningIn(path)).toEqual(["agent-7"]);

    parent.subagent.completed("agent-7");
    expect(parent.runs.runningIn(path)).toEqual([]);
  });
});

describe("runningAgents", () => {
  it("reads agent ids off pi-subagent's events and ignores payloads without one", () => {
    const listeners = new Map<string, Array<(data: unknown) => void>>();
    const bus = {
      on: (channel: string, handler: (data: unknown) => void) => {
        listeners.set(channel, [...(listeners.get(channel) ?? []), handler]);
      },
    };
    const emit = (channel: string, data: unknown) => {
      for (const handler of listeners.get(channel) ?? []) handler(data);
    };
    const running = runningAgents();
    listenForRuns(bus, running);

    emit("subagent:started", undefined);
    emit("subagent:started", { id: "" });
    emit("subagent:session:created", { agentId: "a" });
    expect(running.running(["a", ""])).toEqual([]);

    emit("subagent:started", { id: "a" });
    emit("subagent:resuming", { id: "b" });
    expect(running.running(["b", "a", "b", "c"])).toEqual(["b", "a"]);
    emit("subagent:resumed", { id: "b" });
    expect(running.isRunning("b")).toBe(false);
  });

  it("stops telling a listener once it unsubscribes", () => {
    const running = runningAgents();
    const ended: string[] = [];
    const unsubscribe = running.onEnd((agentId) => ended.push(agentId));
    running.start("a");
    running.end("a");
    unsubscribe();
    running.start("b");
    running.end("b");
    running.end("never-started");
    expect(ended).toEqual(["a"]);
  });
});
