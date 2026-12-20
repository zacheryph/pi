import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LaunchIntent, LaunchDraft, JsonObject } from "../shared/models.ts";
import { ChoicesError } from "./choices.ts";
import {
  createLaunchCoordinator,
  IDEAS_METADATA_KEY,
  paseoLaunchHost,
  type LaunchHost,
  type LinkedAgent,
} from "./launch.ts";
import { openIdeasRepository, type RepositoryOptions } from "./repository.ts";
import { replaceStateFile } from "./files.ts";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop();
});
function fakeHost() {
  const agents = new Map<string, LinkedAgent>();
  const validate = vi.fn(async (draft: LaunchDraft) => ({
    workspaceId: draft.workspaceId!,
    config: { provider: `${draft.provider}/${draft.model}`, options: draft.options },
  }));
  const lookup = vi.fn(async (id: string) => structuredClone(agents.get(id) ?? null));
  const create = vi.fn(async (intent: LaunchIntent) => {
    const existing = agents.get(intent.request.agentId);
    if (existing && JSON.stringify(existing.metadata) !== JSON.stringify(intent.request.metadata))
      throw new Error("Host identity conflict");
    agents.set(intent.request.agentId, {
      id: intent.request.agentId,
      workspaceId: intent.workspaceId,
      metadata: structuredClone(intent.request.metadata),
      archivedAt: null,
    });
  });
  const host: LaunchHost = { validate, lookup, create };
  return { host, agents, validate, lookup, create };
}
async function setup(persist?: RepositoryOptions["persist"]) {
  const directory = await mkdtemp(join(tmpdir(), "paseo-ideas-launch-"));
  let timestamp = Date.now();
  const repository = await openIdeasRepository({ directory, now: () => timestamp++, persist });
  const coordinator = createLaunchCoordinator(Promise.resolve(repository));
  cleanup.push(async () => {
    await coordinator.close();
    await repository.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });
  const created = await repository.createIdea({
    text: "Original thought",
    placement: { projectId: "prj_one", workspaceId: "wks_one" },
  });
  const { revision: _revision, updatedAt: _updatedAt, ...draft } = created.draft;
  await repository.saveLaunchDraft(created.id, 0, {
    ...draft,
    prompt: "Edited prompt",
    title: "Edited title",
    workspaceId: "wks_one",
    provider: "other",
    model: "vendor/model",
    options: { fast: true },
  });
  return {
    directory,
    repository,
    coordinator,
    id: created.id,
    nextTime: () => new Date(timestamp++).toISOString(),
    ...fakeHost(),
  };
}
const input = (id: string) => ({ id, expectedRevision: 1 });

