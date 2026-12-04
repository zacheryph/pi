import type { PaseoApi } from "@getpaseo/client";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  jsonObjectSchema,
  type Idea,
  type JsonObject,
  type LaunchDraft,
  type LaunchIntent,
  type LaunchRequest,
} from "../shared/models.ts";
import {
  ideasLaunch,
  ideasRecover,
  ideasRefresh,
  providerControlSchema,
  type IdeaDetail,
} from "../shared/rpc.ts";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { ChoicesError, getProviderChoices } from "./choices.ts";
import { ideaDetail, operationResult } from "./operations.ts";
import { DraftConflictError, IdeasError, type IdeasRepository } from "./repository.ts";

export const IDEAS_METADATA_KEY = "ideas.launch";
const markerSchema = z.object({
  version: z.literal(1),
  ideaId: z.uuid(),
  idempotencyKey: z.string().min(1),
});
export interface LinkedAgent {
  id: string;
  workspaceId: string | null;
  metadata: JsonObject;
  archivedAt: string | null;
}
export interface LaunchHost {
  validate(draft: LaunchDraft): Promise<{ workspaceId: string; config: LaunchRequest["config"] }>;
  lookup(agentId: string): Promise<LinkedAgent | null>;
  create(intent: LaunchIntent): Promise<void>;
}
const errorMessage = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).slice(0, 4_000);

/** A host adapter is used only for its handler's lifetime; the coordinator never caches it. */
export function paseoLaunchHost(paseo: PaseoApi): LaunchHost {
  return {
    async validate(draft) {
      if (!draft.workspaceId || !draft.provider || !draft.model)
        throw new ChoicesError(
          "invalid_input",
          "Choose a workspace, provider and model before starting an agent.",
        );
      const input = {
        workspaceId: draft.workspaceId,
        provider: draft.provider,
        model: draft.model,
        modeId: draft.modeId,
        thinkingOptionId: draft.thinkingOptionId,
      };
      // Baseline choices prove which option keys/values the host actually exposes. An unknown
      // user key must not become accepted merely because a host merges it into defaults.
      const baseline = await getProviderChoices(paseo, input);
      const resolved = await paseo.providers.listControls({
        provider: `${draft.provider}/${draft.model}`,
        cwd: baseline.workspace.directory,
        ...(draft.modeId ? { modeId: draft.modeId } : {}),
        ...(draft.thinkingOptionId ? { thinkingOptionId: draft.thinkingOptionId } : {}),
        providerOptions: draft.options,
      });
      if (resolved.error) throw new ChoicesError("host", resolved.error);
      const currentControls = z
        .array(providerControlSchema)
        .max(100)
        .parse(resolved.controls ?? []);
      for (const [key, value] of Object.entries(draft.options)) {
        const control =
          currentControls.find((control) => control.key === key) ??
          baseline.controls.find((control) => control.key === key);
        if (!control) {
          if (
            !Object.hasOwn(baseline.options, key) ||
            !isDeepStrictEqual(value, baseline.options[key])
          )
            throw new ChoicesError(
              "invalid_input",
              `The provider no longer offers the saved option ${key}. Refresh its choices.`,
            );
        } else if (control.type === "toggle") {
          if (typeof value !== "boolean")
            throw new ChoicesError(
              "invalid_input",
              `The option ${control.label} requires an on/off value.`,
            );
        } else if (
          typeof value !== "string" ||
          !control.choices.some((choice) => choice.value === value)
        )
          throw new ChoicesError(
            "invalid_input",
            `Choose an available value for ${control.label}.`,
          );
      }
      return {
        workspaceId: baseline.workspace.id,
        config: {
          provider: `${draft.provider}/${draft.model}`,
          ...(draft.modeId ? { modeId: draft.modeId } : {}),
          ...(draft.thinkingOptionId ? { thinkingOptionId: draft.thinkingOptionId } : {}),
          options: jsonObjectSchema.parse(resolved.options ?? {}),
        },
      };
    },
    async lookup(agentId) {
      const found = await paseo.agents.ref(agentId).refresh();
      return found
        ? {
            id: found.agent.id,
            workspaceId: found.agent.workspaceId ?? null,
            metadata: jsonObjectSchema.parse(found.agent.metadata ?? {}),
            archivedAt: found.agent.archivedAt ?? null,
          }
        : null;
    },
    async create(intent) {
      const agent = await paseo.workspaces.ref(intent.workspaceId).agents.create(intent.request);
      if (agent.id !== intent.request.agentId)
        throw new IdeasError(
          "conflict",
          "The host did not honor the saved launch identity. Ideas refuses to link another agent.",
        );
    },
  };
}
export interface LaunchCoordinator {
  prepare(host: LaunchHost): Promise<void>;
  launch(host: LaunchHost, input: { id: string; expectedRevision: number }): Promise<IdeaDetail>;
  recover(host: LaunchHost, id: string): Promise<IdeaDetail>;
  refresh(host: LaunchHost, id: string): Promise<IdeaDetail>;
  created(agent: LinkedAgent): Promise<void>;
  archived(agent: LinkedAgent): Promise<void>;
  workspaceArchived(workspaceId: string, archivedAt: string | null): Promise<void>;
  close(): Promise<void>;
}
function matches(idea: Idea, agent: LinkedAgent): boolean {
  const marker = markerSchema.safeParse(agent.metadata[IDEAS_METADATA_KEY]);
  return (
    !!idea.launch &&
    agent.id === idea.launch.request.agentId &&
    agent.workspaceId === idea.launch.workspaceId &&
    marker.success &&
    marker.data.ideaId === idea.id &&
    marker.data.idempotencyKey === idea.launch.request.idempotencyKey
  );
}

