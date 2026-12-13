/**
 * How tickets, agents and pull requests link to one another, and what `work.links` sends.
 *
 * The index is built on the server (`server/links.ts` feeds it from the agent and workspace
 * feeds and from what Work knows of Jira), and is pure: the inputs are plain facts, so it is
 * tested without a daemon. The client keeps the last state and looks things up in every
 * direction with `linkLookups`.
 *
 * **Which ticket an agent belongs to** (the first rule that finds one wins; one ticket per agent):
 *
 * 1. the agent's `work.ticket` metadata, which **Start agent** (step 11) sets. Any key is
 *    accepted: Work itself put it there;
 * 2. a key in the agent's workspace branch (a worktree's branch is the agent's);
 * 3. a key in the agent's title.
 *
 * This is the rule Attention Span uses.
 *
 * **Keys found in text** (branches, titles) are read case-insensitively, because the daemon can
 * lowercase a worktree's branch (`wrk-3-fix`), and reported in Jira's own case (`WRK-3`).
 * A match is `<project>-<number>` with the project starting with a letter and not glued to
 * another letter or digit before it (`WRK-3-fix`, `feature/wrk-3`, `Fix WRK-3`; not `AWRK-3`).
 * An underscore may join a prefix to the project (`feature_wrk-3` finds WRK-3, as `feature/wrk-3`
 * does), the whole word being tried first, so a project that has an underscore (`MY_APP-3`)
 * still wins when it is known. The number has no leading zero, as Jira writes it: `WRK-03` is
 * not WRK-3 (it is more likely a date or another id) and links nothing.
 * It only counts when its **project is known**, so `utf-8`, `sha-256` and `x-1` never link:
 *
 * - the projects in Work's `projectKeys` setting;
 * - the projects of the tickets Work has read (they are read only while a Work screen is open);
 * - the projects of the `work.ticket` metadata keys on the daemon's agents.
 *
 * With none of these (no setting, Jira never read, no agent started from a ticket), branches
 * and titles link nothing: set `projectKeys` to link them before Jira has been read.
 *
 * **Pull requests.** A workspace's pull request (draft, open or merged; one closed without
 * merging is not linked) is linked to the keys of the agents in the workspace, then of its head
 * branch (the workspace's branch) and its title. A ticket's pull requests are the ones that
 * list its key, however many: a ticket is never limited to one. Two workspaces on the same
 * pull request (same URL) are one entry: it names the most recently active workspace and lists
 * all of them, and its keys are theirs together. A ticket lists them open and draft first,
 * merged last.
 */
import { defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

import { sameUrl } from "./pull-requests.ts";
import { PR_STATES, type PrState } from "./rows.ts";
import { TICKET_METADATA_KEY } from "./start.ts";

export const LINK_VIA = ["metadata", "branch", "title"] as const;
export type LinkVia = (typeof LINK_VIA)[number];

/** An agent that belongs to a ticket. */
export const linkAgentSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  title: z.string(),
  /** The daemon's status for it: `running`, `idle`, `error`, … */
  status: z.string(),
  /** The ticket, in Jira's case. */
  key: z.string(),
  via: z.enum(LINK_VIA),
});
export type LinkAgent = z.infer<typeof linkAgentSchema>;

/** A pull request (draft, open or merged) that belongs to at least one ticket. */
export const linkPrSchema = z.object({
  /** The workspace to open for it: the most recently active of those on the pull request. */
  workspaceId: z.string(),
  /** Every workspace on it, `workspaceId` first. */
  workspaceIds: z.array(z.string()),
  state: z.enum(PR_STATES),
  number: z.number().optional(),
  url: z.string(),
  title: z.string(),
  /** Its tickets, in Jira's case: the agents' first, then the branch's, then the title's. */
  keys: z.array(z.string()),
});
export type LinkPr = z.infer<typeof linkPrSchema>;

/** The tickets a workspace belongs to, for the sidebar's badge. */
export const linkWorkspaceSchema = z.object({ id: z.string(), keys: z.array(z.string()) });
export type LinkWorkspace = z.infer<typeof linkWorkspaceSchema>;

/** Only what is linked: an agent, pull request or workspace with no ticket is not in it. */
export const linkStateSchema = z.object({
  agents: z.array(linkAgentSchema),
  prs: z.array(linkPrSchema),
  workspaces: z.array(linkWorkspaceSchema),
});
export type LinkState = z.infer<typeof linkStateSchema>;

