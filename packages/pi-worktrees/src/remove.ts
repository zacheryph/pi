/**
 * remove.ts — what removing a worktree would lose, and removing it when that is nothing.
 *
 * Nothing here deletes a branch, and removal refuses to drop uncommitted work, or commits only a
 * detached `HEAD` has, unless forced.
 */
import { existsSync, readdirSync, rmdirSync } from "node:fs";
import { dirname, isAbsolute, relative, sep } from "node:path";
import {
  git,
  worktreeRepo,
  worktreeStatus,
  type BaseRef,
  type GitOptions,
  type WorktreeStatus,
} from "#src/git";

/** True when `child` is `parent` or inside it. */
export function within(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Remove `dir` and its parents up to (not including) `stop` while they are empty. */
export function removeEmptyDirs(dir: string, stop: string): void {
  let current = dir;
  while (current !== stop && within(stop, current)) {
    try {
      if (readdirSync(current).length > 0) return;
      rmdirSync(current);
    } catch {
      return;
    }
    current = dirname(current);
  }
}

/** True while the worktree is on disk and still registered with its repository. */
export async function isLive(path: string): Promise<boolean> {
  if (!existsSync(path)) return false;
  return (await worktreeRepo(path)) !== undefined;
}

export type Inspection = { status: WorktreeStatus } | { error: string };

export async function inspect(
  path: string,
  base: BaseRef,
  options?: GitOptions,
): Promise<Inspection> {
  try {
    return { status: await worktreeStatus(path, base, options) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export function commits(count: number): string {
  return `${count} commit${count === 1 ? "" : "s"}`;
}

/**
 * What removing the worktree would lose, or undefined when nothing. Its branch
 * is kept, so committed work on a branch is never at risk, pushed or not.
 */
export function atRisk(status: WorktreeStatus): string | undefined {
  const reasons: string[] = [];
  if (status.dirty) reasons.push("uncommitted changes");
  if (status.detached > 0) reasons.push(`${commits(status.detached)} on no branch`);
  return reasons.length ? reasons.join(" and ") : undefined;
}

export interface RemoveRequest {
  path: string;
  repo: string;
  base: BaseRef;
  root: string;
  force?: boolean;
}

/**
 * Remove a worktree, keeping its branch. Without `force`, refuses when removal
 * would lose work: uncommitted changes, or commits only a detached `HEAD` has.
 * A worktree that is already gone only has its registration pruned. Returns the
 * status measured before removal, when there was a worktree to measure.
 */
export async function removeWorktree(
  request: RemoveRequest,
  options: GitOptions = {},
): Promise<WorktreeStatus | undefined> {
  let status: WorktreeStatus | undefined;
  if (await isLive(request.path)) {
    const inspection = await inspect(request.path, request.base, options);
    if ("status" in inspection) status = inspection.status;
    if (!request.force) {
      if ("error" in inspection)
        throw new Error(
          `cannot tell whether ${request.path} holds unsaved work (${inspection.error}); pass force to remove it anyway`,
        );
      const risk = atRisk(inspection.status);
      if (risk)
        throw new Error(
          `${request.path} has ${risk}, which removing it would lose; commit it to a branch, or pass force to discard it`,
        );
    }
    await git(
      request.repo,
      ["worktree", "remove", ...(request.force ? ["--force"] : []), request.path],
      options,
    );
  } else if (existsSync(request.repo)) {
    await git(request.repo, ["worktree", "prune"], options).catch(() => undefined);
  }
  removeEmptyDirs(dirname(request.path), request.root);
  return status;
}