/** Persist identity before touching the host. Timeouts never allocate a replacement identity. */
export function createLaunchCoordinator(
  ready: Promise<IdeasRepository>,
  options: { uuid?: () => string } = {},
): LaunchCoordinator {
  const uuid = options.uuid ?? randomUUID;
  const inFlight = new Map<string, Promise<IdeaDetail>>();
  const active = new Set<Promise<unknown>>();
  let initial: Promise<void> | undefined;
  let closing = false;
  function track<T>(work: () => Promise<T>): Promise<T> {
    if (closing)
      return Promise.reject(
        new IdeasError("closed", "Ideas is stopping. Try again after reconnecting."),
      );
    const promise = work();
    active.add(promise);
    const done = () => {
      active.delete(promise);
    };
    void promise.then(done, done);
    return promise;
  }
  const uncertain = async (repository: IdeasRepository, id: string, message: string) => {
    const idea = repository.getIdea(id);
    if (!idea.launch || idea.launch.status === "started" || idea.launch.status === "missing")
      return;
    try {
      await repository.settleLaunch(id, idea.launch.request.agentId, "uncertain", message);
    } catch (error) {
      const current = repository.getIdea(id).launch;
      if (
        !(
          error instanceof IdeasError &&
          error.code === "invalid_transition" &&
          (current?.status === "started" || current?.status === "missing")
        )
      )
        throw error;
    }
  };
  async function inspect(
    host: LaunchHost,
    id: string,
  ): Promise<{ presence: "present" | "absent" | "unknown" | "foreign"; idea: Idea }> {
    const repository = await ready;
    const idea = repository.getIdea(id);
    if (!idea.launch) return { presence: "absent", idea };
    const intent = idea.launch;
    let agent: LinkedAgent | null;
    try {
      agent = await host.lookup(intent.request.agentId);
    } catch (error) {
      if (intent.status === "started" || intent.status === "missing")
        throw new ChoicesError("host", `Could not refresh the known agent: ${errorMessage(error)}`);
      await uncertain(
        repository,
        id,
        `The launch outcome is still unknown: ${errorMessage(error)}`,
      );
      return { presence: "unknown", idea: repository.getIdea(id) };
    }
    if (agent && !matches(idea, agent)) {
      const message =
        "The saved agent identity has different workspace or Ideas metadata. Ideas refuses to link it or create a replacement.";
      if (intent.status === "started" || intent.status === "missing")
        throw new IdeasError("conflict", message);
      await uncertain(repository, id, message);
      return { presence: "foreign", idea: repository.getIdea(id) };
    }
    await repository.observeLaunch(
      id,
      intent.request.agentId,
      agent
        ? agent.archivedAt
          ? { presence: "archived", archivedAt: agent.archivedAt }
          : { presence: "present" }
        : { presence: "missing" },
      intent.revision,
    );
    return { presence: agent ? "present" : "absent", idea: repository.getIdea(id) };
  }
  function prepare(host: LaunchHost): Promise<void> {
    initial ??= track(async () => {
      const repository = await ready;
      const ids = Object.values(repository.snapshot().ideas)
        .filter((idea) => idea.launch)
        .map(({ id }) => id);
      // Explicit ids, bounded concurrency. No newest-N list is an absence proof.
      for (let index = 0; index < ids.length; index += 8)
        await Promise.all(
          ids.slice(index, index + 8).map(async (id) => {
            try {
              await inspect(host, id);
            } catch (error) {
              if (error instanceof IdeasError && error.code === "storage") throw error;
            }
          }),
        );
    });
    return initial;
  }
  function locked(id: string, work: () => Promise<IdeaDetail>): Promise<IdeaDetail> {
    const existing = inFlight.get(id);
    if (existing) return existing;
    const promise = track(work);
    inFlight.set(id, promise);
    const done = () => {
      if (inFlight.get(id) === promise) inFlight.delete(id);
    };
    void promise.then(done, done);
    return promise;
  }
  async function execute(host: LaunchHost, id: string): Promise<IdeaDetail> {
    const repository = await ready;
    const idea = repository.getIdea(id);
    if (idea.archivedAt !== null)
      throw new IdeasError("invalid_transition", "Restore this idea before recovering its launch.");
    const intent = idea.launch!;
    await uncertain(
      repository,
      id,
      "Starting the saved launch. Its identity is reserved until recovery is complete.",
    );
    try {
      await host.create(intent);
    } catch (error) {
      const outcome = await inspect(host, id);
      if (outcome.presence !== "present" && outcome.presence !== "foreign")
        await uncertain(repository, id, `The saved launch needs recovery: ${errorMessage(error)}`);
      return ideaDetail(repository.getIdea(id));
    }
    return ideaDetail((await inspect(host, id)).idea);
  }
  async function onAgent(agent: LinkedAgent, archived: boolean): Promise<void> {
    const marker = markerSchema.safeParse(agent.metadata[IDEAS_METADATA_KEY]);
    if (!marker.success) return;
    const repository = await ready;
    let idea: Idea;
    try {
      idea = repository.getIdea(marker.data.ideaId);
    } catch {
      return;
    }
    if (!matches(idea, agent)) return;
    await repository.observeLaunch(
      idea.id,
      agent.id,
      archived
        ? { presence: "archived", ...(agent.archivedAt ? { archivedAt: agent.archivedAt } : {}) }
        : { presence: "present" },
    );
  }
  return {
    prepare,
    launch: (host, input) =>
      locked(input.id, async () => {
        await prepare(host);
        const repository = await ready;
        const idea = repository.getIdea(input.id);
        if (idea.archivedAt !== null)
          throw new IdeasError("invalid_transition", "Restore this idea before starting an agent.");
        if (idea.launch) return ideaDetail((await inspect(host, input.id)).idea);
        if (idea.draft.revision !== input.expectedRevision)
          throw new DraftConflictError(idea.draft.revision);
        if (!idea.draft.prompt.trim())
          throw new ChoicesError("invalid_input", "Write a prompt before starting an agent.");
        const resolved = await host.validate(idea.draft);
        const agentId = uuid();
        const idempotencyKey = `ideas:${idea.id}:${uuid()}`;
        await repository.claimLaunch(idea.id, input.expectedRevision, {
          workspaceId: resolved.workspaceId,
          request: {
            agentId,
            idempotencyKey,
            config: resolved.config,
            prompt: idea.draft.prompt,
            title: idea.draft.title,
            metadata: { [IDEAS_METADATA_KEY]: { version: 1, ideaId: idea.id, idempotencyKey } },
          },
        });
        // execute reads the winning durable request, never a losing concurrent candidate.
        return execute(host, idea.id);
      }),
    recover: (host, id) =>
      locked(id, async () => {
        await prepare(host);
        const repository = await ready;
        const idea = repository.getIdea(id);
        if (!idea.launch)
          throw new IdeasError("invalid_transition", "This idea has no saved launch to recover.");
        if (idea.archivedAt !== null)
          throw new IdeasError(
            "invalid_transition",
            "Restore this idea before recovering its launch.",
          );
        const outcome = await inspect(host, id);
        if (
          outcome.presence !== "absent" ||
          outcome.idea.launch?.status === "started" ||
          outcome.idea.launch?.status === "missing"
        )
          return ideaDetail(outcome.idea);
        return execute(host, id);
      }),
    refresh: (host, id) =>
      track(async () => {
        await prepare(host);
        return ideaDetail((await inspect(host, id)).idea);
      }),
    created: (agent) => track(() => onAgent(agent, false)),
    archived: (agent) => track(() => onAgent(agent, true)),
    workspaceArchived: (workspaceId, archivedAt) =>
      track(async () => {
        const repository = await ready;
        for (const idea of Object.values(repository.snapshot().ideas))
          if (idea.launch?.workspaceId === workspaceId) {
            await repository.observeLaunch(idea.id, idea.launch.request.agentId, {
              presence: "workspace-archived",
              ...(archivedAt ? { archivedAt } : {}),
            });
          }
      }),
    async close() {
      closing = true;
      await Promise.allSettled(active);
    },
  };
}

