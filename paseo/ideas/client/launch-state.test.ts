import { describe, expect, it, vi } from "vitest";
import type { IdeaDetail } from "../shared/rpc.ts";
import { ClientOperationError } from "./draft.ts";
import { createLaunch, type LaunchApi } from "./launch-state.ts";

const initial = (): IdeaDetail => ({
  id: "a0b7c955-a812-4c41-9aa5-3233757bd6ed",
  text: "Original idea",
  placement: { projectId: "project", workspaceId: "workspace" },
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
  draftRevision: 0,
  launch: null,
  draft: {
    prompt: "Original idea",
    title: "",
    workspaceId: "workspace",
    provider: "other",
    model: "vendor/model",
    modeId: null,
    thinkingOptionId: null,
    options: {},
    revision: 0,
    updatedAt: 1,
  },
});
function fixture(overrides: Partial<LaunchApi> = {}) {
  let server = initial();
  const api: LaunchApi = {
    getDraft: async () => server.draft,
    saveDraft: vi.fn(async (value, revision) => {
      expect(revision).toBe(server.draft.revision);
      server = {
        ...server,
        updatedAt: server.updatedAt + 1,
        draft: { ...value, revision: revision + 1, updatedAt: 2 },
      };
      return server.draft;
    }),
    detail: async () => server,
    refresh: async () => server,
    launch: vi.fn(async (revision) => {
      expect(revision).toBe(server.draft.revision);
      server = {
        ...server,
        updatedAt: server.updatedAt + 1,
        launch: {
          workspaceId: "workspace",
          agentId: "725f9a6c-ecf9-4e72-b4f6-bbd317d86cc4",
          status: "started",
          error: null,
        },
      };
      return server;
    }),
    recover: vi.fn(async () => server),
    watch: () => Object.assign(() => {}, { ready: Promise.resolve() }),
    ...overrides,
  };
  const controller = createLaunch(api);
  const ready = async () => {
    controller.start();
    await controller.draft.load();
    await controller.refresh();
  };
  return { controller, api, ready, server: () => server };
}
describe("launch form server ownership", () => {
  it("never launches during loading or edits; flushes saved revision before one submit", async () => {
    const f = fixture();
    await f.ready();
    f.controller.draft.change({
      ...f.controller.draft.get().value!,
      prompt: "Edited prompt",
      title: "Edited title",
    });
    expect(f.api.launch).not.toHaveBeenCalled();
    const first = f.controller.submit();
    const duplicate = f.controller.submit();
    expect(await duplicate).toBeNull();
    expect((await first)?.launch?.status).toBe("started");
    expect(f.api.saveDraft).toHaveBeenCalledTimes(1);
    expect(f.api.launch).toHaveBeenCalledExactlyOnceWith(1);
    expect(f.server().draft.prompt).toBe("Edited prompt");
    expect(await f.controller.submit()).toBeNull();
    f.controller.dispose();
  });
  it("retains failed saves and never calls launch with an unacknowledged draft", async () => {
    const f = fixture({
      saveDraft: vi.fn(async () => {
        throw Error("offline");
      }),
    });
    await f.ready();
    f.controller.draft.change({ ...f.controller.draft.get().value!, prompt: "Keep my edits" });
    expect(await f.controller.submit()).toBeNull();
    expect(f.api.launch).not.toHaveBeenCalled();
    expect(f.controller.draft.get()).toMatchObject({
      value: { prompt: "Keep my edits" },
      dirty: true,
      status: "error",
    });
    f.controller.dispose();
  });
  it("locks an ambiguous response until a fresh read confirms the saved identity", async () => {
    let offline = true;
    const server = {
      ...initial(),
      updatedAt: 2,
      launch: {
        workspaceId: "workspace",
        agentId: "725f9a6c-ecf9-4e72-b4f6-bbd317d86cc4",
        status: "uncertain" as const,
        error: "Lost reply",
      },
    };
    const f = fixture({
      launch: vi.fn(async () => {
        throw Error("Connection lost");
      }),
      refresh: async () => {
        if (offline) throw Error("offline");
        return server;
      },
    });
    f.controller.start();
    await f.controller.draft.load();
    await vi.waitFor(() => expect(f.controller.get().idea).not.toBeNull());
    expect(await f.controller.submit()).toBeNull();
    expect(f.controller.get()).toMatchObject({ checking: true, busy: false });
    expect(await f.controller.submit()).toBeNull();
    offline = false;
    expect(await f.controller.refresh()).toBe(true);
    expect(f.controller.get()).toMatchObject({
      checking: false,
      idea: { launch: { agentId: server.launch.agentId } },
    });
    expect(await f.controller.submit()).toBeNull();
    expect(f.api.launch).toHaveBeenCalledTimes(1);
    f.controller.dispose();
  });
  it("preserves a revision conflict for explicit reload/reapply, without another launch", async () => {
    const f = fixture({
      launch: vi.fn(async () => {
        throw new ClientOperationError("conflict", "Changed on another device");
      }),
    });
    await f.ready();
    expect(await f.controller.submit()).toBeNull();
    expect(f.controller.draft.get()).toMatchObject({
      value: { prompt: "Original idea" },
      dirty: true,
      status: "conflict",
    });
    expect(f.controller.get().checking).toBe(false);
    expect(await f.controller.submit()).toBeNull();
    expect(f.api.launch).toHaveBeenCalledTimes(1);
    f.controller.dispose();
  });
});

it("shares one watch across mounted host screens until every consumer stops", async () => {
  const stop = vi.fn();
  const watch = vi.fn(() => Object.assign(stop, { ready: Promise.resolve() }));
  const f = fixture({ watch });
  f.controller.start();
  f.controller.start();
  await f.controller.draft.load();
  expect(watch).toHaveBeenCalledTimes(1);
  f.controller.stop();
  expect(stop).not.toHaveBeenCalled();
  f.controller.stop();
  expect(stop).toHaveBeenCalledTimes(1);
  f.controller.dispose();
});
