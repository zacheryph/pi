/**
 * join.ts — which pull requests belong to which worktrees.
 *
 * The ledger stores worktrees and pull requests apart and never stores the join:
 * it is derived each time from the records and from each worktree repository's
 * GitHub identity (its `origin` remote, resolved by the caller). A pull request
 * is joined to the worktrees of its repository
 *
 * - whose branch is its head branch, when one is;
 * - otherwise, when it was opened in a session (not only looked at), to every
 *   worktree bound to the agent that opened it: stacked or split pull requests
 *   that agent opened from branches it made inside its worktree.
 *
 * A worktree whose repository has no known identity joins nothing: guessing
 * from a directory name could join another fork's pull request.
 */

import type { WorktreeRecord } from "#src/ledger";
import type { PrRecord, PrRef } from "#src/prs";

/** A repository's GitHub identity. */
export type RepositoryIdentity = Omit<PrRef, "number">;
/** Local repository paths (a worktree's `repo`) mapped to the identity of their origin remote. */
export type Repositories = ReadonlyMap<string, RepositoryIdentity>;

/** What the join reads of a worktree. */
export type JoinWorktree = Pick<
  WorktreeRecord,
  "path" | "repo" | "branch" | "agents" | "createdBy"
>;
/** What the join reads of a pull request. */
export type JoinPr = Pick<PrRecord, "key" | "host" | "owner" | "repo" | "origin" | "createdBy"> & {
  status?: { headRef?: string };
};

/** The agents bound to a worktree: the one that created it, then those that ran in it, once each. */
export function boundAgents(worktree: Pick<JoinWorktree, "agents" | "createdBy">): string[] {
  return [...new Set([...(worktree.createdBy ? [worktree.createdBy] : []), ...worktree.agents])];
}

/** Whether the two name one GitHub repository; GitHub compares names without case. */
export function sameRepository(a: RepositoryIdentity, b: RepositoryIdentity): boolean {
  return (["host", "owner", "repo"] as const).every(
    (key) => a[key].toLowerCase() === b[key].toLowerCase(),
  );
}

/** The worktrees in `worktrees` that `pr` is joined to, in their order. */
export function joinedWorktrees<W extends JoinWorktree>(
  pr: JoinPr,
  worktrees: readonly W[],
  repositories: Repositories,
): W[] {
  const candidates = worktrees.filter((worktree) => {
    const identity = repositories.get(worktree.repo);
    return identity !== undefined && sameRepository(identity, pr);
  });
  const head = pr.status?.headRef;
  const onHead = head === undefined ? [] : candidates.filter((w) => w.branch === head);
  if (onHead.length) return onHead;
  const agent = pr.createdBy;
  if (pr.origin !== "created" || agent === undefined) return [];
  return candidates.filter((worktree) => boundAgents(worktree).includes(agent));
}

/**
 * Every join at once: each worktree's path mapped to the keys of its pull
 * requests, in the order `prs` lists them. A worktree with none is left out.
 */
export function joinPrs(
  worktrees: readonly JoinWorktree[],
  prs: readonly JoinPr[],
  repositories: Repositories,
): Map<string, string[]> {
  const joined = new Map<string, string[]>();
  if (!repositories.size) return joined;
  for (const pr of prs)
    for (const worktree of joinedWorktrees(pr, worktrees, repositories))
      joined.set(worktree.path, [...(joined.get(worktree.path) ?? []), pr.key]);
  return joined;
}