export const NO_LINKS: LinkState = { agents: [], prs: [], workspaces: [] };

/** `work.links` sends the whole state: first on subscribing, then after every change. */
export const workLinks = defineSubscription({
  name: "work.links",
  input: z.object({}),
  event: linkStateSchema,
});

// ---------------------------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------------------------

/** A project and a number, not glued to a letter or digit before it. */
const CANDIDATE = /(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9_]*)-([1-9]\d*)(?!\d)/g;

/** A key's project, in Jira's case. */
export const projectOf = (key: string): string => key.slice(0, key.lastIndexOf("-")).toUpperCase();

/**
 * The first ticket key in `text` whose project is known, in Jira's case; null when none. Matching
 * ignores case: `wrk-3-fix` finds `WRK-3`.
 */
export function keyIn(text: string | undefined, known: ReadonlySet<string>): string | null {
  if (!text || !known.size) return null;
  for (const match of text.matchAll(CANDIDATE)) {
    // The whole word, then what follows each underscore: `feature_wrk` is FEATURE_WRK, then WRK.
    const word = (match[1] ?? "").toUpperCase();
    const projects = [word];
    for (let at = word.indexOf("_"); at >= 0; at = word.indexOf("_", at + 1))
      if (at + 1 < word.length && /[A-Z]/.test(word[at + 1]!)) projects.push(word.slice(at + 1));
    const project = projects.find((each) => known.has(each));
    if (project) return `${project}-${match[2]}`;
  }
  return null;
}

/** The ticket an agent's metadata names, in Jira's case; null for anything that is not a key. */
export function metadataKey(metadata: unknown): string | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const value = (metadata as Record<string, unknown>)[TICKET_METADATA_KEY];
  const match =
    typeof value === "string" ? /^\s*([A-Za-z][A-Za-z0-9_]*)-(\d+)\s*$/.exec(value) : null;
  return match ? `${(match[1] ?? "").toUpperCase()}-${match[2]}` : null;
}

// ---------------------------------------------------------------------------------------------
// The index
// ---------------------------------------------------------------------------------------------

export interface LinkInputAgent {
  id: string;
  title: string;
  workspaceId: string;
  status: string;
  metadata?: unknown;
}

export interface LinkInputWorkspace {
  id: string;
  /** The workspace's current branch: a pull request's head branch. */
  branch?: string | null | undefined;
  /** When it was last active, epoch milliseconds: which workspace speaks for a shared pull request. */
  activityAt?: number | undefined;
  /** Its pull request (draft, open or merged), if any. */
  pr?:
    | {
        number?: number | undefined;
        state: PrState;
        url: string;
        title: string;
        /** The pull request's own head branch, when GitHub says; else the workspace's. */
        headBranch?: string | undefined;
      }
    | null
    | undefined;
}

export interface LinkInput {
  agents: Iterable<LinkInputAgent>;
  workspaces: Iterable<LinkInputWorkspace>;
  /** The projects branches and titles may name (upper case). Metadata keys need no entry. */
  known: ReadonlySet<string>;
}

/** The projects metadata keys name: Work started those agents, so their projects are known. */
export function metadataProjects(agents: Iterable<{ metadata?: unknown }>): Set<string> {
  const projects = new Set<string>();
  for (const agent of agents) {
    const key = metadataKey(agent.metadata);
    if (key) projects.add(projectOf(key));
  }
  return projects;
}

const dedupe = (keys: readonly (string | null)[]): string[] => [
  ...new Set(keys.filter((key): key is string => key !== null)),
];

