import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import { STALE_LAUNCH_MS, type Idea, type ProjectChoice } from "../contract.ts";
import { createPlugin } from "../server.ts";

const PROJECTS = [
  { id: "proj_personal", name: "Personal", kind: "personal" },
  { id: "proj_pi", name: "pi", kind: "standard" },
  { id: "proj_homelab", name: "Homelab", kind: "standard" },
];

const hosts: Array<{ dispose(): Promise<void> }> = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.dispose();
});

interface FakeThread {
  id: string;
  originPluginId: string | null;
  metadata: Record<string, unknown>;
  archivedAt: number | null;
  /** The project it was started in; pi when a test leaves it out. */
  projectId?: string;
}

/**
 * bb's thread API as the plugin sees it. `spawnFails` makes the next spawn throw
 * before bb creates the thread ("before") or after ("after", a lost response).
 */
function fakeThreads() {
  const threads: FakeThread[] = [];
  const state = {
    threads,
    spawnFails: null as null | "before" | "after",
    listFails: false,
    spawns: 0,
    /** Resolves the next spawn's response when set, to hold it in flight. */
    gate: null as Promise<void> | null,
  };
  const api = {
    spawn: async (args: { projectId: string; pluginMetadata?: Record<string, unknown> }) => {
      state.spawns++;
      if (state.gate) await state.gate;
      const failure = state.spawnFails;
      state.spawnFails = null;
      if (failure === "before") throw new Error("bb refused the thread");
      const thread = {
        id: `thr_${threads.length + 1}`,
        originPluginId: "ideas",
        metadata: args.pluginMetadata ?? {},
        archivedAt: null,
        projectId: args.projectId,
      };
      threads.push(thread);
      if (failure === "after") throw new Error("connection reset");
      return { id: thread.id, originPluginId: "ideas", projectId: args.projectId };
    },
    // Like bb: archived threads are listed only when asked for, and only then.
    list: async (args: { originPluginId?: string; archived?: boolean }) => {
      if (state.listFails) throw new Error("bb is unreachable");
      return threads
        .filter(({ originPluginId }) => originPluginId === args.originPluginId)
        .filter(({ archivedAt }) => (archivedAt !== null) === Boolean(args.archived))
        .map(({ id, originPluginId, archivedAt, projectId = "proj_pi" }) => ({
          id,
          originPluginId,
          archivedAt,
          projectId,
        }))
        .reverse();
    },
    experimental_listPluginMetadata: async ({ threadIds }: { threadIds: string[] }) => ({
      threads: threads
        .filter(({ id }) => threadIds.includes(id))
        .map(({ id, metadata }) => ({ threadId: id, metadata })),
    }),
    getPluginMetadata: async ({ threadId }: { threadId: string }) =>
      threads.find(({ id }) => id === threadId)?.metadata ?? {},
  };
  return { state, api };
}

const REQUEST = {
  projectId: "proj_pi",
  providerId: "pi",
  model: "scripted",
  reasoningLevel: "medium",
  permissionMode: "auto",
  executionInputSources: {},
  environment: { type: "project-default" },
  input: [{ type: "text", text: "Go", mentions: [] }],
};