describe("durable launch coordinator", () => {
  it("serializes simultaneous clients, freezes the acknowledged draft and persists before host creation", async () => {
    const { repository, coordinator, id, host, create, agents } = await setup();
    const original = host.create;
    host.create = async (intent) => {
      const saved = repository.getIdea(id).launch;
      expect(saved?.status).toBe("uncertain");
      expect(saved?.request).toEqual(intent.request);
      await original(intent);
    };
    const [first, second] = await Promise.all([
      coordinator.launch(host, input(id)),
      coordinator.launch(host, input(id)),
    ]);
    expect(first.launch?.status).toBe("started");
    expect(second.launch?.agentId).toBe(first.launch?.agentId);
    expect(create).toHaveBeenCalledTimes(1);
    expect(agents.size).toBe(1);
    expect(repository.getIdea(id).launch?.request).toMatchObject({
      prompt: "Edited prompt",
      title: "Edited title",
      config: { provider: "other/vendor/model" },
    });
    expect(repository.getIdea(id).launch?.request.metadata[IDEAS_METADATA_KEY]).toMatchObject({
      ideaId: id,
    });
    await coordinator.launch(host, input(id));
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("recovers create success with a lost host reply through the verified known id", async () => {
    const { coordinator, repository, host, id, create, agents } = await setup();
    host.create = async (intent) => {
      await create(intent);
      throw new Error("Response disappeared after commit");
    };
    const result = await coordinator.launch(host, input(id));
    expect(result.launch?.status).toBe("started");
    expect(agents.size).toBe(1);
    expect(repository.getIdea(id).launch?.request.agentId).toBe(result.launch?.agentId);
    await coordinator.recover(host, id);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("retains ambiguity without clearing identity and retries only the exact request after confirmed absence", async () => {
    const { coordinator, repository, host, id, create, lookup, agents } = await setup();
    host.create = vi.fn(async () => {
      throw new Error("Transport lost before an outcome");
    });
    lookup.mockRejectedValue(new Error("Cannot determine presence"));
    const uncertain = await coordinator.launch(host, input(id));
    expect(uncertain.launch?.status).toBe("uncertain");
    const frozen = structuredClone(repository.getIdea(id).launch!.request);
    await coordinator.recover(host, id);
    expect(host.create).toHaveBeenCalledTimes(1);
    expect(agents.size).toBe(0);
    lookup.mockImplementation(async (agentId) => structuredClone(agents.get(agentId) ?? null));
    host.create = create;
    const recovered = await coordinator.recover(host, id);
    expect(recovered.launch?.status).toBe("started");
    expect(create.mock.calls[0]?.[0].request).toEqual(frozen);
    expect(agents.size).toBe(1);
    expect(repository.getIdea(id).launch?.request).toEqual(frozen);
  });

  it("reconciles persisted successful or uncertain attempts once after server restart", async () => {
    const { coordinator, repository, directory, host, id, create, agents } = await setup();
    host.create = async (intent) => {
      await create(intent);
      throw new Error("Lost reply");
    };
    const launched = await coordinator.launch(host, input(id));
    await coordinator.close();
    await repository.close();
    const reopened = await openIdeasRepository({ directory });
    const restarted = createLaunchCoordinator(Promise.resolve(reopened));
    cleanup.push(async () => {
      await restarted.close();
      await reopened.close();
    });
    await restarted.prepare(host);
    const lookupCount = (host.lookup as ReturnType<typeof vi.fn>).mock.calls.length;
    await restarted.prepare(host);
    await restarted.prepare(host);
    expect((host.lookup as ReturnType<typeof vi.fn>).mock.calls.length).toBe(lookupCount);
    expect((await restarted.recover(host, id)).launch?.agentId).toBe(launched.launch?.agentId);
    expect(create).toHaveBeenCalledTimes(1);
    expect(agents.size).toBe(1);
  });

  it("recovers a durable pending claim after restart without allocating another request", async () => {
    const { coordinator, repository, directory, host, id, create, agents } = await setup();
    const agentId = randomUUID();
    const key = randomUUID();
    const pending = await repository.claimLaunch(id, 1, {
      workspaceId: "wks_one",
      request: {
        agentId,
        idempotencyKey: key,
        config: { provider: "other/vendor/model", options: { fast: true } },
        prompt: "Edited prompt",
        title: "Edited title",
        metadata: { [IDEAS_METADATA_KEY]: { version: 1, ideaId: id, idempotencyKey: key } },
      },
    });
    await coordinator.close();
    await repository.close();
    const reopened = await openIdeasRepository({ directory });
    const restarted = createLaunchCoordinator(Promise.resolve(reopened));
    cleanup.push(async () => {
      await restarted.close();
      await reopened.close();
    });
    await restarted.prepare(host);
    expect(reopened.getIdea(id).launch?.status).toBe("uncertain");
    expect(reopened.getIdea(id).launch?.request).toEqual(pending.request);
    expect(create).not.toHaveBeenCalled();
    expect(agents.size).toBe(0);
    expect((await restarted.recover(host, id)).launch?.status).toBe("started");
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[0].request).toEqual(pending.request);
    expect(agents.size).toBe(1);
  });

  it("refuses legacy host fallback while retaining the saved identity for explicit recovery", async () => {
    const { coordinator, repository, host, id, agents } = await setup();
    const received: LaunchIntent[] = [];
    host.create = async (intent) => {
      received.push(structuredClone(intent));
      throw new Error("Update the host to use caller-selected creation IDs.");
    };
    const result = await coordinator.launch(host, input(id));
    expect(result.launch?.status).toBe("uncertain");
    expect(result.launch?.error).toContain("Update the host");
    await coordinator.recover(host, id);
    expect(received).toHaveLength(2);
    expect(received[1]?.request).toEqual(received[0]?.request);
    expect(repository.getIdea(id).launch?.request.agentId).toBe(received[0]?.request.agentId);
    expect(agents.size).toBe(0);
  });

  it("drains accepted launch work before cleanup and refuses new launches while stopping", async () => {
    const { coordinator, host, id, create } = await setup();
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    host.create = async (intent) => {
      entered();
      await wait;
      await create(intent);
    };
    const launch = coordinator.launch(host, input(id));
    await started;
    let closed = false;
    const closing = coordinator.close().then(() => {
      closed = true;
    });
    await Promise.resolve();
    expect(closed).toBe(false);
    await expect(coordinator.launch(host, input(randomUUID()))).rejects.toMatchObject({
      code: "closed",
    });
    release();
    expect((await launch).launch?.status).toBe("started");
    await closing;
    expect(closed).toBe(true);
  });

  it("recovers one created agent after saving its confirmed link failed", async () => {
    let writes = 0;
    const { coordinator, repository, directory, host, id, create, agents } = await setup(
      async (file, contents) => {
        if (++writes === 5) throw new Error("Disk failed while recording the linked agent");
        await replaceStateFile(file, contents);
      },
    );
    await expect(coordinator.launch(host, input(id))).rejects.toMatchObject({ code: "storage" });
    expect(agents.size).toBe(1);
    const savedIdentity = repository.getIdea(id).launch?.request.agentId;
    await coordinator.close();
    await repository.close().catch(() => undefined);
    const reopened = await openIdeasRepository({ directory });
    const restarted = createLaunchCoordinator(Promise.resolve(reopened));
    cleanup.push(async () => {
      await restarted.close();
      await reopened.close();
    });
    await restarted.prepare(host);
    expect(reopened.getIdea(id).launch?.status).toBe("started");
    expect(reopened.getIdea(id).launch?.request.agentId).toBe(savedIdentity);
    expect(create).toHaveBeenCalledTimes(1);
    expect(agents.size).toBe(1);
  });

  it("keeps definitely invalid drafts editable and refuses stale or archived submissions before claiming", async () => {
    const { coordinator, repository, id, host, validate, create } = await setup();
    validate.mockRejectedValueOnce(
      new ChoicesError("invalid_input", "Choose an available provider"),
    );
    await expect(coordinator.launch(host, input(id))).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(repository.getIdea(id).launch).toBeNull();
    expect(repository.getIdea(id).draft.prompt).toBe("Edited prompt");
    const { revision: _revision, updatedAt: _updatedAt, ...draft } = repository.getIdea(id).draft;
    await repository.saveLaunchDraft(id, 1, { ...draft, prompt: "" });
    await expect(coordinator.launch(host, { id, expectedRevision: 2 })).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(coordinator.launch(host, input(id))).rejects.toMatchObject({
      code: "conflict",
      currentRevision: 2,
    });
    await repository.archiveIdea(id);
    await expect(coordinator.launch(host, { id, expectedRevision: 2 })).rejects.toMatchObject({
      code: "invalid_transition",
    });
    expect(create).not.toHaveBeenCalled();
    expect(repository.getIdea(id).launch).toBeNull();
  });

  it.each(["workspace", "metadata"])(
    "refuses to link a foreign %s under the planned identity",
    async (different) => {
      const { repository, host, id, agents, create, coordinator } = await setup();
      const selected = randomUUID();
      const wrong = {
        id: selected,
        workspaceId: different === "workspace" ? "wks_wrong" : "wks_one",
        metadata: { [IDEAS_METADATA_KEY]: { version: 1, ideaId: id, idempotencyKey: "wrong" } },
        archivedAt: null,
      };
      agents.set(selected, wrong);
      const other = createLaunchCoordinator(Promise.resolve(repository), { uuid: () => selected });
      cleanup.push(() => other.close());
      await coordinator.close();
      host.create = async (intent) => {
        if (different === "workspace")
          wrong.metadata = structuredClone(intent.request.metadata) as typeof wrong.metadata;
        throw new Error("Agent identity already exists");
      };
      const result = await other.launch(host, input(id));
      expect(result.launch?.status).toBe("uncertain");
      expect(result.launch?.error).toContain("refuses to link");
      await other.recover(host, id);
      expect(create).not.toHaveBeenCalled();
      expect(agents.size).toBe(1);
    },
  );

  it("handles create hooks before create returns without awaiting its own launch lock", async () => {
    const { repository, coordinator, host, id, create, agents } = await setup();
    host.create = async (intent) => {
      await create(intent);
      await coordinator.created(agents.get(intent.request.agentId)!);
      expect(repository.getIdea(id).launch?.status).toBe("started");
    };
    expect((await coordinator.launch(host, input(id))).launch?.status).toBe("started");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("archives from verified host events; restore survives old archive refresh and later cleanup", async () => {
    const { repository, coordinator, host, id, agents, nextTime, create } = await setup();
    const launched = await coordinator.launch(host, input(id));
    const agent = agents.get(launched.launch!.agentId)!;
    agent.archivedAt = nextTime();
    await coordinator.archived(agent);
    expect(repository.getIdea(id).archivedAt).not.toBeNull();
    await repository.restoreIdea(id);
    await coordinator.refresh(host, id);
    expect(repository.getIdea(id).archivedAt).toBeNull();
    agents.delete(agent.id);
    await coordinator.refresh(host, id);
    expect(repository.getIdea(id).archivedAt).toBeNull();
    expect(repository.getIdea(id).launch?.status).toBe("missing");
    expect((await coordinator.recover(host, id)).launch?.agentId).toBe(agent.id);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("archives a newly deleted linked agent but never recreates it after restore", async () => {
    const { repository, coordinator, host, id, agents, create } = await setup();
    const launched = await coordinator.launch(host, input(id));
    agents.delete(launched.launch!.agentId);
    await coordinator.refresh(host, id);
    expect(repository.getIdea(id).archivedAt).not.toBeNull();
    expect(repository.getIdea(id).launch?.status).toBe("missing");
    await repository.restoreIdea(id);
    await coordinator.recover(host, id);
    expect(repository.getIdea(id).archivedAt).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("archives workspace links and preserves a manual restore across delayed agent archive events", async () => {
    const { repository, coordinator, host, id, agents, nextTime } = await setup();
    const launched = await coordinator.launch(host, input(id));
    const oldArchive = nextTime();
    await coordinator.workspaceArchived("wks_one", oldArchive);
    expect(repository.getIdea(id).archivedAt).not.toBeNull();
    await repository.restoreIdea(id);
    const agent = agents.get(launched.launch!.agentId)!;
    agent.archivedAt = oldArchive;
    await coordinator.archived(agent);
    await coordinator.refresh(host, id);
    expect(repository.getIdea(id).archivedAt).toBeNull();
  });

  it("does not treat a failed known-id lookup as deletion or create another identity", async () => {
    const { coordinator, repository, host, lookup, id, create } = await setup();
    await coordinator.launch(host, input(id));
    lookup.mockRejectedValue(new Error("Host disconnected"));
    await expect(coordinator.refresh(host, id)).rejects.toMatchObject({ code: "host" });
    expect(repository.getIdea(id).archivedAt).toBeNull();
    expect(repository.getIdea(id).launch?.status).toBe("started");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("discards a stale absence lookup after a newer create hook confirms the identity", async () => {
    const { coordinator, repository, host, id } = await setup();
    await coordinator.prepare(host);
    const agentId = randomUUID();
    const key = randomUUID();
    const intent = await repository.claimLaunch(id, 1, {
      workspaceId: "wks_one",
      request: {
        agentId,
        idempotencyKey: key,
        config: { provider: "other/vendor/model" },
        prompt: "Edited prompt",
        title: "Title",
        metadata: { [IDEAS_METADATA_KEY]: { version: 1, ideaId: id, idempotencyKey: key } },
      },
    });
    let resolve!: (agent: LinkedAgent | null) => void;
    host.lookup = () =>
      new Promise((done) => {
        resolve = done;
      });
    const refresh = coordinator.refresh(host, id);
    await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
    await coordinator.created({
      id: agentId,
      workspaceId: "wks_one",
      metadata: intent.request.metadata,
      archivedAt: null,
    });
    resolve(null);
    await refresh;
    expect(repository.getIdea(id).launch?.status).toBe("started");
    expect(repository.getIdea(id).archivedAt).toBeNull();
  });

  it("manual archive/restore only changes Ideas and retains its existing agent identity", async () => {
    const { coordinator, repository, host, id, agents, create } = await setup();
    const launched = await coordinator.launch(host, input(id));
    await repository.archiveIdea(id);
    expect(agents.get(launched.launch!.agentId)?.archivedAt).toBeNull();
    await repository.restoreIdea(id);
    expect((await coordinator.launch(host, input(id))).launch?.agentId).toBe(
      launched.launch?.agentId,
    );
    expect(create).toHaveBeenCalledTimes(1);
  });
});

function providerApi() {
  const workspace = {
    id: "wks_one",
    projectId: "prj_one",
    name: "Host workspace",
    projectDisplayName: "Project",
    workspaceKind: "worktree",
    workspaceDirectory: "/host/concrete",
    projectRootPath: "/host/root",
    archivingAt: null,
  };
  const controls = [
    { type: "toggle", key: "fast", label: "Fast" },
    {
      type: "select",
      key: "tier",
      label: "Tier",
      choices: [{ value: "standard", label: "Standard" }],
    },
  ];
  const listControls = vi.fn(async (draft: { providerOptions?: object }) => ({
    controls,
    options: {
      fast: false,
      tier: "standard",
      hiddenDefault: "host-supplied",
      ...draft.providerOptions,
    },
    error: null,
  }));
  const paseo = {
    workspaces: {
      ref: () => ({ refresh: async () => workspace, directory: workspace.workspaceDirectory }),
    },
    providers: {
      waitForReady: async () => ({
        entries: [{ provider: "other", label: "Other", enabled: true, status: "ready" }],
      }),
      listModels: async () => ({
        models: [{ id: "vendor/model", label: "Model", thinkingOptions: [] }],
        error: null,
      }),
      listModes: async () => ({ modes: [], error: null }),
      listControls,
    },
  } as unknown as PaseoApi;
  return { paseo, listControls };
}
describe("server launch configuration validation", () => {
  it("accepts conditional controls that the host exposes for the current draft", async () => {
    const { paseo, listControls } = providerApi();
    listControls.mockImplementation(async (input) => {
      const fast =
        input.providerOptions &&
        "fast" in input.providerOptions &&
        input.providerOptions.fast === true;
      return {
        controls: [
          { type: "toggle", key: "fast", label: "Fast" },
          ...(fast
            ? [
                {
                  type: "select",
                  key: "conditional",
                  label: "Conditional",
                  choices: [{ value: "allowed", label: "Allowed" }],
                },
              ]
            : []),
        ],
        options: {
          fast: false,
          tier: "standard",
          hiddenDefault: "host-supplied",
          ...input.providerOptions,
        },
        error: null,
      };
    });
    const draft: LaunchDraft = {
      revision: 1,
      updatedAt: 1,
      prompt: "Prompt",
      title: "Title",
      workspaceId: "wks_one",
      provider: "other",
      model: "vendor/model",
      modeId: null,
      thinkingOptionId: null,
      options: { fast: true, conditional: "allowed" },
    };
    expect(await paseoLaunchHost(paseo).validate(draft)).toMatchObject({
      config: { options: { fast: true, conditional: "allowed" } },
    });
  });

  it("accepts arbitrary host provider controls/defaults and keeps model slashes intact", async () => {
    const { paseo, listControls } = providerApi();
    const host = paseoLaunchHost(paseo);
    const draft: LaunchDraft = {
      revision: 1,
      updatedAt: 1,
      prompt: "Prompt",
      title: "Title",
      workspaceId: "wks_one",
      provider: "other",
      model: "vendor/model",
      modeId: null,
      thinkingOptionId: null,
      options: { fast: true, tier: "standard", hiddenDefault: "host-supplied" },
    };
    expect(await host.validate(draft)).toMatchObject({
      workspaceId: "wks_one",
      config: {
        provider: "other/vendor/model",
        options: { fast: true, hiddenDefault: "host-supplied" },
      },
    });
    expect(listControls.mock.calls.at(-1)?.[0]).toMatchObject({
      provider: "other/vendor/model",
      cwd: "/host/concrete",
    });
    const invalidOptions: JsonObject[] = [
      { fast: "yes" },
      { tier: "invalid" },
      { unknown: true },
      { hiddenDefault: "client-overrode-hidden-setting" },
    ];
    for (const options of invalidOptions) {
      await expect(host.validate({ ...draft, options })).rejects.toMatchObject({
        code: "invalid_input",
      });
    }
  });
});
