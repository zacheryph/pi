/**
 * snapshot.ts — this session's worktrees and pull requests as one value, the
 * state pi-git's views, tool output and `/git:*` commands are built from.
 */

import type { WorktreeStatus } from "#worktrees/git";
import { joinPrs, type Repositories } from "#worktrees/join";
import type { WorktreeRecord } from "#worktrees/ledger";
import type { PrRecord } from "#worktrees/prs";
import type { FoundWorktree } from "#src/worktrees";

export interface GitSnapshotWorktree extends Omit<WorktreeRecord, "v" | "kind"> {
  /** Last measured git status of an active worktree; absent until measured. */
  status?: WorktreeStatus;
  /** Why the status could not be measured. */
  error?: string;
  /** Keys of the pull requests joined to it (join.ts), most recently touched first; absent when none. */
  prs?: string[];
  /**
   * Set while it is due to retire (retire.ts) in the session that retires worktrees: `pr` is the
   * number of the merged pull request on its branch, and `kept` says why it stays for now (work
   * removing it would lose, or `status unknown`). Without `kept` it goes once no agent bound to it
   * is running.
   */
  retire?: { pr: number; kept?: string };
}

/** A pull request as the session last saw it. */
export interface GitSnapshotPr extends Omit<PrRecord, "v" | "kind"> {
  /** Present while `git_pr_watch` waits on it in this session. Times are epoch milliseconds. */
  watch?: { until: "settled" | "merged"; since: number; deadline: number };
}

export interface GitSnapshot {
  /** This session's worktrees, newest first, removed ones included. */
  worktrees: GitSnapshotWorktree[];
  /** Worktrees under the worktree root that this session's ledger does not name. */
  found: FoundWorktree[];
  /** Pull requests this session opened or looked at, most recently touched first. */
  prs: GitSnapshotPr[];
}

export function gitSnapshot(
  records: Iterable<WorktreeRecord>,
  statuses: ReadonlyMap<string, { status: WorktreeStatus } | { error: string }>,
  found: readonly FoundWorktree[],
  prs: Iterable<PrRecord> = [],
  watches: Iterable<{
    key: string;
    until: "settled" | "merged";
    since: number;
    deadline: number;
  }> = [],
  /** Each worktree repository's GitHub identity, for joining pull requests to worktrees. */
  repositories: Repositories = new Map(),
): GitSnapshot {
  const watched = new Map([...watches].map((watch) => [watch.key, watch]));
  const sortedRecords = [...records].sort((a, b) => b.createdAt - a.createdAt);
  const sortedPrs = [...prs].sort((a, b) => b.updatedAt - a.updatedAt);
  const joined = joinPrs(sortedRecords, sortedPrs, repositories);
  const worktrees = sortedRecords.map(({ v: _v, kind: _kind, ...record }): GitSnapshotWorktree => {
    const measured = record.state === "active" ? statuses.get(record.path) : undefined;
    const own = joined.get(record.path);
    return { ...record, ...measured, ...(own ? { prs: own } : {}) };
  });
  const pullRequests = sortedPrs.map(({ v: _v, kind: _kind, ...record }): GitSnapshotPr => {
    const watch = watched.get(record.key);
    if (!watch) return record;
    const { until, since, deadline } = watch;
    return { ...record, watch: { until, since, deadline } };
  });
  return { worktrees, found: [...found], prs: pullRequests };
}