async function setup() {
  let clock = 1_000;
  let ids = 0;
  const options = { now: () => (clock += 1), newId: () => `idea_${++ids}` };
  const threads = fakeThreads();
  const { bb, harness } = createFakePluginHost({
    pluginId: "ideas",
    sdk: { projects: { list: async () => PROJECTS }, threads: threads.api } as never,
  });
  await createPlugin(options)(bb);
  hosts.push({ dispose: () => harness.lifecycle.dispose() });
  const call = (behavior: typeof harness.behavior) => ({
    ideas: () =>
      behavior.callRpc("ideas", null) as Promise<{
        notStarted: Idea[];
        started: Idea[];
        archivedCount: number;
      }>,
    archived: (limit: number) =>
      behavior.callRpc("archived", { limit }) as Promise<{ ideas: Idea[] }>,
    archive: (ideaId: string) => behavior.callRpc("archive", { ideaId }),
    restore: (ideaId: string) => behavior.callRpc("restore", { ideaId }),
    projects: () => behavior.callRpc("projects", null) as Promise<{ projects: ProjectChoice[] }>,
    create: (text: string, projectId: string | null = null) =>
      behavior.callRpc("create", { text, projectId }) as Promise<{ idea: Idea }>,
    start: (ideaId: string, projectId = REQUEST.projectId) =>
      behavior.callRpc("start", { ideaId, request: { ...REQUEST, projectId } }) as Promise<{
        threadId: string;
      }>,
    recover: (ideaId: string) =>
      behavior.callRpc("recover", { ideaId }) as Promise<{ threadId: string | null }>,
    emitCreated: (thread: { id: string; originPluginId: string | null }) =>
      behavior.emitThreadEvent("thread.created", {
        thread: {
          ...thread,
          projectId:
            threads.state.threads.find(({ id }) => id === thread.id)?.projectId ?? "proj_pi",
        },
      } as never),
    emitThread: (event: "thread.archived" | "thread.deleted", id: string) =>
      behavior.emitThreadEvent(event, { thread: { id, originPluginId: "ideas" } } as never),
  });
  /** A bb restart or plugin reload: a new generation over the same storage. */
  const reload = async () => {
    const next = await harness.lifecycle.reload(createPlugin(options));
    hosts.push({ dispose: () => next.harness.lifecycle.dispose() });
    return call(next.harness.behavior);
  };
  const advance = (ms: number) => {
    clock += ms;
  };
  return { ...call(harness.behavior), reload, threads: threads.state, advance };
}

describe("ideas server", () => {
  it("saves trimmed ideas and lists them newest first", async () => {
    const rpc = await setup();
    await rpc.create("  Keep a searchable log of review decisions \n", "proj_pi");
    await rpc.create("Compare local backup options");
    const { notStarted: ideas } = await rpc.ideas();
    expect(ideas.map(({ text, projectId }) => ({ text, projectId }))).toEqual([
      { text: "Compare local backup options", projectId: null },
      { text: "Keep a searchable log of review decisions", projectId: "proj_pi" },
    ]);
    expect(ideas[0]!.createdAt).toBeGreaterThan(ideas[1]!.createdAt);
  });

  it("refuses a blank idea and saves nothing", async () => {
    const rpc = await setup();
    await expect(rpc.create("   \n")).rejects.toThrow();
    expect((await rpc.ideas()).notStarted).toEqual([]);
  });

  it("stores bb's personal project as no project", async () => {
    const rpc = await setup();
    const { idea } = await rpc.create("Captured on a personal thread", "proj_personal");
    expect(idea.projectId).toBeNull();
  });

  it("keeps a project bb no longer lists, so the page can say so", async () => {
    const rpc = await setup();
    const { idea } = await rpc.create("For a removed project", "proj_gone");
    expect(idea.projectId).toBe("proj_gone");
  });

  it("lists bb's projects without the personal one", async () => {
    const rpc = await setup();
    expect(await rpc.projects()).toEqual({
      projects: [
        { id: "proj_pi", name: "pi" },
        { id: "proj_homelab", name: "Homelab" },
      ],
    });
  });

  it("keeps ideas across a bb restart", async () => {
    const rpc = await setup();
    await rpc.create("Survives a restart", "proj_homelab");
    const after = await rpc.reload();
    expect((await after.ideas()).notStarted).toMatchObject([
      { id: "idea_1", text: "Survives a restart", projectId: "proj_homelab" },
    ]);
  });
});

