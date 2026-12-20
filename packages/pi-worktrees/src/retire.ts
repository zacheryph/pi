/**
 * retire.ts — which worktrees are due to retire: their work has landed, so pi-git removes them
 * (keeping the branch) once nothing is at risk and no agent bound to them is running.
 *
 * A worktree is due when every pull request joined to it (join.ts) has settled, merged or
 * closed, and one of the merged ones is on the worktree's own branch: its `headRef` is the
 * worktree's branch, so it is joined by head branch, not only through the agent that opened it.
 * A pull request joined through its author (stacked or split work from branches made inside the
 * worktree) still holds the worktree while it is open, but merging alone never retires it: the
 * fallback can join one pull request to several worktrees of one agent, and the others' work may
 * never have merged. A pull request whose head branch is unknown is not on the worktree's branch.
 *
 * Derived from the records each time, never stored: the join can narrow as head branches are
 * read, a pull request joined later holds the worktree again, and after a reload the ledger's
 * worktree and pull request records give the same answer.
 *
 * This is the only rule for removing a worktree nobody asked to remove. pi-git applies it while a
 * session runs, Homebase for Paseo when the session's workspace was archived.
 */

import { within } from "#src/remove";
import { joinPrs, type JoinPr, type JoinWorktree, type Repositories } from "#src/join";
import type { WorktreeState } from "#src/ledger";
import type { PrState } from "#src/prs";

/** What deciding reads of a worktree. */
export type RetireWorktree = JoinWorktree & { state: WorktreeState };
/** What deciding reads of a pull request. */
export type RetirePr = JoinPr & { number: number; status?: { state?: PrState; headRef?: string } };

const settled = (pr: RetirePr) => pr.status?.state === "merged" || pr.status?.state === "closed";

/**
 * The merged pull request on the worktree's own branch when every one of `joined` (the pull
 * requests joined to it) has settled; undefined when it is not due, or not active.
 */
export function retiringPr<P extends RetirePr>(
  worktree: Pick<RetireWorktree, "branch" | "state">,
  joined: readonly P[],
): P | undefined {
  if (worktree.state !== "active" || !joined.length || !joined.every(settled)) return undefined;
  return joined.find(
    (pr) => pr.status?.state === "merged" && pr.status.headRef === worktree.branch,
  );
}

/**
 * Every worktree due to retire, by path, with the merged pull request on its branch, in the
 * order `worktrees` lists them. Only one under `root`, the resolved worktree root, is pi-git's to
 * remove.
 */
export function dueToRetire<P extends RetirePr>(
  worktrees: readonly RetireWorktree[],
  prs: readonly P[],
  repositories: Repositories,
  root: string,
): Map<string, P> {
  const due = new Map<string, P>();
  const byKey = new Map(prs.map((pr) => [pr.key, pr]));
  const joined = joinPrs(worktrees, prs, repositories);
  for (const worktree of worktrees) {
    if (!within(root, worktree.path)) continue;
    const keys = joined.get(worktree.path) ?? [];
    const pr = retiringPr(
      worktree,
      keys.flatMap((key) => byKey.get(key) ?? []),
    );
    if (pr) due.set(worktree.path, pr);
  }
  return due;
}
