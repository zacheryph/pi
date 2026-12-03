/**
 * Reopening a stopped Personal Pi agent from the plugin's RPC, so an action on one of its saved
 * attention items can run.
 *
 * The provider cannot open a session itself: Paseo opens one when someone needs the agent. A
 * plugin's RPC handler has the daemon's API (`context.paseo`), and reading an agent's timeline
 * is what makes the daemon load a stopped agent (`fetch_agent_timeline_request` runs its
 * `ensureAgentLoaded`), as opening it in a client does: `session.open` with the agent's
 * persistence and no prompt, so Pi resumes its session and runs no turn. The agent is checked
 * first (`fetch_agent_request` loads nothing): it must exist, run on Personal Pi and not be
 * archived.
 */
import type { PluginHandlerContext } from "@getpaseo/plugin/server";

import { PROVIDER_ID } from "./provider.js";

type PaseoApi = PluginHandlerContext["paseo"];

export type ReopenResult = { ok: true } | { ok: false; error: string };

/** Reopens a stopped agent through the daemon; resolves once Paseo has opened its session. */
export type Reopen = (agentId: string, paseo: PaseoApi) => Promise<ReopenResult>;

export const reopenAgent: Reopen = async (agentId, paseo) => {
  const handle = paseo.agents.ref(agentId);
  const found = await handle.refresh();
  if (!found) return { ok: false, error: `Agent ${agentId} does not exist.` };
  if (found.agent.provider !== PROVIDER_ID)
    return { ok: false, error: `Agent ${agentId} does not run on Personal Pi.` };
  if (found.agent.archivedAt) return { ok: false, error: `Agent ${agentId} is archived.` };
  await handle.timeline.refetch({ limit: 1 });
  return { ok: true };
};