describe("starting an idea", () => {
  it("records the thread before answering and moves the idea to Started", async () => {
    const rpc = await setup();
    const { idea } = await rpc.create("Retry budget per tenant", "proj_pi");
    expect(await rpc.start(idea.id)).toEqual({ threadId: "thr_1" });
    expect(rpc.threads.threads[0]!.metadata).toEqual({ ideaId: idea.id });
    const { notStarted, started } = await rpc.ideas();
    expect(notStarted).toEqual([]);
    expect(started).toMatchObject([
      { id: idea.id, threadId: "thr_1", starting: false, claimedAt: null },
    ]);
    expect(started[0]!.startedAt).toBeGreaterThan(idea.createdAt);
  });

  it("refuses a second start of a started idea", async () => {
    const rpc = await setup();
    const { idea } = await rpc.create("Once only");
    await rpc.start(idea.id);
    await expect(rpc.start(idea.id)).rejects.toThrow("already has a thread");
    expect(rpc.threads.spawns).toBe(1);
  });

  it("creates one thread when two submits race", async () => {
    const rpc = await setup();
    const { idea } = await rpc.create("Double submit");
    let open!: () => void;
    rpc.threads.gate = new Promise((resolve) => (open = resolve));
    const first = rpc.start(idea.id);
    await expect(rpc.start(idea.id)).rejects.toThrow("already being started");
    expect((await rpc.ideas()).notStarted).toMatchObject([{ id: idea.id, starting: true }]);
    open();
    expect(await first).toEqual({ threadId: "thr_1" });
    expect(rpc.threads.spawns).toBe(1);
  });

  it("a failed create leaves the idea in Not Started, free to start again", async () => {
    const rpc = await setup();
    const { idea } = await rpc.create("Try again later");
    rpc.threads.spawnFails = "before";
    await expect(rpc.start(idea.id)).rejects.toThrow("bb refused the thread");
    expect((await rpc.ideas()).notStarted).toMatchObject([
      { id: idea.id, starting: false, threadId: null },
    ]);
    expect(await rpc.start(idea.id)).toEqual({ threadId: "thr_1" });
  });

  it("a lost response finds the thread bb made instead of making another", async () => {
    const rpc = await setup();
    const { idea } = await rpc.create("Lost response");
    rpc.threads.spawnFails = "after";
    expect(await rpc.start(idea.id)).toEqual({ threadId: "thr_1" });
    expect((await rpc.ideas()).started).toMatchObject([{ id: idea.id, threadId: "thr_1" }]);
    expect(rpc.threads.spawns).toBe(1);
  });

  it("keeps the idea Starting when bb cannot say whether it made the thread", async () => {
    const rpc = await setup();
    const { idea } = await rpc.create("Unclear");
    rpc.threads.spawnFails = "before";
    rpc.threads.listFails = true;
    await expect(rpc.start(idea.id)).rejects.toThrow("stays Starting");
    expect((await rpc.ideas()).notStarted).toMatchObject([{ id: idea.id, starting: true }]);
    await expect(rpc.start(idea.id)).rejects.toThrow("already being started");
  });

  it("Check Again waits for a long launch, then settles it", async () => {
    const rpc = await setup();
    const { idea } = await rpc.create("Stuck");
    rpc.threads.spawnFails = "before";
    rpc.threads.listFails = true;
    await expect(rpc.start(idea.id)).rejects.toThrow();
    rpc.threads.listFails = false;
    await expect(rpc.recover(idea.id)).rejects.toThrow("still being started");
    rpc.advance(STALE_LAUNCH_MS);
    expect(await rpc.recover(idea.id)).toEqual({ threadId: null });
    expect((await rpc.ideas()).notStarted).toMatchObject([{ id: idea.id, starting: false }]);
  });

  it("thread.created records a thread this plugin started for an idea", async () => {
    const rpc = await setup();
    const { idea } = await rpc.create("From the event");
    rpc.threads.threads.push({
      id: "thr_9",
      originPluginId: "ideas",
      metadata: { ideaId: idea.id },
      archivedAt: null,
    });
    await rpc.emitCreated({ id: "thr_9", originPluginId: "ideas" });
    expect((await rpc.ideas()).started).toMatchObject([{ id: idea.id, threadId: "thr_9" }]);
  });

  it("an idea takes the project its thread was started in", async () => {
    const rpc = await setup();
    const untagged = (await rpc.create("Untagged")).idea;
    const moved = (await rpc.create("Changed in the composer", "proj_pi")).idea;
    const personal = (await rpc.create("Started with no project", "proj_pi")).idea;
    await rpc.start(untagged.id, "proj_homelab");
    await rpc.start(moved.id, "proj_homelab");
    await rpc.start(personal.id, "proj_personal");
    const { started } = await rpc.ideas();
    expect(started.map(({ id, projectId }) => ({ id, projectId }))).toEqual([
      { id: personal.id, projectId: null },
      { id: moved.id, projectId: "proj_homelab" },
      { id: untagged.id, projectId: "proj_homelab" },
    ]);
  });

  it("a thread found by recovery also sets the idea's project", async () => {
    const rpc = await setup();
    const { idea } = await rpc.create("Lost on the way");
    rpc.threads.spawnFails = "after";
    await rpc.start(idea.id, "proj_homelab");
    expect((await rpc.ideas()).started).toMatchObject([{ id: idea.id, projectId: "proj_homelab" }]);
    const viaEvent = (await rpc.create("From the event")).idea;
    rpc.threads.threads.push({
      id: "thr_9",
      originPluginId: "ideas",
      metadata: { ideaId: viaEvent.id },
      archivedAt: null,
      projectId: "proj_homelab",
    });
    await rpc.emitCreated({ id: "thr_9", originPluginId: "ideas" });
    expect((await rpc.ideas()).started).toMatchObject([
      { id: viaEvent.id, projectId: "proj_homelab" },
      { id: idea.id },
    ]);
  });

  it("thread.created ignores other plugins' threads and keeps the first thread", async () => {
    const rpc = await setup();
    const { idea } = await rpc.create("Keep the first");
    await rpc.start(idea.id);
    rpc.threads.threads.push(
      { id: "thr_other", originPluginId: "other", metadata: { ideaId: idea.id }, archivedAt: null },
      { id: "thr_late", originPluginId: "ideas", metadata: { ideaId: idea.id }, archivedAt: null },
    );
    await rpc.emitCreated({ id: "thr_other", originPluginId: "other" });
    await rpc.emitCreated({ id: "thr_late", originPluginId: "ideas" });
    expect((await rpc.ideas()).started).toMatchObject([{ id: idea.id, threadId: "thr_1" }]);
  });

  it("a reload settles launches it interrupted", async () => {
    const rpc = await setup();
    const made = (await rpc.create("bb made it")).idea;
    const lost = (await rpc.create("bb never made it")).idea;
    rpc.threads.listFails = true;
    rpc.threads.spawnFails = "after";
    await expect(rpc.start(made.id)).rejects.toThrow();
    rpc.threads.spawnFails = "before";
    await expect(rpc.start(lost.id)).rejects.toThrow();
    rpc.threads.listFails = false;

    const after = await rpc.reload();
    const { notStarted, started } = await after.ideas();
    expect(started).toMatchObject([{ id: made.id, threadId: "thr_1" }]);
    expect(notStarted).toMatchObject([{ id: lost.id, starting: false }]);
  });

  it("refuses to start an idea that does not exist", async () => {
    const rpc = await setup();
    await expect(rpc.start("idea_missing")).rejects.toThrow("no longer exists");
  });
});

