/** What the sidebar asks its server part for: the calls Paseo's plugin SDK does not offer. */
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const workspaceId = z.string().min(1).max(200);
const done = z.object({});

/** The most archived workspaces one list holds, latest archive first. */
export const ARCHIVE_LIMIT = 100;

const archivedWorkspace = z.object({
  id: z.string(),
  title: z.string(),
  project: z.string(),
  archivedAt: z.string(),
});
export type ArchivedWorkspace = z.infer<typeof archivedWorkspace>;

/** This host's id: only its own workspaces can be undone and restored from here. */
export const hostGet = defineRpc({
  name: "host.get",
  input: z.object({}),
  output: z.object({ hostId: z.string().nullable() }),
});

export const archiveList = defineRpc({
  name: "archive.list",
  input: z.object({}),
  output: z.object({ workspaces: z.array(archivedWorkspace), more: z.boolean() }),
});

/** Takes back the latest archive: the workspace, and the agents that archive took down. */
export const archiveUndo = defineRpc({
  name: "archive.undo",
  input: z.object({ workspaceId }),
  output: done,
});

export const archiveRestore = defineRpc({
  name: "archive.restore",
  input: z.object({ workspaceId }),
  output: done,
});

const worktreePlan = z.object({
  /** Merged and clean, so removed once Undo has passed. */
  removes: z.number(),
  keeps: z.number(),
  /** Why the kept ones stay, each reason once; none when cleaning up is turned off. */
  reasons: z.array(z.string()),
});
export type WorktreePlan = z.infer<typeof worktreePlan>;

/** What becomes of the worktrees of a workspace that was archived just now. */
export const archiveWorktrees = defineRpc({
  name: "archive.worktrees",
  input: z.object({ workspaceId }),
  output: worktreePlan,
});

const project = z.object({
  /** The directory's name under `projects/`. */
  slug: z.string(),
  directory: z.string(),
  name: z.string(),
  purpose: z.string(),
  repos: z.array(z.string()),
  parked: z.boolean(),
});
export type Project = z.infer<typeof project>;

const homebase = z.object({
  directory: z.string(),
  /** False until the directory holds a Homebase. */
  ready: z.boolean(),
  projects: z.array(project),
});
export type Homebase = z.infer<typeof homebase>;

export const homebaseGet = defineRpc({
  name: "homebase.get",
  input: z.object({}),
  output: homebase,
});

/** Creates the Homebase directory; what is already there is left as it is. */
export const homebaseSetUp = defineRpc({
  name: "homebase.set_up",
  input: z.object({}),
  output: homebase,
});

export const projectCreate = defineRpc({
  name: "project.create",
  input: z.object({
    name: z.string().trim().min(1).max(80),
    purpose: z.string().trim().max(400),
  }),
  output: project,
});

/** Opens a new workspace in a project's directory, or in Homebase itself with no `slug`. */
export const workspaceCreate = defineRpc({
  name: "workspace.create",
  input: z.object({ slug: z.string().min(1).max(200).nullable() }),
  output: z.object({ workspaceId: z.string() }),
});
