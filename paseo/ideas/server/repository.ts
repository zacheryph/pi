import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  captureDraftInputSchema,
  captureKeySchema,
  ideaTextSchema,
  launchDraftInputSchema,
  launchIntentInputSchema,
  launchStatusSchema,
  placementSchema,
  repositoryStateSchema,
  type CaptureDraft,
  type CaptureDraftInput,
  type Idea,
  type IdeaListState,
  type LaunchDraft,
  type LaunchDraftInput,
  type LaunchIntent,
  type LaunchIntentInput,
  type LaunchStatus,
  type Placement,
  type RepositoryState,
} from "../shared/models.ts";
import { ideasDirectory, replaceStateFile } from "./files.ts";

export class IdeasError extends Error {
  constructor(
    public readonly code: "not_found" | "conflict" | "invalid_transition" | "storage" | "closed",
    message: string,
  ) {
    super(message);
    this.name = "IdeasError";
  }
}
export class DraftConflictError extends IdeasError {
  constructor(public readonly currentRevision: number) {
    super("conflict", "This draft changed on another client. Reload it or reapply your edits.");
  }
}
export interface RepositoryOptions {
  directory?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  uuid?: () => string;
  /** Storage boundary: a failure may have happened after rename, so mutations then fail closed. */
  persist?: (file: string, contents: string) => Promise<void>;
}
export interface LaunchObservation {
  presence: "present" | "archived" | "missing" | "workspace-archived";
  archivedAt?: string;
}
export interface IdeaPage {
  ideas: Idea[];
  nextCursor: string | null;
}
export interface IdeasRepository {
  readonly file: string;
  readonly revision: number;
  counts(): { notStarted: number; started: number; archived: number };
  /** Server-only complete state. RPCs must expose bounded projections. */
  snapshot(): RepositoryState;
  getIdea(id: string): Idea;
  listIdeas(input: { state: IdeaListState; cursor?: string | null; limit?: number }): IdeaPage;
  getCaptureDraft(key: string): CaptureDraft;
  createIdea(input: {
    text: string;
    placement?: Placement;
    captureKey?: string;
    captureRevision?: number;
  }): Promise<Idea>;
  saveCaptureDraft(
    key: string,
    expectedRevision: number,
    input: CaptureDraftInput,
  ): Promise<CaptureDraft>;
  saveLaunchDraft(
    id: string,
    expectedRevision: number,
    input: LaunchDraftInput,
  ): Promise<LaunchDraft>;
  archiveIdea(id: string): Promise<Idea>;
  /** Host reconciliation only: archive a known matching linked agent, even during recovery. */
  archiveLinkedIdea(id: string, agentId: string): Promise<Idea>;
  restoreIdea(id: string): Promise<Idea>;
  claimLaunch(
    id: string,
    expectedDraftRevision: number,
    input: LaunchIntentInput,
  ): Promise<LaunchIntent>;
  settleLaunch(
    id: string,
    agentId: string,
    status: LaunchStatus,
    error?: string | null,
  ): Promise<LaunchIntent>;
  observeLaunch(
    id: string,
    agentId: string,
    observation: LaunchObservation,
    expectedRevision?: number,
  ): Promise<LaunchIntent>;
  watch(listener: (revision: number) => void): () => void;
  flush(): Promise<void>;
  close(): Promise<void>;
}