describe("archiving an idea", () => {
  /** Saves and starts `count` ideas, returning them oldest first. */
  const started = async (rpc: Awaited<ReturnType<typeof setup>>, count: number) => {
    const ideas: Idea[] = [];
    for (let n = 1; n <= count; n++) {
      const { idea } = await rpc.create(`Idea ${n}`, "proj_pi");
      const { threadId } = await rpc.start(idea.id);
      ideas.push({ ...idea, threadId });
    }
    return ideas;
  };

  it("Archive moves a started idea out of Started and keeps it", async () => {
    const rpc = await setup();
    const [kept, archived] = await started(rpc, 2);
    await rpc.archive(archived!.id);
    const lists = await rpc.ideas();
    expect(lists.started.map(({ id }) => id)).toEqual([kept!.id]);
    expect(lists.archivedCount).toBe(1);
    const [stored] = (await rpc.archived(10)).ideas;
    expect(stored).toMatchObject({ id: archived!.id, threadId: archived!.threadId });
    expect(stored!.archivedAt).toEqual(expect.any(Number));
  });

  it("archives an idea that was never started, and Restore puts it back in Not Started", async () => {
    const rpc = await setup();
    const { idea } = await rpc.create("Not worth it after all");
    await rpc.archive(idea.id);
    expect(await rpc.ideas()).toMatchObject({ notStarted: [], started: [], archivedCount: 1 });
    expect((await rpc.archived(10)).ideas).toMatchObject([{ id: idea.id, threadId: null }]);
    await expect(rpc.start(idea.id)).rejects.toThrow("Restore it first");
    expect(rpc.threads.spawns).toBe(0);
    await rpc.restore(idea.id);
    expect(await rpc.ideas()).toMatchObject({ notStarted: [{ id: idea.id }], archivedCount: 0 });
    await expect(rpc.archive("idea_missing")).rejects.toThrow("no longer exists");
  });

  it("refuses to archive an idea while it is being started", async () => {
    const rpc = await setup();
    const { idea } = await rpc.create("In flight");
    let release!: () => void;
    rpc.threads.gate = new Promise((resolve) => (release = resolve));
    const starting = rpc.start(idea.id);
    await expect(rpc.archive(idea.id)).rejects.toThrow("being started");
    release();
    await starting;
    expect((await rpc.ideas()).started).toMatchObject([{ id: idea.id }]);
  });

  it("Restore brings an archived idea back to Started", async () => {
    const rpc = await setup();
    const [idea] = await started(rpc, 1);
    await rpc.archive(idea!.id);
    await rpc.restore(idea!.id);
    const lists = await rpc.ideas();
    expect(lists.started.map(({ id }) => id)).toEqual([idea!.id]);
    expect(lists.archivedCount).toBe(0);
  });

  it("archiving or deleting the thread in bb archives its idea", async () => {
    const rpc = await setup();
    const [archived, deleted, untouched] = await started(rpc, 3);
    await rpc.emitThread("thread.archived", archived!.threadId!);
    await rpc.emitThread("thread.deleted", deleted!.threadId!);
    await rpc.emitThread("thread.archived", "thr_unrelated");
    const lists = await rpc.ideas();
    expect(lists.started.map(({ id }) => id)).toEqual([untouched!.id]);
    expect(lists.archivedCount).toBe(2);
  });

  it("a reload archives ideas whose threads bb archived while it was not running", async () => {
    const rpc = await setup();
    const [archived, kept] = await started(rpc, 2);
    rpc.threads.threads.find(({ id }) => id === archived!.threadId)!.archivedAt = 5;
    const after = await rpc.reload();
    const lists = await after.ideas();
    expect(lists.started.map(({ id }) => id)).toEqual([kept!.id]);
    expect((await after.archived(10)).ideas.map(({ id }) => id)).toEqual([archived!.id]);
  });

  it("lists archived ideas last archived first, a page at a time", async () => {
    const rpc = await setup();
    const ideas = await started(rpc, 12);
    for (const idea of ideas) await rpc.archive(idea.id);
    const page = (await rpc.archived(10)).ideas.map(({ text }) => text);
    expect(page).toHaveLength(10);
    expect(page[0]).toBe("Idea 12");
    expect((await rpc.archived(20)).ideas.at(-1)!.text).toBe("Idea 1");
    expect((await rpc.ideas()).archivedCount).toBe(12);
  });
});