export function buildLinks(input: LinkInput): LinkState {
  const workspaces = new Map<string, LinkInputWorkspace>();
  for (const workspace of input.workspaces) workspaces.set(workspace.id, workspace);

  const agents: LinkAgent[] = [];
  const agentKeys = new Map<string, string[]>();
  for (const agent of input.agents) {
    const branch = workspaces.get(agent.workspaceId)?.branch ?? undefined;
    let found: { key: string; via: LinkVia } | null = null;
    const fromMetadata = metadataKey(agent.metadata);
    if (fromMetadata) found = { key: fromMetadata, via: "metadata" };
    else {
      const fromBranch = keyIn(branch, input.known);
      if (fromBranch) found = { key: fromBranch, via: "branch" };
      else {
        const fromTitle = keyIn(agent.title, input.known);
        if (fromTitle) found = { key: fromTitle, via: "title" };
      }
    }
    if (!found) continue;
    agents.push({
      id: agent.id,
      workspaceId: agent.workspaceId,
      title: agent.title,
      status: agent.status,
      ...found,
    });
    const keys = agentKeys.get(agent.workspaceId) ?? [];
    keys.push(found.key);
    agentKeys.set(agent.workspaceId, keys);
  }
  agents.sort((a, b) => a.key.localeCompare(b.key) || a.id.localeCompare(b.id));

  const linkedWorkspaces: LinkWorkspace[] = [];
  // One entry per pull request: workspaces on the same URL share it.
  const shared = new Map<string, Array<{ workspace: LinkInputWorkspace; keys: string[] }>>();
  for (const workspace of workspaces.values()) {
    const branchKey = keyIn(workspace.branch ?? undefined, input.known);
    const own = agentKeys.get(workspace.id) ?? [];
    const pr = workspace.pr ?? null;
    const prKeys = pr
      ? dedupe([...own, keyIn(pr.headBranch, input.known), branchKey, keyIn(pr.title, input.known)])
      : [];
    if (pr) {
      const url = sameUrl(pr.url);
      shared.set(url, [...(shared.get(url) ?? []), { workspace, keys: prKeys }]);
    }
    const keys = pr ? prKeys : dedupe([...own, branchKey]);
    if (keys.length) linkedWorkspaces.push({ id: workspace.id, keys });
  }
  const prs: LinkPr[] = [];
  for (const entries of shared.values()) {
    entries.sort(
      (a, b) =>
        (b.workspace.activityAt ?? 0) - (a.workspace.activityAt ?? 0) ||
        a.workspace.id.localeCompare(b.workspace.id),
    );
    const keys = dedupe(entries.flatMap((entry) => entry.keys));
    const { workspace } = entries[0]!;
    const pr = workspace.pr!;
    if (!keys.length) continue;
    prs.push({
      workspaceId: workspace.id,
      workspaceIds: entries.map((entry) => entry.workspace.id),
      state: pr.state,
      ...(pr.number === undefined ? {} : { number: pr.number }),
      url: pr.url,
      title: pr.title,
      keys,
    });
  }
  // Merged pull requests last, so a ticket lists what is still moving first.
  prs.sort(
    (a, b) =>
      Number(a.state === "merged") - Number(b.state === "merged") ||
      a.workspaceId.localeCompare(b.workspaceId),
  );
  linkedWorkspaces.sort((a, b) => a.id.localeCompare(b.id));
  return { agents, prs, workspaces: linkedWorkspaces };
}

// ---------------------------------------------------------------------------------------------
// Looking things up
// ---------------------------------------------------------------------------------------------

export interface LinkLookups {
  /** A ticket's agents. */
  agentsOf(key: string): readonly LinkAgent[];
  /** A ticket's pull requests: draft and open first, merged last. */
  prsOf(key: string): readonly LinkPr[];
  /** An agent's ticket (with how it was found). */
  ticketOfAgent(agentId: string): LinkAgent | undefined;
  /** A pull request's tickets, by any workspace on it. */
  keysOfPr(workspaceId: string): readonly string[];
  /** A workspace's tickets. */
  keysOfWorkspace(workspaceId: string): readonly string[];
}

const NONE: readonly never[] = [];

export function linkLookups(state: LinkState): LinkLookups {
  const byKey = new Map<string, LinkAgent[]>();
  const byId = new Map<string, LinkAgent>();
  for (const agent of state.agents) {
    byId.set(agent.id, agent);
    byKey.set(agent.key, [...(byKey.get(agent.key) ?? []), agent]);
  }
  const prsByKey = new Map<string, LinkPr[]>();
  const prKeys = new Map<string, readonly string[]>();
  for (const pr of state.prs) {
    for (const workspaceId of pr.workspaceIds) prKeys.set(workspaceId, pr.keys);
    for (const key of pr.keys) prsByKey.set(key, [...(prsByKey.get(key) ?? []), pr]);
  }
  const workspaceKeys = new Map(
    state.workspaces.map((workspace) => [workspace.id, workspace.keys]),
  );
  return {
    agentsOf: (key) => byKey.get(key.toUpperCase()) ?? NONE,
    prsOf: (key) => prsByKey.get(key.toUpperCase()) ?? NONE,
    ticketOfAgent: (agentId) => byId.get(agentId),
    keysOfPr: (workspaceId) => prKeys.get(workspaceId) ?? NONE,
    keysOfWorkspace: (workspaceId) => workspaceKeys.get(workspaceId) ?? NONE,
  };
}
