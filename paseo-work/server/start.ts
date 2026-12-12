/**
 * `work.ticket.start`: read the ticket now, build the prompt, make a worktree when asked, then
 * create the agent tagged with its ticket. Everything the client cannot be trusted with happens
 * here: the description and comments come from Jira fresh and bounded, never from the client.
 *
 * Failing is safe. Nothing is made before the ticket is read and the workspace is checked; the
 * agent's create call comes last. When a new worktree was made and the agent could not be, the
 * answer says so and names the worktree, and a retry with the same idempotency key reuses it (the
 * daemon returns the workspace it already made for that key) instead of making a second one.
 */
import type {
  PaseoWorkspaceCreateOptions,
  PaseoWorkspaceAgentCreateOptions,
} from "@getpaseo/client";

import type { JiraSettings } from "../shared/jira.ts";
import {
  branchName,
  TICKET_METADATA_KEY,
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
  refresh(): Promise<{ archivingAt?: string | null; archivedAt?: string | null } | null>;
  agents: {
    create(options: PaseoWorkspaceAgentCreateOptions): Promise<{ id: string }>;
  };
}

export type StartInput = z.output<typeof workTicketStart.input>;

const errorText = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 500);

/** The agent's title: key and summary, kept short for the sidebar. */
export function agentTitle(key: string, summary: string): string {
  const title = summary.trim() ? `${key}: ${summary.trim()}` : key;
  return title.length > 120 ? `${title.slice(0, 119)}…` : title;
}

export async function startTicketAgent(
  deps: {
    paseo: StartPaseo;
    jira: Pick<JiraClient, "ticket">;
    settings: () => Pick<JiraSettings, "promptTemplate">;
  },
  input: StartInput,
): Promise<StartResult> {
  const { paseo } = deps;
  const fail = (
    reason: Extract<StartResult, { ok: false }>["reason"],
    message: string,
    workspaceId?: string,
  ): StartResult => ({ ok: false, reason, message, ...(workspaceId ? { workspaceId } : {}) });

  let ticket;
  try {
    ticket = await deps.jira.ticket(input.key);
  } catch (error) {
    if (error instanceof JiraError) {
      if (error.kind === "missing") return fail("missing", error.message);
      if (error.kind === "signed-out") return fail("signed-out", error.message);
    }
    return fail("jira", `Could not read ${input.key} from Jira: ${errorText(error)}`);
  }
  const prompt = buildPrompt(deps.settings().promptTemplate, ticket, input.extra);
  const base = {
    config: { provider: `${input.provider}/${input.model}` },
    prompt,
    title: agentTitle(ticket.key, ticket.summary),
    metadata: { [TICKET_METADATA_KEY]: ticket.key },
  };

  let workspace: StartWorkspace;
  let branch: string | undefined;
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
    branch = input.placement.branch ?? branchName(ticket.key, ticket.summary);
    try {
      workspace = await paseo.workspaces.create({
        idempotencyKey: `${input.idempotencyKey}:workspace`,
        source: {
          kind: "worktree",
          projectId: input.placement.projectId,
          action: "branch-off",
          branchName: branch,
        },
      });
    } catch (error) {
      return fail("worktree", `Could not create the worktree ${branch}: ${errorText(error)}`);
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
    };
  } catch (error) {
    return branch
      ? fail(
          "agent",
          `The worktree ${branch} was created, but the agent could not be started: ${errorText(error)}. Try again to use it.`,
          workspace.id,
        )
      : fail("agent", `Could not start the agent: ${errorText(error)}`);
  }
}
