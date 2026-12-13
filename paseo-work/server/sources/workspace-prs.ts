/**
 * Rows for every pull request on the daemon's workspaces, from the `githubRuntime.pullRequest`
 * Paseo puts on each workspace descriptor (Paseo polls GitHub; only the PR of the workspace's
 * current branch is there). One `pr` row per pull request, grouped by `shared/pull-requests.ts`:
 * draft, open and merged pull requests are listed (merged ones in their own, last group); one
 * closed without merging, and a workspace with none, has no row.
 *
 * **One pull request, one row.** Two workspaces on the same branch show the same pull request:
 * the row is keyed by the PR's URL, names the most recently active of those workspaces (the
 * one **Open workspace** opens) and lists the ids and the agents of every one of them. Its facts
 * (state, checks, review) come from the copy Paseo polled last (`githubRuntime.refreshedAt`),
 * which need not be the active workspace's. Its `since` is the oldest of the workspaces'
 * creation times, so the row keeps its place when another workspace becomes the active one.
 *
 * A pull request is not something that needs you, so these rows never block and the screen
 * lists them apart, a merged one included. They declare no capabilities: opening the PR's URL,
 * its workspace and its agents all happen in the client, and the source has nothing to run.
 *
 * **Folding.** A Personal Pi review request (an owed row of category `review`, from step 4's
 * `pi.attention` metadata) whose link is the same pull request is not a second row on the
 * screen: the PR row lists it in `pr.reviews`, with the owed row's key and deep link, and the
 * screen hides that owed row.
 */
import {
  checkCounts,
  prGroup,
  prState,
  sameUrl,
  type PullRequestFacts,
} from "../../shared/pull-requests.ts";
import type { WorkPr, WorkRow } from "../../shared/rows.ts";
import type { AgentFeed } from "../agents.ts";
import type { WorkspaceFeed, WorkWorkspace } from "../workspaces.ts";
import { piRows } from "./pi-metadata.ts";
import type { AttentionSource } from "./types.ts";

export { sameUrl };

export const PR_SOURCE = "pr";

/** A pull request row's key: its URL, so it does not change with the workspace that shows it. */
export const prKey = (url: string) => `pr/${sameUrl(url)}`;

const time = (value: string | null | undefined): number => {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
};

/** One workspace's pull request that is listed (draft, open or merged), or null. */
export function listedPullRequest(workspace: WorkWorkspace): PullRequestFacts | null {
  const pr = workspace.githubRuntime?.pullRequest;
  return pr && prState(pr) !== null ? pr : null;
}

/** When a workspace was last active, else when it was made; 0 when neither is known. */
export const activityOf = (workspace: WorkWorkspace): number =>
  Math.max(time(workspace.activityAt), time(workspace.createdAt));

/** When Paseo last polled a workspace's pull request; 0 when it does not say. */
export const polledAt = (workspace: WorkWorkspace): number =>
  time(workspace.githubRuntime?.refreshedAt);

/** The freshest polled copy first, then the most recently active; ties by id. */
export const byFreshness = (a: WorkWorkspace, b: WorkWorkspace): number =>
  polledAt(b) - polledAt(a) || byActivity(a, b);

/** The most recently active workspace first; ties by id so the order never flickers. */
export const byActivity = (a: WorkWorkspace, b: WorkWorkspace): number =>
  activityOf(b) - activityOf(a) || a.id.localeCompare(b.id);

/** The earliest creation time among these workspaces (0 when none says), so a row stays put. */
const oldestCreated = (workspaces: readonly WorkWorkspace[]): number => {
  const times = workspaces.map((each) => time(each.createdAt)).filter((each) => each > 0);
  return times.length ? Math.min(...times) : 0;
};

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

/** The `pr` rows of these workspaces: one per pull request, however many workspaces show it. */
export function prRows(
  workspaces: Iterable<WorkWorkspace>,
  agents: Agents,
  reviews: ReviewIndex = reviewIndex(agents),
): WorkRow[] {
  const byUrl = new Map<string, WorkWorkspace[]>();
  for (const workspace of workspaces) {
    const pr = listedPullRequest(workspace);
    if (!pr) continue;
    const url = sameUrl(pr.url);
    byUrl.set(url, [...(byUrl.get(url) ?? []), workspace]);
  }
  const rows: WorkRow[] = [];
  for (const [url, shared] of byUrl) {
    const ordered = [...shared].sort(byActivity);
    const workspace = ordered[0]!;
    // The facts come from the copy polled last, which may be another workspace's.
    const pr = listedPullRequest([...shared].sort(byFreshness)[0]!)!;
    const group = prGroup(pr);
    const state = prState(pr);
    if (!group || !state) continue;
    const checks = checkCounts(pr);
    const ids = new Set(ordered.map((each) => each.id));
    const agentIds = [...agents.values()]
      .filter((agent) => agent.workspaceId !== undefined && ids.has(agent.workspaceId))
      .map((agent) => agent.id)
      .sort();
    const detail: WorkPr = {
      group,
      state,
      ...(pr.number === undefined ? {} : { number: pr.number }),
      ...(pr.repoOwner && pr.repoName ? { repo: `${pr.repoOwner}/${pr.repoName}` } : {}),
      ...(workspace.branch ? { branch: workspace.branch } : {}),
      workspaceName: workspace.name,
      workspaceIds: ordered.map((each) => each.id),
      draft: pr.isDraft === true,
      conflicting: state !== "merged" && pr.mergeable === "CONFLICTING",
      ...(pr.reviewDecision ? { review: pr.reviewDecision } : {}),
      ...(pr.checksStatus ? { checksStatus: pr.checksStatus } : {}),
      ...(checks ? { checks } : {}),
      agentIds,
      reviews: reviews.get(url) ?? [],
    };
    rows.push({
      key: prKey(pr.url),
      agentId: "",
      workspaceId: workspace.id,
      source: PR_SOURCE,
      kind: "pr",
      title: pr.title,
      since: oldestCreated(ordered),
      blocking: false,
      link: {
        url: pr.url,
        label: pr.number === undefined ? "pull request" : `PR #${pr.number}`,
      },
      capabilities: [],
      pr: detail,
    });
  }
  return rows;
}

export function workspacePrSource(feed: AgentFeed, workspaces: WorkspaceFeed): AttentionSource {
  const rows = (): WorkRow[] => {
    const agents = feed.agents();
    return prRows(workspaces.workspaces().values(), agents, reviewIndex(agents));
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
