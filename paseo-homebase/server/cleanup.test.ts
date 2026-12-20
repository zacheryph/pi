import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { agentCounts } from "../client/model.ts";
import { createCleanup, goneFromDisk, GRACE_MS } from "./cleanup.ts";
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

const COUNTED = {
  "counts.git": { version: 1, source: "personal-pi", counts: { worktrees: 2, prs: 1 } },
};

/** A workspace `w1` with one agent on another provider and one, `pi`, with this session file. */
function setup(sessionFile: string) {
  const daemon = {
    fetchAgents: vi.fn<Daemon["fetchAgents"]>(async ({ page: { cursor } }) =>
      // The agent with the session is on the second page.
      cursor
        ? {
            entries: [
              {
                agent: {
                  id: "pi",
                  metadata: COUNTED,
                  persistence: {
                    metadata: { pluginProviderPersistence: { data: { sessionFile } } },
                  },
                },
              },
            ],
            pageInfo: { nextCursor: null },
          }
        : {
            entries: [{ agent: { id: "other", persistence: null } }],
            pageInfo: { nextCursor: "2" },
          },
    ),
    fetchWorkspace: vi.fn<Daemon["fetchWorkspace"]>(async () => null),
    setAgentMetadata: vi.fn<Daemon["setAgentMetadata"]>(async () => ({})),
  };
  const cleanup = createCleanup({
    withDaemon: (work) => work(daemon as unknown as Daemon),
    gh: repository.gh,
  });
  return { daemon, cleanup };
}

const pass = () => vi.advanceTimersByTimeAsync(GRACE_MS);

it("removes the merged and clean worktrees once Undo has passed, and counts them as gone", async () => {
  const { worktree, merged, session } = repository;
  const done = worktree("done");
  const work = worktree("work");
  const { daemon, cleanup } = setup(session([done, work, merged(1, "done")]));
  cleanup.archived("w1");
  expect(await cleanup.planFor("w1")).toEqual({ removes: 1, keeps: 1, reasons: ["not merged"] });
  await vi.advanceTimersByTimeAsync(GRACE_MS - 1);
  expect(existsSync(done.path)).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  await vi.waitFor(() => expect(daemon.setAgentMetadata).toHaveBeenCalledOnce());
  expect(existsSync(done.path)).toBe(false);
  expect(existsSync(work.path)).toBe(true);

  const [agent, patch] = daemon.setAgentMetadata.mock.calls[0]!;
  expect(agent).toBe("pi");
  const badge = (metadata: object) =>
    agentCounts({
      status: "closed",
      backgroundWork: { count: 0 },
      metadata: metadata as never,
    }).worktrees;
  expect([badge(COUNTED), badge({ ...COUNTED, ...patch })]).toEqual([2, 1]);
});

it("adds to the worktrees already missing, and leaves an agent without counts alone", () => {
  const entry = { version: 1, counts: { worktrees: 3, missing: 1 } };
  expect(goneFromDisk({ "counts.git": entry }, 2)).toEqual({
    "counts.git": { version: 1, counts: { worktrees: 3, missing: 3 } },
  });
  expect(goneFromDisk({}, 1)).toBeUndefined();
});

it("removes nothing when the workspace is open again", async () => {
  const { worktree, merged, session } = repository;
  const done = worktree("done");
  const { daemon, cleanup } = setup(session([done, merged(1, "done")]));
  cleanup.archived("w1");
  await cleanup.planFor("w1");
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
  const records = [changed, done, merged(1, "changed"), merged(2, "done")];
  const { cleanup } = setup(session(records));
  cleanup.archived("w1");
  expect(await cleanup.planFor("w1")).toMatchObject({ removes: 2 });
  writeFileSync(join(changed.path, "notes.txt"), "keep me");
  await pass();
  await vi.waitFor(() => expect(existsSync(done.path)).toBe(false));
  expect(existsSync(changed.path)).toBe(true);
});

it("only reads when asked for a plan", async () => {
  const { worktree, merged, session } = repository;
  const done = worktree("done");
  const { daemon, cleanup } = setup(session([done, merged(1, "done")]));
  expect(await cleanup.planFor("w1")).toMatchObject({ removes: 1 });
  expect(vi.getTimerCount()).toBe(0);
  expect(daemon.setAgentMetadata).not.toHaveBeenCalled();
  expect(existsSync(done.path)).toBe(true);
});

it("gives the plan made when it was archived, and waits anew after another archive", async () => {
  const { daemon, cleanup } = setup(repository.session([]));
  cleanup.archived("w1");
  expect(cleanup.planFor("w1")).toBe(cleanup.planFor("w1"));
  await cleanup.planFor("w1");
  await vi.advanceTimersByTimeAsync(GRACE_MS - 1);
  cleanup.archived("w1");
  await vi.advanceTimersByTimeAsync(GRACE_MS - 1);
  expect(daemon.fetchWorkspace).not.toHaveBeenCalled();
  cleanup.dispose();
  await pass();
  expect(daemon.fetchWorkspace).not.toHaveBeenCalled();
});
