import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  archiveList,
  archiveUndo,
  homebaseGet,
  homebaseSetUp,
  hostGet,
  projectCreate,
  workspaceCreate,
} from "../shared/rpc.ts";
import type { Daemon } from "./daemon.ts";
import { serve } from "./serve.ts";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workspaces-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

function host(overrides: Partial<Daemon> = {}) {
  const daemon: Daemon = {
    getLastServerInfoMessage: () => ({ serverId: "srv_1" }),
    listArchivedWorkspaces: async () => ({
      workspaces: [
        {
          workspaceId: "w1",
          name: "Old work",
          projectName: "Shop",
          archivedAt: "2026-01-01T00:00:00Z",
        },
      ],
      hasMore: true,
    }),
    undoWorkspaceArchive: vi.fn(async () => undefined),
    restoreWorkspace: vi.fn(async () => undefined),
    fetchAgents: async () => ({ entries: [], pageInfo: { nextCursor: null } }),
    fetchWorkspaces: async () => ({ entries: [], pageInfo: { nextCursor: null } }),
    fetchWorkspace: async () => null,
    addProject: vi.fn(async () => ({ project: { projectId: "p1" }, error: null })),
    renameProject: vi.fn(async () => undefined),
    ...overrides,
  };
  const create = vi.fn(async () => ({ id: "w2" }));
  const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
  const server = {
    registerSettings: () => ({
      read: async () => ({
        status: "ready",
        values: { sort: "attention", homebase: join(root, "base"), cleanUp: true },
      }),
    }),
    addHook: () => () => undefined,
    handle: ({ name }: { name: string }, handler: (input: unknown, context: unknown) => unknown) =>
      void handlers.set(name, handler),
  };
  serve(server as never, (work) => work(daemon));
  const call = async ({ name }: { name: string }, input: unknown = {}) =>
    handlers.get(name)!(input, { paseo: { workspaces: { create } } });
  return { daemon, create, call };
}

it("lists and brings back archived workspaces on its own host", async () => {
  const { daemon, call } = host();
  expect(await call(hostGet)).toEqual({ hostId: "srv_1" });
  expect(await call(archiveList)).toEqual({
    workspaces: [
      { id: "w1", title: "Old work", project: "Shop", archivedAt: "2026-01-01T00:00:00Z" },
    ],
    more: true,
  });
  expect(await call(archiveUndo, { workspaceId: "w1" })).toEqual({});
  expect(daemon.undoWorkspaceArchive).toHaveBeenCalledWith("w1");
});

it("opens a workspace in a project, which Paseo knows by the project's name", async () => {
  const { daemon, create, call } = host();
  await call(homebaseSetUp);
  await call(projectCreate, { name: "Store front", purpose: "The shop." });
  expect(await call(homebaseGet)).toMatchObject({
    ready: true,
    projects: [{ slug: "store-front" }],
  });
  const path = join(root, "base", "projects", "store-front");
  expect(await call(workspaceCreate, { slug: "store-front" })).toEqual({ workspaceId: "w2" });
  expect(daemon.addProject).toHaveBeenCalledWith(path);
  expect(daemon.renameProject).toHaveBeenCalledWith("p1", "Store front");
  expect(create).toHaveBeenCalledWith({ source: { kind: "directory", path, projectId: "p1" } });
});

it("keeps a name the user gave the project in Paseo", async () => {
  const { daemon, call } = host({
    addProject: async () => ({
      project: { projectId: "p1", projectCustomName: "Mine" },
      error: null,
    }),
  });
  await call(homebaseSetUp);
  await call(workspaceCreate, { slug: null });
  expect(daemon.renameProject).not.toHaveBeenCalled();
});

it("opens nothing when Paseo refuses the project", async () => {
  const { create, call } = host({ addProject: async () => ({ project: null, error: "denied" }) });
  await call(homebaseSetUp);
  await expect(call(workspaceCreate, { slug: null })).rejects.toThrow("denied");
  expect(create).not.toHaveBeenCalled();
});
