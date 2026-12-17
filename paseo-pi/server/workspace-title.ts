/**
 * Titles an agent's Paseo workspace with the name Pi gives its session (pi-tldr names a new
 * session after its first prompt, and `/tldr` can name it again).
 *
 * Only the workspace's main agent does, and a title somebody chose stays. Paseo titles a new
 * workspace with its prompt's first line, which is also its first agent's title, then may replace
 * that with one it generates, which looks like any other. So a name replaces:
 *
 * - no title, or the prompt's first line;
 * - the last title this agent gave the workspace, kept in the workspace's metadata;
 * - any title, for the first name of an agent that opened moments ago (`CLAIM_MS`) on a
 *   workspace still titled with its prompt: whatever came in between is Paseo's.
 *
 * Paseo replaces only the prompt's first line itself, so it leaves a name that came first.
 */
import type { PluginHandlerContext } from "@getpaseo/plugin/server";

import type { JsonValue } from "../shared/channel-protocol.js";
import { toDiagnosticErrorMessage } from "./diagnostics.js";
import type { Logger } from "./logger.js";

/** The workspace metadata key that holds the last title given: `{ agentId, title }`. */
export const TITLE_KEY = "personal-pi.title";
/** How long after it opens a new agent's first name may replace a title Paseo generated. */
export const CLAIM_MS = 2 * 60_000;
/** Paseo's label on an agent another agent started. */
const PARENT_LABEL = "paseo.parent-agent-id";

/** A workspace, as the titles read and change it. */
export interface Workspaces {
  /** Undefined when Paseo does not have the workspace. */
  read(
    workspaceId: string,
  ): Promise<{ title: string | null; metadata: Readonly<Record<string, unknown>> } | undefined>;
  setTitle(workspaceId: string, title: string): Promise<void>;
  setMetadata(workspaceId: string, patch: Record<string, JsonValue>): Promise<void>;
}

export const paseoWorkspaces = (
  paseo: Pick<PluginHandlerContext["paseo"], "workspaces">,
): Workspaces => ({
  async read(workspaceId) {
    const found = await paseo.workspaces.ref(workspaceId).refresh();
    return found ? { title: found.title ?? null, metadata: found.metadata ?? {} } : undefined;
  },
  async setTitle(workspaceId, title) {
    await paseo.workspaces.ref(workspaceId).setTitle(title);
  },
  setMetadata: (workspaceId, patch) => paseo.workspaces.ref(workspaceId).setMetadata(patch),
});

/** What `agent.open.before` says about the agent. */
export interface OpeningAgent {
  readonly agentId: string;
  readonly workspaceId: string | null;
  readonly reason: "create" | "resume" | "refresh" | "import";
  readonly title: string | null;
  readonly background: boolean;
  readonly labels: Readonly<Record<string, string>>;
}

/**
 * Both resolve once the workspace was looked at and changed, or left; neither rejects. Opening a
 * session and forwarding its events never wait for them.
 */
export interface WorkspaceTitles {
  /** An agent is about to open. */
  opening(agent: OpeningAgent, workspaces: Workspaces): Promise<void>;
  /** Pi named the agent's session. */
  named(agentId: string, name: string): Promise<void>;
}

interface MainAgent {
  workspaceId: string;
  workspaces: Workspaces;
  /** The title Paseo made from the agent's prompt. */
  promptTitle: string | null;
  /** Until when the first name may replace any title; 0 when it may not. */
  claimedUntil: number;
  /** What was asked last; each name waits for the one before it. */
  last: Promise<void>;
}

export function createWorkspaceTitles(
  options: { logger?: Logger; now?: () => number } = {},
): WorkspaceTitles {
  const { logger, now = Date.now } = options;
  const agents = new Map<string, MainAgent>();

  const queue = (agentId: string, agent: MainAgent, work: () => Promise<void>) => {
    return (agent.last = agent.last.then(work).catch((error: unknown) => {
      logger?.warn(
        { agentId, workspaceId: agent.workspaceId, error: toDiagnosticErrorMessage(error) },
        "Personal Pi could not title the agent's workspace",
      );
    }));
  };

  return {
    async opening(request, workspaces) {
      const { agentId, workspaceId, title } = request;
      if (!workspaceId || request.background || request.labels[PARENT_LABEL]) {
        agents.delete(agentId);
        return;
      }
      const created = request.reason === "create";
      const agent: MainAgent = {
        workspaceId,
        workspaces,
        promptTitle: created ? title : null,
        claimedUntil: 0,
        last: agents.get(agentId)?.last ?? Promise.resolve(),
      };
      agents.set(agentId, agent);
      if (!created || !title) return;
      const until = now() + CLAIM_MS;
      await queue(agentId, agent, async () => {
        const workspace = await workspaces.read(workspaceId);
        if (workspace?.title === title) agent.claimedUntil = until;
      });
    },
    async named(agentId, name) {
      const agent = agents.get(agentId);
      const title = name.trim();
      if (!agent || !title) return;
      await queue(agentId, agent, async () => {
        const { workspaceId, workspaces } = agent;
        const workspace = await workspaces.read(workspaceId);
        if (!workspace) return;
        const given = workspace.metadata[TITLE_KEY] as { agentId?: string; title?: string } | null;
        const replaceable =
          !workspace.title ||
          workspace.title === agent.promptTitle ||
          (given?.agentId === agentId && given.title === workspace.title) ||
          now() < agent.claimedUntil;
        agent.claimedUntil = 0;
        if (!replaceable || workspace.title === title) return;
        await workspaces.setTitle(workspaceId, title);
        await workspaces.setMetadata(workspaceId, { [TITLE_KEY]: { agentId, title } });
      });
    },
  };
}
