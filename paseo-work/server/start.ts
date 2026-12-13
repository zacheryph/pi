/**
 * `work.ticket.start`: read the ticket now, build the prompt, make a worktree when asked, then
 * create the agent tagged with its ticket. Everything the client cannot be trusted with happens
 * here: the description and comments come from Jira fresh and bounded, never from the client.
 *
 * Failing is safe. Nothing is made before the settings are checked, the ticket is read and the
 * workspace is checked; the agent's create call comes last. When a new worktree was made and the
 * agent could not be, the answer says so and names the worktree (the sheet then points at it, so
 * a retry makes no second one).
 *
 * A new worktree gets a branch no other branch has. The daemon would otherwise cut a branch that
 * exists from that branch's tip (the new agent would inherit the old one's commits) and name the
 * new one after a lowercased slug; so Work looks the branches up (`branches.ts`), asks for a free
 * name, and reports the branch the new workspace really has, from its descriptor.
 */
import type {
  PaseoWorkspaceAgentCreateOptions,
  PaseoWorkspaceCreateOptions,
} from "@getpaseo/client";

import type { JiraSettings, JiraTicketDetail } from "../shared/jira.ts";
import {
  branchName,
  freeBranchName,
  needsFreshKey,
  TICKET_METADATA_KEY,
  type PromptResult,
  type StartResult,
  type workTicketStart,
} from "../shared/start.ts";
import type { JiraClient } from "./jira/types.ts";
import { JiraError } from "./jira/types.ts";
import { buildPrompt } from "./start-prompt.ts";
import type { z } from "zod";

/** The part of the plugin's `paseo` this needs: one workspace to check and run in, or a new one. */
export interface StartPaseo {
  workspaces: {
    ref(id: string): StartWorkspace;
    create(options: PaseoWorkspaceCreateOptions): Promise<StartWorkspace>;
  };
}
export interface StartWorkspace {
  readonly id: string;
  refresh(): Promise<{
    archivingAt?: string | null;
    archivedAt?: string | null;
    branch?: string | null;
  } | null>;
  agents: {
    create(options: PaseoWorkspaceAgentCreateOptions): Promise<{ id: string }>;
  };
}

export type StartInput = z.output<typeof workTicketStart.input>;

export interface StartDeps {
  paseo: StartPaseo;
  jira: Pick<JiraClient, "ticket">;
  /** The settings as read, and why they are invalid when they are. */
  settings: { settings: Pick<JiraSettings, "enabled" | "promptTemplate">; error: string | null };
  /** The names of every branch the project has, as far as Work can tell. */
  branches(projectId: string): Promise<string[]>;
  /**
   * The branch picked for each worktree request, by its idempotency key. A retry with the same
   * key (after a lost answer) must ask for the same branch: the daemon fingerprints the whole
   * request, and by then the first branch exists, so picking again would ask for `-2` and fail.
   */
  chosenBranches?: Map<string, string>;
}

/** How many worktree requests `chosenBranches` remembers. */
export const CHOSEN_BRANCHES_KEPT = 100;

function rememberBranch(chosen: Map<string, string> | undefined, key: string, branch: string) {
  if (!chosen) return;
  chosen.delete(key);
  chosen.set(key, branch);
  while (chosen.size > CHOSEN_BRANCHES_KEPT) chosen.delete(chosen.keys().next().value!);
}

type Failure = Extract<StartResult, { ok: false }>;

const errorText = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 500);

/** The agent's title: key and summary, kept short for the sidebar. */
export function agentTitle(key: string, summary: string): string {
  const title = summary.trim() ? `${key}: ${summary.trim()}` : key;
  return title.length > 120 ? `${title.slice(0, 119)}…` : title;
}

/** Settings that let Work act: Jira on, and a valid template. Otherwise what to tell the user. */
function settingsFailure(settings: StartDeps["settings"]): Failure | null {
  if (settings.error)
    return {
      ok: false,
      reason: "settings",
      message: `Work's Jira settings are invalid, so no agent was started: ${settings.error}`,
    };
  if (!settings.settings.enabled)
    return {
      ok: false,
      reason: "disabled",
      message: "Jira is switched off in Work's settings (Settings > Plugins > Work).",
    };
  return null;
}

async function readTicket(
  deps: Pick<StartDeps, "jira">,
  key: string,
): Promise<{ ticket: JiraTicketDetail } | Failure> {
  try {
    return { ticket: await deps.jira.ticket(key) };
  } catch (error) {
    if (error instanceof JiraError) {
      if (error.kind === "missing") return { ok: false, reason: "missing", message: error.message };
      if (error.kind === "signed-out")
        return { ok: false, reason: "signed-out", message: error.message };
    }
    return {
      ok: false,
      reason: "jira",
      message: `Could not read ${key} from Jira: ${errorText(error)}`,
    };
  }
}

