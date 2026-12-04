import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginRpcContract, PluginSubscriptionContract } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as rpc from "../shared/rpc.ts";
import { openIdeasRepository, IdeasError, type IdeasRepository } from "./repository.ts";
import { serveIdeasOperations } from "./operations.ts";

type Contract = { name: string; input: z.ZodType; output?: z.ZodType; event?: z.ZodType };
type Handler = (input: never, context: never) => unknown;
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop();
});
async function repository() {
  const directory = await mkdtemp(join(tmpdir(), "paseo-ideas-rpc-"));
  const repo = await openIdeasRepository({ directory });
  cleanup.push(async () => {
    await repo.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });
  return repo;
}
function harness(ready: Promise<IdeasRepository>) {
  const handlers = new Map<string, Handler>();
  const server = {
    handle(contract: Contract, handler: Handler) {
      expect(contract.name).toMatch(/^[a-z][a-z0-9._-]*$/);
      handlers.set(contract.name, handler);
    },
  } as unknown as Pick<PluginServerContext, "handle">;
  const stop = serveIdeasOperations(server, ready);
  cleanup.push(stop);
  return {
    stop,
    async call<I extends z.ZodType, O extends z.ZodType>(
      contract: PluginRpcContract<I, O>,
      input: z.input<I>,
      paseo?: PaseoApi,
    ): Promise<z.output<O>> {
      const result = await handlers.get(contract.name)!(
        contract.input.parse(input) as never,
        { paseo } as never,
      );
      return contract.output.parse(result);
    },
    watch<I extends z.ZodType, E extends z.ZodType>(
      contract: PluginSubscriptionContract<I, E>,
      input: z.input<I>,
      push?: (event: z.output<E>) => Promise<void>,
    ) {
      const controller = new AbortController();
      const events: z.output<E>[] = [];
      const returned = handlers.get(contract.name)!(
        contract.input.parse(input) as never,
        {
          signal: controller.signal,
          push: async (event: unknown) => {
            const parsed = contract.event.parse(event);
            events.push(parsed);
            await push?.(parsed);
          },
        } as never,
      );
      expect(returned).toBeUndefined();
      cleanup.push(() => controller.abort());
      return { events, abort: () => controller.abort() };
    },
  };
}
const placement = { projectId: "prj_one", workspaceId: "wks_one" };
const last = <T>(values: T[]) => values.at(-1)!;
const value = <T>(result: { ok: true; value: T } | { ok: false; error: rpc.OperationError }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

describe("validated Ideas server operations", () => {
  it("rejects invalid ids, blank/oversized text and filesystem fields at the network boundary", () => {
    expect(() => rpc.ideasGet.input.parse({ id: "constructor" })).toThrow();
    expect(() => rpc.ideasCreate.input.parse({ text: "  " })).toThrow();
    expect(() => rpc.ideasCreate.input.parse({ text: "x".repeat(4_001) })).toThrow();
    expect(() => rpc.captureGet.input.parse({ key: "../../state" })).toThrow();
    expect(() =>
      rpc.providerChoices.input.parse({ workspaceId: "wks_one", cwd: "/client/chosen/path" }),
    ).toThrow();
    expect(() => rpc.workspacesList.input.parse({ limit: 51 })).toThrow();
    expect(() => rpc.ideasList.input.parse({ limit: 31 })).toThrow();
  });

  it("serves details, capture consumption and useful draft conflict envelopes", async () => {
    const repo = await repository();
    const api = harness(Promise.resolve(repo));
    const saved = value(
      await api.call(rpc.captureSave, {
        key: "global",
        expectedRevision: 0,
        draft: { text: "Captured", placement },
      }),
    );
    const conflict = await api.call(rpc.captureSave, {
      key: "global",
      expectedRevision: 0,
      draft: { text: "Other client", placement },
    });
    expect(conflict).toMatchObject({ ok: false, error: { code: "conflict", currentRevision: 1 } });
    const idea = value(
      await api.call(rpc.ideasCreate, {
        text: saved.text,
        placement,
        captureKey: "global",
        captureRevision: saved.revision,
      }),
    );
    expect(value(await api.call(rpc.captureGet, { key: "global" })).text).toBe("");
    expect(value(await api.call(rpc.ideasGet, { id: idea.id }))).toEqual(idea);
    const { revision: _revision, updatedAt: _updatedAt, ...draft } = idea.draft;
    const edited = value(
      await api.call(rpc.launchDraftSave, {
        id: idea.id,
        expectedRevision: 0,
        draft: { ...draft, prompt: "Edited prompt" },
      }),
    );
    expect(edited.revision).toBe(1);
    expect(
      await api.call(rpc.launchDraftSave, { id: idea.id, expectedRevision: 0, draft }),
    ).toMatchObject({ ok: false, error: { code: "conflict", currentRevision: 1 } });
    expect(value(await api.call(rpc.launchDraftGet, { id: idea.id })).prompt).toBe("Edited prompt");
    expect(
      await api.call(rpc.ideasGet, { id: "d1816684-4d09-432a-9a64-bbc914c39ae8" }),
    ).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("sends bounded summaries, counts and ten archived records per page", async () => {
    const repo = await repository();
    const api = harness(Promise.resolve(repo));
    const archived = await Promise.all(
      Array.from({ length: 13 }, (_, i) => repo.createIdea({ text: `Archived ${i}` })),
    );
    await Promise.all(archived.map(({ id }) => repo.archiveIdea(id)));
    const active = await repo.createIdea({ text: "Active" });
    const { revision: _revision, updatedAt: _updatedAt, ...draft } = active.draft;
    await repo.saveLaunchDraft(active.id, 0, { ...draft, prompt: "x".repeat(100_000) });
    const page = value(await api.call(rpc.ideasList, { state: "archived", limit: 30 }));
    expect(page.ideas).toHaveLength(10);
    expect(page.counts).toEqual({ archived: 13, notStarted: 1, started: 0 });
    expect(
      value(await api.call(rpc.ideasList, { state: "archived", cursor: page.nextCursor })).ideas,
    ).toHaveLength(3);
    const list = value(await api.call(rpc.ideasList, {}));
    expect(list.revision).toBe(repo.revision);
    expect(list.ideas[0]).not.toHaveProperty("draft");
    expect(JSON.stringify(list).length).toBeLessThan(1_000);
  });

  it("projects the immutable launch workspace for globally captured ideas in started and archived summaries", async () => {
    const repo = await repository();
    const api = harness(Promise.resolve(repo));
    const idea = value(await api.call(rpc.ideasCreate, { text: "Global capture" }));
    expect(idea.placement).toEqual({ projectId: null, workspaceId: null });
    const { revision: _revision, updatedAt: _updatedAt, ...draft } = idea.draft;
    await api.call(rpc.launchDraftSave, {
      id: idea.id,
      expectedRevision: 0,
      draft: { ...draft, workspaceId: "wks_selected", prompt: "x".repeat(100_000) },
    });
    const agentId = randomUUID();
    await repo.claimLaunch(idea.id, 1, {
      workspaceId: "wks_selected",
      request: {
        agentId,
        idempotencyKey: "selected-workspace",
        prompt: "x".repeat(100_000),
        title: "",
        config: { provider: "other/vendor/model" },
        metadata: {},
      },
    });
    await repo.settleLaunch(idea.id, agentId, "started");
    const started = value(await api.call(rpc.ideasList, { state: "started" }));
    expect(started.ideas).toMatchObject([
      {
        id: idea.id,
        placement: { projectId: null, workspaceId: null },
        launch: { agentId, workspaceId: "wks_selected", status: "started" },
      },
    ]);
    expect(started.ideas[0]).not.toHaveProperty("draft");
    expect(JSON.stringify(started).length).toBeLessThan(1_000);
    await api.call(rpc.ideasArchive, { id: idea.id });
    const archived = value(await api.call(rpc.ideasList, { state: "archived" }));
    expect(archived.ideas[0]?.launch).toEqual(started.ideas[0]?.launch);
    expect(value(await api.call(rpc.ideasGet, { id: idea.id })).launch?.workspaceId).toBe(
      "wks_selected",
    );
  });

  it("keeps two subscribers synchronized and reconnects from a current snapshot", async () => {
    const repo = await repository();
    const api = harness(Promise.resolve(repo));
    const first = api.watch(rpc.ideasWatch, {});
    const second = api.watch(rpc.ideasWatch, {});
    await vi.waitFor(() => expect(first.events).toHaveLength(1));
    expect(last(second.events)).toMatchObject({
      type: "snapshot",
      revision: 0,
      counts: { notStarted: 0 },
    });
    const idea = value(await api.call(rpc.ideasCreate, { text: "Both clients" }));
    await vi.waitFor(() =>
      expect(last(first.events)).toMatchObject({
        type: "snapshot",
        revision: 1,
        counts: { notStarted: 1 },
      }),
    );
    expect(last(second.events)).toEqual(last(first.events));
    await api.call(rpc.ideasArchive, { id: idea.id });
    await vi.waitFor(() =>
      expect(last(second.events)).toMatchObject({ counts: { archived: 1, notStarted: 0 } }),
    );
    await api.call(rpc.ideasRestore, { id: idea.id });
    await vi.waitFor(() =>
      expect(last(first.events)).toMatchObject({ counts: { archived: 0, notStarted: 1 } }),
    );
    first.abort();
    const eventCount = first.events.length;
    await api.call(rpc.ideasArchive, { id: idea.id });
    expect(first.events).toHaveLength(eventCount);
    const reconnected = api.watch(rpc.ideasWatch, { state: "archived" });
    await vi.waitFor(() =>
      expect(last(reconnected.events)).toMatchObject({
        type: "snapshot",
        revision: repo.revision,
        ideas: [{ id: idea.id }],
      }),
    );
  });

  it("pushes capture and launch draft revisions independently and removes every watcher", async () => {
    const repo = await repository();
    let watching = 0;
    const tracked = new Proxy(repo, {
      get(target, key, receiver) {
        if (key !== "watch") return Reflect.get(target, key, receiver);
        return (listener: (revision: number) => void) => {
          watching++;
          const off = repo.watch(listener);
          return () => {
            watching--;
            off();
          };
        };
      },
    });
    const api = harness(Promise.resolve(tracked));
    const idea = await repo.createIdea({ text: "Draft" });
    const capture = api.watch(rpc.captureWatch, { key: "workspace:wks_one" });
    const launch = api.watch(rpc.launchDraftWatch, { id: idea.id });
    await vi.waitFor(() => expect(watching).toBe(2));
    await repo.saveCaptureDraft("workspace:wks_one", 0, { text: "Workspace capture", placement });
    await vi.waitFor(() =>
      expect(last(capture.events)).toMatchObject({
        draft: { revision: 1, text: "Workspace capture" },
      }),
    );
    expect(last(launch.events)).toMatchObject({ draft: { revision: 0, prompt: "Draft" } });
    capture.abort();
    expect(watching).toBe(1);
    api.stop();
    expect(watching).toBe(0);
  });

  it("does not publish failed persistence and reports startup errors without async handlers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-ideas-rpc-error-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const repo = await openIdeasRepository({
      directory: dir,
      persist: async () => {
        throw new Error("Disk unavailable");
      },
    });
    cleanup.push(() => repo.close().catch(() => undefined));
    const api = harness(Promise.resolve(repo));
    const watch = api.watch(rpc.ideasWatch, {});
    await vi.waitFor(() => expect(watch.events).toHaveLength(1));
    expect(await api.call(rpc.ideasCreate, { text: "Cannot save" })).toMatchObject({
      ok: false,
      error: { code: "storage" },
    });
    expect(watch.events).toHaveLength(1);
    const failed = harness(Promise.reject(new IdeasError("storage", "Preserved corrupt state")));
    const failedWatch = failed.watch(rpc.ideasWatch, {});
    await vi.waitFor(() =>
      expect(last(failedWatch.events)).toMatchObject({ type: "error", error: { code: "storage" } }),
    );
    expect(await failed.call(rpc.ideasList, {})).toMatchObject({
      ok: false,
      error: { code: "storage" },
    });
  });

  it("unsubscribes failed pushes and coalesces slow consumers to the newest snapshot", async () => {
    const repo = await repository();
    let watching = 0;
    const tracked = new Proxy(repo, {
      get(target, key, receiver) {
        if (key !== "watch") return Reflect.get(target, key, receiver);
        return (listener: (revision: number) => void) => {
          watching++;
          const off = repo.watch(listener);
          return () => {
            watching--;
            off();
          };
        };
      },
    });
    const api = harness(Promise.resolve(tracked));
    api.watch(rpc.ideasWatch, {}, async () => {
      throw new Error("Disconnected");
    });
    await vi.waitFor(() => expect(watching).toBe(0));
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = api.watch(rpc.ideasWatch, {}, () => blocked);
    await vi.waitFor(() => expect(slow.events).toHaveLength(1));
    for (let i = 0; i < 5; i++) await repo.createIdea({ text: `While disconnected ${i}` });
    expect(slow.events).toHaveLength(1);
    release();
    await vi.waitFor(() => expect(slow.events).toHaveLength(2));
    expect(last(slow.events)).toMatchObject({ revision: repo.revision, counts: { notStarted: 5 } });
  });

  it("does not attach a watcher after release while server startup is pending", async () => {
    const repo = await repository();
    const watchSpy = vi.spyOn(repo, "watch");
    let resolve!: (repository: IdeasRepository) => void;
    const ready = new Promise<IdeasRepository>((done) => {
      resolve = done;
    });
    const api = harness(ready);
    const watch = api.watch(rpc.ideasWatch, {});
    watch.abort();
    resolve(repo);
    await new Promise((done) => setTimeout(done, 0));
    expect(watchSpy).not.toHaveBeenCalled();
    expect(watch.events).toEqual([]);
  });
});
