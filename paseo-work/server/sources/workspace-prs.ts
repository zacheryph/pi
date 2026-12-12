/**
 * Rows for every workspace's open pull request, from the `githubRuntime.pullRequest` Paseo
 * puts on each workspace descriptor (Paseo polls GitHub; only the PR of the workspace's current
 * branch is there). One `pr` row per workspace with an open pull request, grouped by
 * `shared/pull-requests.ts`; a merged or closed one, and a workspace with none, has no row, so
 * a merge removes the row as soon as the descriptor says so.
 *
 * A pull request is not something that needs you, so these rows never block and the screen
 * lists them apart. They declare no capabilities: opening the PR's URL, its workspace and its
 * agents all happen in the client, and the source has nothing to run.
 *
 * **Folding.** A Personal Pi review request (an owed row of category `review`, from step 4's
 * `pi.attention` metadata) whose link is the same pull request is not a second row on the
 * screen: the PR row lists it in `pr.reviews`, with the owed row's key and deep link, and the
 * screen hides that owed row.
 */
import { checkCounts, isOpen, prGroup, type PullRequestFacts } from "../../shared/pull-requests.ts";
import type { WorkPr, WorkRow } from "../../shared/rows.ts";
import type { AgentFeed } from "../agents.ts";
import type { WorkspaceFeed, WorkWorkspace } from "../workspaces.ts";
import { piRows } from "./pi-metadata.ts";
import type { AttentionSource } from "./types.ts";

export const PR_SOURCE = "pr";

export const prKey = (workspaceId: string) => `${workspaceId}/pr`;

/** A URL as the same pull request's links compare: no trailing slashes, no case. */
export const sameUrl = (url: string) => url.trim().replace(/\/+$/, "").toLowerCase();

const time = (value: string | null | undefined): number => {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
};

/** One workspace's pull request, or null without one that is open. */
export function openPullRequest(workspace: WorkWorkspace): PullRequestFacts | null {
  const pr = workspace.githubRuntime?.pullRequest;
  return pr && isOpen(pr) ? pr : null;
}

type Agents = ReturnType<AgentFeed["agents"]>;
/** Every agent's review requests, by the normalised URL of the pull request they name. */
export type ReviewIndex = Map<string, WorkPr["reviews"]>;

/** Reads each agent's `pi.attention` once: build it once per update, not once per workspace. */
export function reviewIndex(agents: Agents): ReviewIndex {
  const index: ReviewIndex = new Map();
  for (const agent of agents.values())
    for (const row of piRows(agent)) {
      if (row.category !== "review" || !row.link) continue;
      const url = sameUrl(row.link.url);
      const reviews = index.get(url) ?? [];
      reviews.push({
        key: row.key,
        agentId: agent.id,
        workspaceId: row.workspaceId,
        title: row.title,
        ...(row.deepLink ? { deepLink: row.deepLink } : {}),
      });
      index.set(url, reviews);
    }
  return index;
}

/** One workspace's `pr` row; null when it has no open pull request. */
export function prRow(
  workspace: WorkWorkspace,
  agents: Agents,
  reviews: ReviewIndex = reviewIndex(agents),
): WorkRow | null {
  const pr = openPullRequest(workspace);
  const group = pr && prGroup(pr);
  if (!pr || !group) return null;
  const checks = checkCounts(pr);
  const agentIds = [...agents.values()]
    .filter((agent) => agent.workspaceId === workspace.id)
    .map((agent) => agent.id)
    .sort();
  const detail: WorkPr = {
    group,
    ...(pr.number === undefined ? {} : { number: pr.number }),
    ...(pr.repoOwner && pr.repoName ? { repo: `${pr.repoOwner}/${pr.repoName}` } : {}),
    ...(workspace.branch ? { branch: workspace.branch } : {}),
    workspaceName: workspace.name,
    draft: pr.isDraft === true,
    conflicting: pr.mergeable === "CONFLICTING",
    ...(pr.reviewDecision ? { review: pr.reviewDecision } : {}),
    ...(pr.checksStatus ? { checksStatus: pr.checksStatus } : {}),
    ...(checks ? { checks } : {}),
    agentIds,
    reviews: reviews.get(sameUrl(pr.url)) ?? [],
  };
  return {
    key: prKey(workspace.id),
    agentId: "",
    workspaceId: workspace.id,
    source: PR_SOURCE,
    kind: "pr",
    title: pr.title,
    since: time(workspace.createdAt),
    blocking: false,
    link: {
      url: pr.url,
      label: pr.number === undefined ? "pull request" : `PR #${pr.number}`,
    },
    capabilities: [],
    pr: detail,
  };
}

export function workspacePrSource(feed: AgentFeed, workspaces: WorkspaceFeed): AttentionSource {
  const rows = (): WorkRow[] => {
    const agents = feed.agents();
    const reviews = reviewIndex(agents);
    return [...workspaces.workspaces().values()].flatMap((workspace) => {
      const row = prRow(workspace, agents, reviews);
      return row ? [row] : [];
    });
  };
  return {
    id: PR_SOURCE,
    capabilities: [],
    watch(listener) {
      listener(rows());
      const offs = [feed.listen(() => listener(rows())), workspaces.listen(() => listener(rows()))];
      return () => {
        for (const off of offs) off();
      };
    },
  };
}
