import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  captureGet,
  captureSave,
  captureWatch,
  ideasArchive,
  ideasCreate,
  ideasGet,
  ideasList,
  ideasRestore,
  ideasWatch,
  launchDraftGet,
  launchDraftSave,
  launchDraftWatch,
  providerChoices,
  workspacesList,
  workspaceGet,
  type IdeaDetail,
  type IdeaSummary,
  type ListInput,
  type ListValue,
  type OperationError,
  type OperationResult,
} from "../shared/rpc.ts";
import type { Idea } from "../shared/models.ts";
import { ChoicesError, getProviderChoices, listWorkspaces, resolveWorkspace } from "./choices.ts";
import { DraftConflictError, IdeasError, type IdeasRepository } from "./repository.ts";

export function operationError(error: unknown): OperationError {
  if (error instanceof DraftConflictError)
    return { code: error.code, message: error.message, currentRevision: error.currentRevision };
  if (error instanceof IdeasError || error instanceof ChoicesError)
    return { code: error.code, message: error.message.slice(0, 4_000) };
  if (error instanceof z.ZodError)
    return {
      code: "invalid_input",
      message: "The supplied Ideas data is invalid. Check its fields and try again.",
    };
  return {
    code: "host",
    message: (error instanceof Error
      ? error.message
      : "Paseo could not complete this operation."
    ).slice(0, 4_000),
  };
}
export async function operationResult<T>(work: () => T | Promise<T>): Promise<OperationResult<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, error: operationError(error) };
  }
}
export function ideaSummary(idea: Idea): IdeaSummary {
  return {
    id: idea.id,
    text: idea.text,
    placement: idea.placement,
    createdAt: idea.createdAt,
    updatedAt: idea.updatedAt,
    archivedAt: idea.archivedAt,
    draftRevision: idea.draft.revision,
    launch: idea.launch
      ? {
          agentId: idea.launch.request.agentId,
          workspaceId: idea.launch.workspaceId,
          status: idea.launch.status,
          error: idea.launch.error,
        }
      : null,
  };
}
export const ideaDetail = (idea: Idea): IdeaDetail => ({ ...ideaSummary(idea), draft: idea.draft });
export function listValue(repository: IdeasRepository, input: ListInput): ListValue {
  const page = repository.listIdeas({
    ...input,
    limit: input.state === "archived" ? Math.min(input.limit, 10) : input.limit,
  });
  return {
    revision: repository.revision,
    counts: repository.counts(),
    ideas: page.ideas.map(ideaSummary),
    nextCursor: page.nextCursor,
  };
}

