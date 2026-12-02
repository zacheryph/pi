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

/** The part of the plugin's `paseo` API this reads. */
export interface AgentSource {
  agents: {
    list(): Promise<{ entries: readonly { agent: AgentFacts }[] }>;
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
 */
export function trackPersonalPiAgents(
  source: AgentSource,
  add: (agent: PersonalPiAgent) => { remove(): void },
): () => void {
  const added = new Map<string, { workspaceId: string; remove(): void }>();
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
    if (update.kind === "upsert") see(update.agent);
    else drop(update.agentId);
  });
  source.agents.list().then(
    ({ entries }) => {
      for (const { agent } of entries) see(agent);
    },
    () => undefined,
  );
  return () => {
    stopped = true;
    unsubscribe();
    for (const id of [...added.keys()]) drop(id);
  };
}
