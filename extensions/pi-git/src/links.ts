/**
 * Task links (`#foundations/task-links`): each agent bound to a worktree is
 * told that the worktree is part of its work, with its git status in one short
 * line, and so is each agent whose work a pull request is part of, with the
 * pull request's state, so pi-todo can show them on the tasks that agent holds.
 */

import { oneLine } from "#foundations/format";
import { MAX_LINK_ID, MAX_LINK_LABEL, MAX_LINK_STATE, MAX_LINK_URL } from "#foundations/task-links";
import { basename } from "node:path";
import { boundAgents } from "#worktrees/join";
import type { PrStatus } from "#worktrees/prs";
import type { GitSnapshot, GitSnapshotWorktree } from "#src/snapshot";

/** A worktree link before its time is stamped. */
export interface WorktreeLink {
  agent: string;
  kind: "worktree";
  id: string;
  label: string;
  state: string;
}

/** A pull request link before its time is stamped. */
export interface PrLink {
  agent: string;
  kind: "pr";
  /** The record's key, `host/owner/repo#number`. */
  id: string;
  /** `PR #42`. */
  label: string;
  url?: string;
  state?: string;
}

const count = (n: number, what: string) => `${n} ${what}`;

/**
 * A worktree's status in one short line: `clean`, `uncommitted changes`,
 * `2 unpushed`, `merged`, `removed`, or for one due to retire that something
 * keeps, `merged; kept: uncommitted changes`. Undefined while an active
 * worktree has not been measured.
 */
export function worktreeLinkState(worktree: GitSnapshotWorktree): string | undefined {
  if (worktree.state === "removed") return "removed";
  if (worktree.state === "missing") return "missing";
  if (worktree.retire?.kept)
    return oneLine(`merged; kept: ${worktree.retire.kept}`, MAX_LINK_STATE);
  if (worktree.error) return "status unknown";
  const status = worktree.status;
  if (!status) return undefined;
  const parts: string[] = [];
  if (status.dirty) parts.push("uncommitted changes");
  if (status.detached > 0) parts.push(count(status.detached, "detached"));
  if (status.unpushed > 0) parts.push(count(status.unpushed, "unpushed"));
  if (status.merged) parts.push("merged");
  return oneLine(parts.length ? parts.join(", ") : "clean", MAX_LINK_STATE);
}

/**
 * The link for every agent bound to each measured worktree: those that ran in it
 * and the one that created it. A worktree that shares its branch directory with
 * another repository's is labelled with its repository too (`api @ auth`).
 */
export function worktreeLinks(worktrees: readonly GitSnapshotWorktree[]): WorktreeLink[] {
  const live = worktrees.filter((worktree) => worktree.state !== "removed");
  const links: WorktreeLink[] = [];
  for (const worktree of worktrees) {
    const state = worktreeLinkState(worktree);
    if (state === undefined || worktree.path.length > MAX_LINK_ID) continue;
    const shared = live.some(
      (other) =>
        other.path !== worktree.path &&
        worktree.workspacePath !== undefined &&
        other.workspacePath === worktree.workspacePath,
    );
    const label = oneLine(
      shared ? `${basename(worktree.repo)} @ ${worktree.branch}` : worktree.branch,
      MAX_LINK_LABEL,
    );
    for (const agent of boundAgents(worktree))
      links.push({ agent, kind: "worktree", id: worktree.path, label, state });
  }
  return links;
}

/**
 * A pull request's state in one short line, the first of these that holds:
 * `merged`, `closed`, `checks failing`, `conflicts`, `changes requested`,
 * `checks running`, `draft`, `review requested` (handed to the user for review
 * with `git_pr_request_review`), `approved`, `review required`,
 * `checks passed`, `open`. Undefined while nothing is known.
 */
export function prLinkState(
  status: PrStatus | undefined,
  reviewRequested = false,
): string | undefined {
  if (status?.state === "merged") return "merged";
  if (status?.state === "closed") return "closed";
  const checks = status?.checks;
  if (checks && checks.failed > 0) return "checks failing";
  if (status?.mergeable === false) return "conflicts";
  if (status?.review === "changes_requested") return "changes requested";
  if (checks && checks.pending > 0) return "checks running";
  if (status?.draft === true) return "draft";
  if (reviewRequested) return "review requested";
  if (status?.review === "approved") return "approved";
  if (status?.review === "review_required") return "review required";
  if (checks && checks.passed > 0) return "checks passed";
  if (status?.state === "open") return "open";
  return undefined;
}

const isLinkUrl = (url: string) => {
  if (url.length > MAX_LINK_URL) return false;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
};

/**
 * The link for each pull request, for the agent that recorded it and every
 * agent bound to a worktree it is joined to (the snapshot's `prs` on each
 * worktree), once each. A pull request recorded by the main session and joined
 * to no worktree is nobody's link.
 */
export function prLinks(
  snapshot: Pick<GitSnapshot, "worktrees" | "prs">,
  reviewRequested: (key: string) => boolean = () => false,
): PrLink[] {
  const agentsOf = new Map<string, Set<string>>();
  for (const worktree of snapshot.worktrees)
    for (const key of worktree.prs ?? []) {
      const agents = agentsOf.get(key) ?? new Set();
      for (const agent of boundAgents(worktree)) agents.add(agent);
      agentsOf.set(key, agents);
    }
  const links: PrLink[] = [];
  for (const pr of snapshot.prs) {
    if (pr.key.length > MAX_LINK_ID) continue;
    const agents = new Set([
      ...(pr.createdBy ? [pr.createdBy] : []),
      ...(agentsOf.get(pr.key) ?? []),
    ]);
    const state = prLinkState(pr.status, reviewRequested(pr.key));
    const url = isLinkUrl(pr.url) ? pr.url : undefined;
    for (const agent of agents)
      links.push({
        agent,
        kind: "pr",
        id: pr.key,
        label: `PR #${pr.number}`,
        ...(url ? { url } : {}),
        ...(state ? { state } : {}),
      });
  }
  return links;
}
