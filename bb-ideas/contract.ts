// The Ideas RPC surface, shared by server.ts and the React slots. The live query
// hooks need the contract value, so this module stays free of server code.
import { defineRpcContract, type NewThreadRequest } from "@get-bb/plugin-sdk";
import { z } from "zod";

/** The longest idea text the store accepts, in characters. */
export const MAX_IDEA_TEXT = 4000;

/** A saved idea. `projectId` is null for an idea captured without a project. */
export interface Idea {
  id: string;
  text: string;
  projectId: string | null;
  createdAt: number;
  /** The thread started from this idea, once bb returned it. */
  threadId: string | null;
  startedAt: number | null;
  /** A thread is being created for it right now: it offers no second launch. */
  starting: boolean;
  /** When the launch in progress began, while `starting`. */
  claimedAt: number | null;
  /** When it was archived: by hand, or because bb archived its thread. */
  archivedAt: number | null;
}

/** How many archived ideas the Archived tab shows at a time. */
export const ARCHIVED_PAGE = 10;

/** How long a launch may run before the page offers to check on it. */
export const STALE_LAUNCH_MS = 2 * 60_000;

/** A project an idea can be captured for, as bb names it now. */
export interface ProjectChoice {
  id: string;
  name: string;
}

const ideaText = z
  .string()
  .transform((text) => text.trim())
  .pipe(z.string().min(1, "Write the idea first.").max(MAX_IDEA_TEXT));
const id = z.string().min(1).max(200);

export const IDEAS_TAG = "ideas";
export const PROJECTS_TAG = "projects";

export const rpcContract = defineRpcContract({
  /**
   * Ideas not yet started, newest first, and started ideas, last started
   * first, neither archived; and how many are archived.
   */
  ideas: {
    input: z.null(),
    output: z.object({
      notStarted: z.array(z.custom<Idea>()),
      started: z.array(z.custom<Idea>()),
      archivedCount: z.number(),
    }),
    tags: () => [IDEAS_TAG],
  },
  /** The newest `limit` archived ideas, last archived first. */
  archived: {
    input: z.object({ limit: z.number().int().min(1).max(1000) }).strict(),
    output: z.object({ ideas: z.array(z.custom<Idea>()) }),
    tags: () => [IDEAS_TAG],
  },
  /**
   * bb's projects without the personal one, for the capture form, row labels and
   * the start picker; `personalProjectId` is where "No project" threads go.
   */
  projects: {
    input: z.null(),
    output: z.object({
      projects: z.array(z.custom<ProjectChoice>()),
      personalProjectId: z.string().nullable(),
    }),
    tags: () => [PROJECTS_TAG],
  },
  /** Saves a new idea; blank text is refused. */
  create: {
    input: z.object({ text: ideaText, projectId: id.nullable() }).strict(),
    output: z.object({ idea: z.custom<Idea>() }),
  },
  /**
   * Starts the idea's thread from bb's composer request. Refused with
   * `conflict` when the idea already has a thread or is being started.
   */
  start: {
    input: z
      .object({
        ideaId: id,
        request: z.custom<NewThreadRequest>(
          (value) => typeof value === "object" && value !== null && !Array.isArray(value),
          "Expected bb's new-thread request.",
        ),
      })
      .strict(),
    output: z.object({ threadId: z.string() }),
  },
  /**
   * Settles a launch that has run longer than `STALE_LAUNCH_MS`: records the
   * thread bb made for the idea, or frees the idea to start again when there is
   * none. Refused with `conflict` while the launch is younger than that.
   */
  recover: {
    input: z.object({ ideaId: id }).strict(),
    output: z.object({ threadId: z.string().nullable() }),
  },
  /** Moves an idea to Archived. Refused with `conflict` while it is being started. */
  archive: {
    input: z.object({ ideaId: id }).strict(),
    output: z.object({}),
  },
  /** Moves an archived idea back to Not Started or Started. */
  restore: {
    input: z.object({ ideaId: id }).strict(),
    output: z.object({}),
  },
});