const clone = <T>(value: T): T => structuredClone(value);
const revisionSchema = z.number().int().nonnegative();
const emptyCapture = (): CaptureDraft => ({
  text: "",
  placement: { projectId: null, workspaceId: null },
  revision: 0,
  updatedAt: null,
});
const isMissingFile = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/** One repository per plugin process; all read/modify/write transactions share its queue. */
export async function openIdeasRepository(
  options: RepositoryOptions = {},
): Promise<IdeasRepository> {
  const file = join(options.directory ?? ideasDirectory(options.env), "state.json");
  const now = options.now ?? Date.now;
  const uuid = options.uuid ?? randomUUID;
  const persist = options.persist ?? replaceStateFile;
  let state: RepositoryState;
  try {
    state = repositoryStateSchema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if (!isMissingFile(error)) {
      throw new IdeasError(
        "storage",
        `Cannot read Ideas state at ${file}; the existing file was preserved. ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    state = { version: 1, revision: 0, ideas: {}, captureDrafts: {} };
  }
  let queue: Promise<void> = Promise.resolve();
  let closing = false;
  let fault: IdeasError | null = null;
  const listeners = new Set<(revision: number) => void>();
  const find = (data: RepositoryState, id: string): Idea => {
    const idea = Object.hasOwn(data.ideas, id) ? data.ideas[id] : undefined;
    if (!idea) throw new IdeasError("not_found", "This idea no longer exists.");
    return idea;
  };
  function mutate<T>(change: (data: RepositoryState) => T, skipUnchanged = false): Promise<T> {
    if (closing) return Promise.reject(new IdeasError("closed", "The Ideas repository is closed."));
    const result = queue.then(async () => {
      if (fault) throw fault;
      const next = clone(state);
      const value = change(next);
      if (skipUnchanged && JSON.stringify(next) === JSON.stringify(state)) return clone(value);
      next.revision++;
      const validated = repositoryStateSchema.parse(next);
      try {
        await persist(file, `${JSON.stringify(validated)}\n`);
      } catch (error) {
        fault = new IdeasError(
          "storage",
          `Ideas could not save its server state. Reopen the repository before retrying. ${error instanceof Error ? error.message : String(error)}`,
        );
        throw fault;
      }
      state = validated;
      for (const listener of listeners) {
        // A subscriber cannot turn an acknowledged write into a failed mutation.
        try {
          listener(state.revision);
        } catch {
          /* The subscriber owns its errors. */
        }
      }
      return clone(value);
    });
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  const requireDraftRevision = (actual: number, expected: number): void => {
    revisionSchema.parse(expected);
    if (actual !== expected) throw new DraftConflictError(actual);
  };
  const archive = (id: string, archived: boolean, linkedAgentId?: string): Promise<Idea> =>
    mutate((next) => {
      const idea = find(next, id);
      if (linkedAgentId !== undefined && idea.launch?.request.agentId !== linkedAgentId)
        throw new IdeasError("conflict", "The archived host agent does not match this idea.");
      if (
        archived &&
        linkedAgentId === undefined &&
        (idea.launch?.status === "pending" || idea.launch?.status === "uncertain")
      )
        throw new IdeasError(
          "invalid_transition",
          "Resolve this launch before archiving the idea.",
        );
      const timestamp = now();
      idea.archivedAt = archived ? (idea.archivedAt ?? timestamp) : null;
      if (!archived) idea.restoredAt = timestamp;
      if (idea.launch) idea.launch.revision++;
      idea.updatedAt = timestamp;
      return idea;
    });
  const repository: IdeasRepository = {
    file,
    get revision() {
      return state.revision;
    },
    counts() {
      const counts = { notStarted: 0, started: 0, archived: 0 };
      for (const idea of Object.values(state.ideas)) {
        if (idea.archivedAt !== null) counts.archived++;
        else if (idea.launch?.status === "started" || idea.launch?.status === "missing")
          counts.started++;
        else counts.notStarted++;
      }
      return counts;
    },
    snapshot: () => clone(state),
    getIdea: (id) => clone(find(state, id)),
    listIdeas({ state: selection, cursor, limit = 50 }) {
      z.enum(["not-started", "started", "archived"]).parse(selection);
      z.number().int().min(1).max(100).parse(limit);
      const ideas = Object.values(state.ideas)
        .filter((idea) =>
          selection === "archived"
            ? idea.archivedAt !== null
            : idea.archivedAt === null &&
              (selection === "started") ===
                (idea.launch?.status === "started" || idea.launch?.status === "missing"),
        )
        .sort(
          (a, b) =>
            (selection === "archived"
              ? b.archivedAt! - a.archivedAt!
              : b.createdAt - a.createdAt) || b.id.localeCompare(a.id),
        );
      const index = cursor ? ideas.findIndex((idea) => idea.id === cursor) : -1;
      if (cursor && index < 0)
        throw new IdeasError("conflict", "The Ideas list changed. Reload this page.");
      const page = ideas.slice(index + 1, index + 1 + limit);
      return {
        ideas: clone(page),
        nextCursor: index + 1 + limit < ideas.length ? page.at(-1)!.id : null,
      };
    },
    getCaptureDraft(key) {
      captureKeySchema.parse(key);
      return clone(state.captureDrafts[key] ?? emptyCapture());
    },
    createIdea(input) {
      const text = ideaTextSchema.parse(input.text);
      const placement = placementSchema.parse(input.placement ?? {});
      if ((input.captureKey === undefined) !== (input.captureRevision === undefined))
        throw new IdeasError(
          "conflict",
          "Saving a captured idea requires its draft key and revision.",
        );
      if (input.captureKey !== undefined) captureKeySchema.parse(input.captureKey);
      return mutate((next) => {
        if (input.captureKey !== undefined) {
          const draft = next.captureDrafts[input.captureKey] ?? emptyCapture();
          requireDraftRevision(draft.revision, input.captureRevision!);
          next.captureDrafts[input.captureKey] = {
            ...emptyCapture(),
            revision: draft.revision + 1,
            updatedAt: null,
          };
        }
        const timestamp = now();
        const id = uuid();
        if (next.ideas[id]) throw new IdeasError("conflict", "An idea already has that identity.");
        const idea: Idea = {
          id,
          text,
          placement,
          createdAt: timestamp,
          updatedAt: timestamp,
          archivedAt: null,
          restoredAt: null,
          launch: null,
          draft: {
            revision: 0,
            prompt: text,
            title: text.split("\n")[0]!.slice(0, 200),
            workspaceId: placement.workspaceId,
            provider: null,
            model: null,
            modeId: null,
            thinkingOptionId: null,
            options: {},
            updatedAt: timestamp,
          },
        };
        next.ideas[id] = idea;
        return idea;
      });
    },
    saveCaptureDraft(key, expectedRevision, input) {
      captureKeySchema.parse(key);
      const data = captureDraftInputSchema.parse(input);
      return mutate((next) => {
        const previous = next.captureDrafts[key] ?? emptyCapture();
        requireDraftRevision(previous.revision, expectedRevision);
        const draft = { ...data, revision: previous.revision + 1, updatedAt: now() };
        next.captureDrafts[key] = draft;
        return draft;
      });
    },
    saveLaunchDraft(id, expectedRevision, input) {
      const data = launchDraftInputSchema.parse(input);
      return mutate((next) => {
        const idea = find(next, id);
        requireDraftRevision(idea.draft.revision, expectedRevision);
        if (idea.archivedAt !== null || idea.launch)
          throw new IdeasError(
            "invalid_transition",
            "An archived or claimed idea cannot change its launch draft.",
          );
        idea.draft = { ...data, revision: idea.draft.revision + 1, updatedAt: now() };
        idea.updatedAt = idea.draft.updatedAt;
        return idea.draft;
      });
    },
    archiveIdea: (id) => archive(id, true),
    archiveLinkedIdea: (id, agentId) => archive(id, true, agentId),
    restoreIdea: (id) => archive(id, false),
    claimLaunch(id, expectedDraftRevision, input) {
      const data = launchIntentInputSchema.parse(input);
      return mutate((next) => {
        const idea = find(next, id);
        if (idea.archivedAt !== null)
          throw new IdeasError("invalid_transition", "Restore this idea before starting an agent.");
        if (idea.launch) return idea.launch;
        requireDraftRevision(idea.draft.revision, expectedDraftRevision);
        const timestamp = now();
        idea.launch = {
          ...data,
          revision: 0,
          host: { presence: "unknown", agentArchivedAt: null, workspaceArchivedAt: null },
          status: "pending",
          error: null,
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        idea.updatedAt = timestamp;
        return idea.launch;
      });
    },
    settleLaunch(id, agentId, status, error = null) {
      launchStatusSchema.parse(status);
      if (error !== null) z.string().max(4_000).parse(error);
      return mutate((next) => {
        const idea = find(next, id);
        if (!idea.launch || idea.launch.request.agentId !== agentId)
          throw new IdeasError(
            "conflict",
            "This launch identity does not match the saved attempt.",
          );
        if (
          (idea.launch.status === "started" || idea.launch.status === "missing") &&
          (status === "pending" || status === "uncertain")
        )
          throw new IdeasError(
            "invalid_transition",
            "A settled launch cannot become uncertain again.",
          );
        if (status === "pending" && idea.launch.status !== "pending")
          throw new IdeasError(
            "invalid_transition",
            "An attempted launch cannot become unsubmitted again.",
          );
        if (idea.launch.status === status && idea.launch.error === error) return idea.launch;
        idea.launch.revision++;
        idea.launch.status = status;
        idea.launch.error = error;
        idea.launch.updatedAt = now();
        idea.updatedAt = idea.launch.updatedAt;
        return idea.launch;
      });
    },
    observeLaunch(id, agentId, observation, expectedRevision) {
      z.object({
        presence: z.enum(["present", "archived", "missing", "workspace-archived"]),
        archivedAt: z.string().max(200).optional(),
      })
        .strict()
        .parse(observation);
      if (expectedRevision !== undefined) revisionSchema.parse(expectedRevision);
      return mutate((next) => {
        const idea = find(next, id);
        const launch = idea.launch;
        if (!launch || launch.request.agentId !== agentId)
          throw new IdeasError("conflict", "The observed host identity does not match this idea.");
        if (expectedRevision !== undefined && launch.revision !== expectedRevision) return launch;
        const before = JSON.stringify(launch);
        const timestamp = now();
        const newerThanRestore = (hostTimestamp: string | undefined) =>
          idea.restoredAt === null ||
          (hostTimestamp !== undefined &&
            Number.isFinite(Date.parse(hostTimestamp)) &&
            Date.parse(hostTimestamp) > idea.restoredAt);
        let archive = false;
        if (observation.presence === "present") {
          launch.host.presence = "present";
          launch.status = "started";
          launch.error = null;
        } else if (observation.presence === "archived") {
          const archivedAt = observation.archivedAt ?? "unknown";
          archive =
            archivedAt !== launch.host.agentArchivedAt && newerThanRestore(observation.archivedAt);
          launch.host.agentArchivedAt = archivedAt;
          launch.host.presence = "archived";
          launch.status = "started";
          launch.error = null;
        } else if (observation.presence === "workspace-archived") {
          const archivedAt = observation.archivedAt ?? "unknown";
          archive =
            archivedAt !== launch.host.workspaceArchivedAt &&
            newerThanRestore(observation.archivedAt);
          launch.host.workspaceArchivedAt = archivedAt;
          launch.host.presence = "archived";
        } else if (launch.status === "started" || launch.status === "missing") {
          archive = launch.host.presence !== "missing" && launch.host.presence !== "archived";
          launch.host.presence = "missing";
          launch.status = "missing";
          launch.error = "The linked agent is no longer available.";
        } else {
          launch.status = "uncertain";
          launch.error =
            "No agent is confirmed yet. Recover this saved launch before trying another request.";
        }
        if (archive) idea.archivedAt ??= timestamp;
        if (JSON.stringify(launch) !== before || archive) {
          launch.revision++;
          launch.updatedAt = timestamp;
          idea.updatedAt = timestamp;
        }
        return launch;
      }, true);
    },
    watch(listener) {
      if (closing) throw new IdeasError("closed", "The Ideas repository is closed.");
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async flush() {
      await queue;
      if (fault) throw fault;
    },
    async close() {
      closing = true;
      listeners.clear();
      await queue;
      if (fault) throw fault;
    },
  };
  return repository;
}