export function serveIdeasLaunch(
  server: Pick<PluginServerContext, "handle" | "addHook">,
  coordinator: LaunchCoordinator,
): () => void {
  server.handle(ideasLaunch, (input, { paseo }) =>
    operationResult(() => coordinator.launch(paseoLaunchHost(paseo), input)),
  );
  server.handle(ideasRecover, (input, { paseo }) =>
    operationResult(() => coordinator.recover(paseoLaunchHost(paseo), input.id)),
  );
  server.handle(ideasRefresh, (input, { paseo }) =>
    operationResult(() => coordinator.refresh(paseoLaunchHost(paseo), input.id)),
  );
  const hookAgent = (
    agent: { id: string; workspaceId: string | null; metadata: Record<string, unknown> },
    archivedAt: string | null,
  ): LinkedAgent => ({
    id: agent.id,
    workspaceId: agent.workspaceId,
    metadata: jsonObjectSchema.parse(agent.metadata),
    archivedAt,
  });
  const stops = [
    server.addHook("agent.create.after", async ({ agent }) => {
      await coordinator.created(hookAgent(agent, null));
    }),
    server.addHook("agent.archive.after", async ({ agent, archivedAt }) => {
      await coordinator.archived(hookAgent(agent, archivedAt));
    }),
    server.addHook("workspace.archive.after", async ({ workspace }) => {
      await coordinator.workspaceArchived(workspace.id, workspace.archivedAt);
    }),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
