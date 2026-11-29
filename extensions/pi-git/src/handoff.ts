/**
 * `handoff.worktree` on `subagent_start`: the worktrees an agent runs in, named
 * by branch, which pi-git creates or reuses before the agent starts.
 *
 * - `{ branch, repos?, base? }`: one branch in one or more repositories
 *   (default: the repository the caller is in).
 * - `{ worktrees: [{ branch, repo?, base? }, …] }`: several branches, for an
 *   agent that must have them checked out at once.
 */

import { isRecord } from "#foundations/guards";

/** One worktree to provision: a branch of one repository. */
export interface WorktreeRequest {
  branch: string;
  /** Path to the repository, absolute or relative to the caller's cwd. */
  repo?: string;
  base?: string;
}

/** The checked handoff: every worktree it names, in order. */
export interface WorktreeHandoff {
  requests: WorktreeRequest[];
}

/** Most worktrees one handoff may name. */
export const MAX_HANDOFF_WORKTREES = 10;
/** Longest branch, repository or base a handoff may give. */
const MAX_FIELD = 500;

const BRANCH_KEYS = new Set(["branch", "repos", "base"]);
const LIST_KEYS = new Set(["worktrees"]);
const ENTRY_KEYS = new Set(["branch", "repo", "base"]);

const isField = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= MAX_FIELD;

function unknownKey(value: Record<string, unknown>, allowed: ReadonlySet<string>) {
  return Object.keys(value).find((key) => !allowed.has(key));
}

function entry(value: unknown, where: string): WorktreeRequest | string {
  if (!isRecord(value)) return `${where} must be an object`;
  const extra = unknownKey(value, ENTRY_KEYS);
  if (extra !== undefined) return `${where} has an unknown key "${extra}"; use branch, repo, base`;
  if (!isField(value.branch)) return `${where}.branch must be a branch name`;
  if (value.repo !== undefined && !isField(value.repo))
    return `${where}.repo must be a repository path`;
  if (value.base !== undefined && !isField(value.base))
    return `${where}.base must be a commit, tag or branch`;
  return {
    branch: value.branch,
    ...(value.repo !== undefined ? { repo: value.repo as string } : {}),
    ...(value.base !== undefined ? { base: value.base as string } : {}),
  };
}

/**
 * The handoff's worktrees, or why it is not a valid `handoff.worktree`. Repeats
 * are kept: the same worktree named twice resolves to one path later.
 */
export function readWorktreeHandoff(value: unknown): WorktreeHandoff | string {
  if (!isRecord(value))
    return "must be an object: { branch, repos?, base? } or { worktrees: [...] }";
  if ("worktrees" in value) {
    const extra = unknownKey(value, LIST_KEYS);
    if (extra !== undefined)
      return `has "worktrees" and "${extra}"; give either { worktrees: [...] } or { branch, repos?, base? }`;
    const list = value.worktrees;
    if (!Array.isArray(list) || list.length === 0)
      return "worktrees must be a non-empty array of { branch, repo?, base? }";
    if (list.length > MAX_HANDOFF_WORKTREES)
      return `worktrees names ${list.length} worktrees; the limit is ${MAX_HANDOFF_WORKTREES}`;
    const requests: WorktreeRequest[] = [];
    for (const [index, item] of list.entries()) {
      const checked = entry(item, `worktrees[${index}]`);
      if (typeof checked === "string") return checked;
      requests.push(checked);
    }
    return { requests };
  }
  const extra = unknownKey(value, BRANCH_KEYS);
  if (extra !== undefined)
    return `has an unknown key "${extra}"; use { branch, repos?, base? } or { worktrees: [...] }`;
  if (!isField(value.branch)) return "branch must be a branch name";
  if (value.base !== undefined && !isField(value.base))
    return "base must be a commit, tag or branch";
  const base = value.base as string | undefined;
  if (value.repos === undefined)
    return { requests: [{ branch: value.branch, ...(base !== undefined ? { base } : {}) }] };
  const repos = value.repos;
  if (!Array.isArray(repos) || repos.length === 0 || !repos.every(isField))
    return "repos must be a non-empty array of repository paths";
  if (repos.length > MAX_HANDOFF_WORKTREES)
    return `repos names ${repos.length} repositories; the limit is ${MAX_HANDOFF_WORKTREES}`;
  return {
    requests: repos.map((repo) => ({
      branch: value.branch as string,
      repo,
      ...(base !== undefined ? { base } : {}),
    })),
  };
}

/** The line added to an agent's prompt when it works on several branches at once. */
export function worktreesPromptLine(
  worktrees: readonly { path: string; branch: string; repoName: string }[],
): string {
  const list = worktrees
    .map((worktree) => `${worktree.path} (${worktree.repoName} on branch ${worktree.branch})`)
    .join("; ");
  return (
    `Your git worktrees: ${list}. Your working directory holds them all; ` +
    `do each branch's work in its own worktree, where that repository's own AGENTS.md applies.`
  );
}