/** `work.ticket.prompt`: the prompt a start would send now, without your own text. */
export async function previewPrompt(
  deps: Pick<StartDeps, "jira" | "settings">,
  key: string,
): Promise<PromptResult> {
  const blocked = settingsFailure(deps.settings);
  if (blocked) return blocked;
  const read = await readTicket(deps, key);
  if ("ok" in read) return read;
  return { ok: true, prompt: buildPrompt(deps.settings.settings.promptTemplate, read.ticket, "") };
}

export async function startTicketAgent(deps: StartDeps, input: StartInput): Promise<StartResult> {
  const { paseo } = deps;
  const fail = (
    reason: Failure["reason"],
    message: string,
    worktree?: { workspaceId: string; branch?: string },
    freshKey = false,
  ): StartResult => ({
    ok: false,
    reason,
    message,
    ...(freshKey ? { freshKey } : {}),
    ...(worktree?.workspaceId ? { workspaceId: worktree.workspaceId } : {}),
    ...(worktree?.branch ? { branch: worktree.branch } : {}),
  });

  const blocked = settingsFailure(deps.settings);
  if (blocked) return blocked;
  const read = await readTicket(deps, input.key);
  if ("ok" in read) return read;
  const { ticket } = read;
  const prompt = buildPrompt(deps.settings.settings.promptTemplate, ticket, input.extra);
  const base = {
    config: { provider: `${input.provider}/${input.model}` },
    prompt,
    title: agentTitle(ticket.key, ticket.summary),
    metadata: { [TICKET_METADATA_KEY]: ticket.key },
  };

  let workspace: StartWorkspace;
  let branch: string | undefined;
  let requested: string | undefined;
  if (input.placement.kind === "current") {
    workspace = paseo.workspaces.ref(input.placement.workspaceId);
    let found;
    try {
      found = await workspace.refresh();
    } catch (error) {
      return fail("workspace", `Could not read the workspace: ${errorText(error)}`);
    }
    if (!found || found.archivedAt || found.archivingAt)
      return fail("workspace", "That workspace is gone or being archived. Choose another one.");
  } else {
    const { projectId } = input.placement;
    const workspaceKey = `${input.idempotencyKey}:workspace`;
    requested = deps.chosenBranches?.get(workspaceKey);
    if (requested === undefined) {
      let existing: string[];
      try {
        existing = await deps.branches(projectId);
      } catch (error) {
        return fail("worktree", `Could not list the project's branches: ${errorText(error)}`);
      }
      requested = freeBranchName(
        input.placement.branch ?? branchName(ticket.key, ticket.summary),
        existing,
      );
      rememberBranch(deps.chosenBranches, workspaceKey, requested);
    }
    try {
      workspace = await paseo.workspaces.create({
        idempotencyKey: workspaceKey,
        source: {
          kind: "worktree",
          projectId,
          action: "branch-off",
          branchName: requested,
        },
      });
    } catch (error) {
      return needsFreshKey(error)
        ? fail(
            "worktree",
            `Could not create the worktree ${requested}: ${errorText(error)}. A worktree may already exist for it; look in your workspaces before starting again.`,
            undefined,
            true,
          )
        : fail("worktree", `Could not create the worktree ${requested}: ${errorText(error)}`);
    }
    // What the daemon made is what counts: it may have named the branch differently.
    try {
      branch = (await workspace.refresh())?.branch ?? requested;
    } catch {
      branch = requested;
    }
  }

  try {
    const agent = await workspace.agents.create({
      ...base,
      idempotencyKey: `${input.idempotencyKey}:agent`,
    });
    return {
      ok: true,
      agentId: agent.id,
      workspaceId: workspace.id,
      ...(branch ? { branch } : {}),
      ...(branch && requested && branch !== requested ? { requestedBranch: requested } : {}),
    };
  } catch (error) {
    // The daemon would refuse or replay the same key for good: the retry takes a new one, and
    // the message says an agent may already be there.
    const fresh = needsFreshKey(error);
    const maybe = fresh
      ? " An agent may already have been started: look in the workspace's agents before starting again."
      : "";
    return branch
      ? fail(
          "agent",
          `The worktree ${branch} was created, but the agent could not be started: ${errorText(error)}.${maybe} It is now selected: try again to start the agent there.`,
          { workspaceId: workspace.id, branch },
          fresh,
        )
      : fail("agent", `Could not start the agent: ${errorText(error)}.${maybe}`, undefined, fresh);
  }
}
