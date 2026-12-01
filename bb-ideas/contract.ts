// The Ideas RPC surface, shared by server.ts and the React slots. The live query
// hooks need the contract value, so this module stays free of server code.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

/** The longest idea text the store accepts, in characters. */
export const MAX_IDEA_TEXT = 4000;

/** A saved idea. `projectId` is null for an idea captured without a project. */
export interface Idea {
  id: string;
  text: string;
  projectId: string | null;
  createdAt: number;
}

/** A project an idea can be captured for, as bb names it now. */
export interface ProjectChoice {
  id: string;
  name: string;
}

const ideaText = z
  .string()
  .transform((text) => text.trim())
  .pipe(z.string().min(1, "Write the idea first.").max(MAX_IDEA_TEXT));
const projectId = z.string().min(1).max(200).nullable();

export const IDEAS_TAG = "ideas";
export const PROJECTS_TAG = "projects";

export const rpcContract = defineRpcContract({
  /** Ideas not yet started, newest first. */
  ideas: {
    input: z.null(),
    output: z.object({ ideas: z.array(z.custom<Idea>()) }),
    tags: () => [IDEAS_TAG],
  },
  /** bb's projects, without the personal one, for the capture form and row labels. */
  projects: {
    input: z.null(),
    output: z.object({ projects: z.array(z.custom<ProjectChoice>()) }),
    tags: () => [PROJECTS_TAG],
  },
  /** Saves a new idea; blank text is refused. */
  create: {
    input: z.object({ text: ideaText, projectId }).strict(),
    output: z.object({ idea: z.custom<Idea>() }),
  },
});
