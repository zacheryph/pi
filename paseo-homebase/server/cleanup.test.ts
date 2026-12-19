import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createCleanup, GRACE_MS } from "./cleanup.ts";
import type { Daemon } from "./daemon.ts";
import { fixture } from "./test-repository.ts";

let directory: string;
let repository: ReturnType<typeof fixture>;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "homebase-"));
  repository = fixture(directory);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(directory, { recursive: true, force: true });
});

const page = <Entry>(entries: Entry[], nextCursor: string | null = null) => ({
  entries,
  pageInfo: { nextCursor },
});

/** A workspace `w1` whose only agent has this session file; nothing else is open. */
function setup(sessionFile: string, options: { enabled?: boolean; cwds?: string[] } = {}) {
  const agent = (cwd: string, data?: object) => ({
    agent: {
      cwd,
      persistence: data ? { metadata: { pluginProviderPersistence: { data } } } : null,
    },
  });
  const daemon = {
    fetchAgents: vi.fn<Daemon["fetchAgents"]>(async ({ filter, page: { cursor } }) => {
      if (!filter) return page((options.cwds ?? []).map((cwd) => agent(cwd)));
      // The agent with the session is on the second page.
      return cursor ? page([agent("/project", { sessionFile })]) : page([agent("/project")], "2");
    }),
    fetchWorkspaces: vi.fn<Daemon["fetchWorkspaces"]>(async () =>
      page([{ workspaceDirectory: "/project" }]),
    ),
    fetchWorkspace: vi.fn<Daemon["fetchWorkspace"]>(async () => null),
  };
  const cleanup = createCleanup({
    withDaemon: (work) => work(daemon as unknown as Daemon),
    enabled: async () => options.enabled ?? true,
    run: repository.exec,
  });
  return { daemon, cleanup };
}

const pass = () => vi.advanceTimersByTimeAsync(GRACE_MS);

it("removes the merged and clean worktrees once Undo has passed", async () => {
  const { worktree, merged, session } = repository;
  const done = worktree("done");
  const work = worktree("work");
  merged("done", done.head);
  const { cleanup } = setup(session([done, work]));
  expect(await cleanup.archived("w1")).toEqual({ removes: 1, keeps: 1, reasons: ["not merged"] });
  await vi.advanceTimersByTimeAsync(GRACE_MS - 1);
  expect(existsSync(done.path)).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  await vi.waitFor(() => expect(existsSync(done.path)).toBe(false));
  expect(existsSync(work.path)).toBe(true);
});

it("removes nothing when the workspace is open again", async () => {
  const { worktree, merged, session } = repository;
  const done = worktree("done");
  merged("done", done.head);
  const { daemon, cleanup } = setup(session([done]));
  await cleanup.archived("w1");
  daemon.fetchWorkspace.mockResolvedValue({ id: "w1" });
  daemon.fetchAgents.mockClear();
  await pass();
  await vi.waitFor(() => expect(daemon.fetchWorkspace).toHaveBeenCalled());
  expect(daemon.fetchAgents).not.toHaveBeenCalled();
  expect(existsSync(done.path)).toBe(true);
});

it("judges again before removing", async () => {
  const { worktree, merged, session } = repository;
  const changed = worktree("changed");
  const done = worktree("done");
  merged("changed", changed.head);
  merged("done", done.head);
  const { cleanup } = setup(session([changed, done]));
  expect(await cleanup.archived("w1")).toMatchObject({ removes: 2 });
  writeFileSync(join(changed.path, "notes.txt"), "keep me");
  await pass();
  await vi.waitFor(() => expect(existsSync(done.path)).toBe(false));
  expect(existsSync(changed.path)).toBe(true);
});

it("keeps a worktree another open agent works in", async () => {
  const { worktree, merged, session } = repository;
  const done = worktree("done");
  merged("done", done.head);
  const { cleanup } = setup(session([done]), { cwds: [join(done.path, "src")] });
  expect(await cleanup.archived("w1")).toEqual({ removes: 0, keeps: 1, reasons: ["in use"] });
});

it("removes nothing when that is turned off", async () => {
  const { worktree, merged, session } = repository;
  const done = worktree("done");
  merged("done", done.head);
  const { daemon, cleanup } = setup(session([done]), { enabled: false });
  expect(await cleanup.archived("w1")).toEqual({ removes: 0, keeps: 1, reasons: [] });
  await pass();
  expect(daemon.fetchWorkspace).not.toHaveBeenCalled();
  expect(existsSync(done.path)).toBe(true);
});

it("answers the sidebar with the plan already made, and waits anew after another archive", async () => {
  const { session } = repository;
  const { daemon, cleanup } = setup(session([]));
  const first = cleanup.archived("w1");
  expect(cleanup.planFor("w1")).toBe(first);
  await first;
  await vi.advanceTimersByTimeAsync(GRACE_MS - 1);
  await cleanup.archived("w1");
  await vi.advanceTimersByTimeAsync(GRACE_MS - 1);
  expect(daemon.fetchWorkspace).not.toHaveBeenCalled();
  cleanup.dispose();
  await pass();
  expect(daemon.fetchWorkspace).not.toHaveBeenCalled();
});
