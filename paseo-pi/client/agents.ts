/**
 * Which agents on the client's host run on Personal Pi, kept current while the plugin runs, so
 * the client can give exactly those agents something (the Pi panel's composer pill).
 */

/** The provider id of Personal Pi (`server/provider.ts`'s `PROVIDER_ID`). */
export const PERSONAL_PI = "personal-pi";

/** The fields of an agent snapshot this needs. */
export interface AgentFacts {
  id: string;
  provider: string;
  workspaceId?: string | undefined;
}

/** A Personal Pi agent and the workspace it belongs to. */
export interface PersonalPiAgent {
  id: string;
  workspaceId: string;
}

/** One page of the host's agents, as `paseo.agents.list` answers. */
export interface AgentPage {
  entries: readonly { agent: AgentFacts }[];
  pageInfo?: { nextCursor: string | null; hasMore: boolean };
}

/** How many agents one `list` page asks for. */
export const AGENT_PAGE = 200;

/** The part of the plugin's `paseo` API this reads. */
export interface AgentSource {
  agents: {
    list(options?: { page?: { limit: number; cursor?: string } }): Promise<AgentPage>;
    subscribe(
      handler: (
        update: { kind: "upsert"; agent: AgentFacts } | { kind: "remove"; agentId: string },
      ) => void,
    ): () => void;
  };
}

/**
 * Calls `add` once for each Personal Pi agent the host has now or gains later, and removes what
 * it returned when the agent goes or the tracking stops. Returns the function that stops it.
 *
 * The list is read page by page while updates already arrive; an update is newer than any page,
 * so an agent an update named (upserted or removed) is not taken from the list after it.
 */
export function trackPersonalPiAgents(
  source: AgentSource,
  add: (agent: PersonalPiAgent) => { remove(): void },
): () => void {
  const added = new Map<string, { workspaceId: string; remove(): void }>();
  /** Agents an update has named: their listed snapshots are older. */
  const updated = new Set<string>();
  let stopped = false;
  const drop = (id: string) => {
    added.get(id)?.remove();
    added.delete(id);
  };
  const see = (agent: AgentFacts) => {
    if (stopped) return;
    const workspaceId = agent.provider === PERSONAL_PI ? agent.workspaceId : undefined;
    const held = added.get(agent.id);
    if (held && held.workspaceId === workspaceId) return;
    drop(agent.id);
    if (!workspaceId) return;
    try {
      added.set(agent.id, { workspaceId, ...add({ id: agent.id, workspaceId }) });
    } catch {
      // A registration Paseo refuses (an unknown workspace) leaves the agent without one.
    }
  };
  const unsubscribe = source.agents.subscribe((update) => {
    if (stopped) return;
    if (update.kind === "upsert") {
      updated.add(update.agent.id);
      see(update.agent);
    } else {
      updated.add(update.agentId);
      drop(update.agentId);
    }
  });
  const listAll = async () => {
    let cursor: string | undefined;
    // Bounded: a host that keeps answering `hasMore` with the same cursor can't loop forever.
    for (let pages = 0; pages < 1_000 && !stopped; pages += 1) {
      const page = await source.agents.list({
        page: { limit: AGENT_PAGE, ...(cursor === undefined ? {} : { cursor }) },
      });
      for (const { agent } of page.entries) if (!updated.has(agent.id)) see(agent);
      const next = page.pageInfo?.hasMore ? page.pageInfo.nextCursor : null;
      if (!next || next === cursor) return;
      cursor = next;
    }
  };
  listAll().catch(() => undefined);
  return () => {
    stopped = true;
    unsubscribe();
    for (const id of [...added.keys()]) drop(id);
  };
}
