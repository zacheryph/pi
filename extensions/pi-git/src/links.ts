/**
 * Worktree links (`#foundations/task-links`): each agent bound to a worktree is
 * told that the worktree is part of its work, with its git status in one short
 * line, so pi-todo can show it on the tasks that agent holds.
 */

import { oneLine } from "#foundations/format";
import { MAX_LINK_ID, MAX_LINK_LABEL, MAX_LINK_STATE } from "#foundations/task-links";
import { basename } from "node:path";
import type { GitSnapshotWorktree } from "#src/snapshot";

/** A worktree link before its time is stamped. */
export interface WorktreeLink {
  agent: string;
  kind: "worktree";
  id: string;
  label: string;
  state: string;
}

const count = (n: number, what: string) => `${n} ${what}`;

/**
 * A worktree's status in one short line: `clean`, `uncommitted changes`,
 * `2 unpushed`, `merged`, `removed`. Undefined while an active worktree has not
 * been measured.
 */
export function worktreeLinkState(worktree: GitSnapshotWorktree): string | undefined {
  if (worktree.state === "removed") return "removed";
  if (worktree.state === "missing") return "missing";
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
    const agents = new Set([
      ...(worktree.createdBy ? [worktree.createdBy] : []),
      ...worktree.agents,
    ]);
    for (const agent of agents)
      links.push({ agent, kind: "worktree", id: worktree.path, label, state });
  }
  return links;
}