/** Registers every operation once. Every handler uses its own scoped Paseo API. */
export function serveIdeasOperations(
  server: Pick<PluginServerContext, "handle">,
  ready: Promise<IdeasRepository>,
  options: {
    prepare?: (paseo: PaseoApi) => Promise<void>;
    refreshIdea?: (paseo: PaseoApi, id: string) => Promise<unknown>;
  } = {},
): () => void {
  // Startup may fail before the first caller; handlers still report that same actionable error.
  void ready.catch(() => undefined);
  const stops = new Set<() => void>();
  let closed = false;
  async function repositoryFor(
    context: { paseo: PaseoApi },
    id?: string,
  ): Promise<IdeasRepository> {
    const repository = await ready;
    await options.prepare?.(context.paseo);
    if (id) await options.refreshIdea?.(context.paseo, id);
    return repository;
  }
  server.handle(ideasList, (input, context) =>
    operationResult(async () => listValue(await repositoryFor(context), input)),
  );
  server.handle(ideasGet, (input, context) =>
    operationResult(async () =>
      ideaDetail((await repositoryFor(context, input.id)).getIdea(input.id)),
    ),
  );
  server.handle(ideasCreate, (input, context) =>
    operationResult(async () => ideaDetail(await (await repositoryFor(context)).createIdea(input))),
  );
  server.handle(ideasArchive, (input, context) =>
    operationResult(async () =>
      ideaDetail(await (await repositoryFor(context)).archiveIdea(input.id)),
    ),
  );
  server.handle(ideasRestore, (input, context) =>
    operationResult(async () =>
      ideaDetail(await (await repositoryFor(context)).restoreIdea(input.id)),
    ),
  );
  server.handle(captureGet, (input, context) =>
    operationResult(async () => (await repositoryFor(context)).getCaptureDraft(input.key)),
  );
  server.handle(captureSave, (input, context) =>
    operationResult(async () =>
      (await repositoryFor(context)).saveCaptureDraft(
        input.key,
        input.expectedRevision,
        input.draft,
      ),
    ),
  );
  server.handle(launchDraftGet, (input, context) =>
    operationResult(async () => (await repositoryFor(context, input.id)).getIdea(input.id).draft),
  );
  server.handle(launchDraftSave, (input, context) =>
    operationResult(async () =>
      (await repositoryFor(context)).saveLaunchDraft(input.id, input.expectedRevision, input.draft),
    ),
  );
  server.handle(workspaceGet, (input, context) =>
    operationResult(async () => {
      await repositoryFor(context);
      return resolveWorkspace(context.paseo, input.workspaceId);
    }),
  );
  server.handle(workspacesList, (input, context) =>
    operationResult(async () => {
      await repositoryFor(context);
      return listWorkspaces(context.paseo, input);
    }),
  );
  server.handle(providerChoices, (input, context) =>
    operationResult(async () => {
      await repositoryFor(context);
      return getProviderChoices(context.paseo, input);
    }),
  );

  function watch<Event>(
    context: { signal: AbortSignal; push: (event: Event) => Promise<void> },
    snapshot: (repository: IdeasRepository) => Event,
    failure: (error: OperationError) => Event,
    prepared: Promise<IdeasRepository>,
  ): void {
    const { push, signal } = context;
    void prepared.catch(() => undefined);
    if (closed || signal.aborted) return;
    let off: (() => void) | undefined;
    let stopped = false;
    let pushing = false;
    let latest: Event | undefined;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      latest = undefined;
      off?.();
      signal.removeEventListener("abort", stop);
      stops.delete(stop);
    };
    const send = (event: Event) => {
      if (stopped || signal.aborted) return;
      latest = event;
      if (pushing) return;
      pushing = true;
      void (async () => {
        try {
          while (!stopped && !signal.aborted && latest !== undefined) {
            const event = latest;
            latest = undefined;
            await push(event);
          }
        } catch {
          stop();
        } finally {
          pushing = false;
        }
      })();
    };
    stops.add(stop);
    signal.addEventListener("abort", stop, { once: true });
    void prepared
      .then((repository) => {
        if (stopped || closed || signal.aborted) return;
        const report = () => {
          try {
            send(snapshot(repository));
          } catch (error) {
            send(failure(operationError(error)));
          }
        };
        off = repository.watch(report);
        report();
      })
      .catch((error) => {
        if (!stopped) send(failure(operationError(error)));
      });
  }
  // Do not return a promise: settling one would close an SDK subscription.
  server.handle(ideasWatch, (input, context) => {
    watch(
      context,
      (repository) => ({ type: "snapshot" as const, ...listValue(repository, input) }),
      (error) => ({ type: "error" as const, error }),
      repositoryFor(context),
    );
  });
  server.handle(captureWatch, (input, context) => {
    watch(
      context,
      (repository) => ({
        type: "snapshot" as const,
        revision: repository.revision,
        draft: repository.getCaptureDraft(input.key),
      }),
      (error) => ({ type: "error" as const, error }),
      repositoryFor(context),
    );
  });
  server.handle(launchDraftWatch, (input, context) => {
    watch(
      context,
      (repository) => ({
        type: "snapshot" as const,
        revision: repository.revision,
        draft: repository.getIdea(input.id).draft,
      }),
      (error) => ({ type: "error" as const, error }),
      repositoryFor(context),
    );
  });
  return () => {
    closed = true;
    for (const stop of stops) stop();
  };
}
