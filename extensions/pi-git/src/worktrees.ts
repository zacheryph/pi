/**
 * worktrees.ts — create, inspect and remove the worktrees pi-git manages.
 *
 * A worktree lives under the configured root until someone removes it, at
 * `<root>/<main session>/<branch>/<repo>`, with `/` in the branch name as `-`.
 * The main session is the top of the session tree, so a subagent's worktrees sit
 * beside its parent's. Worktrees of several repositories on one branch share
 * the branch directory, which is the `cwd` of an agent working across them.
 *
 * Sessions before this layout put worktrees at `<root>/<repo>/<branch>`, or
 * `<root>/<workspace>/<repo>` when the model named a workspace. Their records
 * stay readable and removable; nothing moves them.
 *
 * Nothing here deletes a branch, and removal refuses to drop uncommitted or
 * unpushed work unless forced.
 */
import { errorText } from "#foundations/errors";

import { existsSync, readdirSync, rmdirSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  checkBranchName,
  currentBranch,
  git,
  type GitOptions,
  localBranchExists,
  realPath,
  remoteBranches,
  repoInfo,
  resolveCommit,
  worktreeRepo,
  worktreeStatus,
  type BaseRef,
  type RepoInfo,
  type WorktreeStatus,
} from "#src/git";
import { LEDGER_VERSION, type WorktreeRecord } from "#src/ledger";

/** A directory name a main session id may be used as. */
const SESSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface CreateRequest {
  /** Session cwd; `repo` is relative to it. */
  cwd: string;
  root: string;
  repo?: string;
  branch: string;
  base?: string;
  /** Id of the main (top-level) session the worktree belongs to. */
  session: string;
  now: number;
  createdBy?: string;
}

/** True when `child` is `parent` or inside it. */
export function within(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Path segment for a branch name: `feat/login` → `feat-login`. */
export function branchSlug(branch: string): string {
  return branch.replace(/[\\/]+/g, "-");
}

/** The directory a main session's worktrees of `branch` share: `<root>/<session>/<branch slug>`. */
export function branchDir(root: string, session: string, branch: string): string {
  return join(root, session, branchSlug(branch));
}

/** Where a worktree goes: `<root>/<session>/<branch slug>/<repo name>`. */
export function worktreePath(root: string, session: string, branch: string, repoName: string) {
  return join(branchDir(root, session, branch), repoName);
}

/**
 * The directory to run an agent in for `worktree`: its branch directory while another
 * live worktree shares it (the agent then sees every repository on the branch), else the
 * worktree itself, so the repository's own `AGENTS.md` loads. An old-layout worktree in a
 * named workspace always uses its workspace directory, as before.
 */
export function agentCwd(
  worktree: Pick<WorktreeRecord, "path" | "state" | "workspace" | "workspacePath">,
  all: Iterable<Pick<WorktreeRecord, "path" | "state" | "workspacePath">>,
): string {
  const shared = worktree.workspacePath;
  if (!shared) return worktree.path;
  if (worktree.workspace) return shared;
  for (const other of all) {
    if (other.path !== worktree.path && other.state !== "removed" && other.workspacePath === shared)
      return shared;
  }
  return worktree.path;
}

/** Where a worktree for `request` goes, and the repository it belongs to; checks the names. */
export async function worktreeTarget(
  request: Pick<CreateRequest, "cwd" | "root" | "repo" | "branch" | "session">,
  options: GitOptions = {},
): Promise<{ repo: RepoInfo; shared: string; path: string }> {
  const { branch, session } = request;
  if (!SESSION_PATTERN.test(session)) {
    throw new Error(
      `session id "${session}" cannot be a directory name: it needs letters, digits, ".", "_" or "-" only`,
    );
  }
  const repo = await repoInfo(resolve(request.cwd, request.repo ?? "."), options);
  await checkBranchName(repo.root, branch, options);
  // Resolved like the paths git and the ledger hold, so a symlinked root still matches them.
  const shared = branchDir(realPath(request.root), session, branch);
  return { repo, shared, path: join(shared, repo.name) };
}

/** Create the worktree and return its first ledger record. */
export async function createWorktree(
  request: CreateRequest,
  options: GitOptions = {},
): Promise<WorktreeRecord> {
  const { branch } = request;
  const { repo, shared, path } = await worktreeTarget(request, options);
  if (existsSync(path)) {
    throw new Error(
      `${path} already exists: branch "${branch}" already has a worktree of ${repo.name} in this session`,
    );
  }

  const cutFrom = await currentBranch(repo.root, options);
  let args: string[];
  let base: WorktreeRecord["base"];
  if (request.base !== undefined) {
    const sha = await resolveCommit(repo.root, request.base, options);
    if (!sha) throw new Error(`base "${request.base}" names no commit in ${repo.root}`);
    if (await localBranchExists(repo.root, branch, options)) {
      throw new Error(`branch "${branch}" already exists; omit base to check it out as it is`);
    }
    args = ["worktree", "add", "-b", branch, path, request.base];
    base = { ref: request.base, sha };
  } else if (await localBranchExists(repo.root, branch, options)) {
    // Work already on the branch is not this worktree's to protect.
    args = ["worktree", "add", path, branch];
    base = { ...(cutFrom ? { ref: cutFrom } : {}), sha: (await resolveCommit(repo.root, branch))! };
  } else {
    const remotes = await remoteBranches(repo.root, branch, options);
    if (remotes.length > 1) {
      throw new Error(
        `branch "${branch}" exists on several remotes (${remotes.join(", ")}); pass base to choose one`,
      );
    }
    if (remotes.length === 1) {
      // `git worktree add <path> <branch>` creates a local branch tracking it.
      args = ["worktree", "add", path, branch];
      base = {
        ...(cutFrom ? { ref: cutFrom } : {}),
        sha: (await resolveCommit(repo.root, remotes[0]))!,
      };
    } else {
      const sha = await resolveCommit(repo.root, "HEAD", options);
      if (!sha) throw new Error(`${repo.root} has no commits yet`);
      args = ["worktree", "add", "-b", branch, path, "HEAD"];
      base = { ...(cutFrom ? { ref: cutFrom } : {}), sha };
    }
  }

  // A worktree deleted outside Pi stays registered until pruned, and git refuses to add it again.
  if (await isRegistered(repo.root, path, options))
    await git(repo.root, ["worktree", "prune"], options);
  await mkdir(dirname(path), { recursive: true });
  try {
    await git(repo.root, args, { ...options, timeoutMs: 120_000 });
  } catch (error) {
    removeEmptyDirs(dirname(path), request.root);
    throw error;
  }
  return {
    v: LEDGER_VERSION,
    kind: "worktree",
    path: realPath(path),
    repo: repo.root,
    branch,
    base,
    workspacePath: realPath(shared),
    agents: [],
    state: "active",
    createdAt: request.now,
    updatedAt: request.now,
    ...(request.createdBy ? { createdBy: request.createdBy } : {}),
  };
}

/** True when `repo` still lists a worktree at `path`, whether or not it exists on disk. */
async function isRegistered(repo: string, path: string, options?: GitOptions): Promise<boolean> {
  const listing = await git(repo, ["worktree", "list", "--porcelain"], options).catch(() => "");
  const wanted = resolve(path);
  return listing
    .split("\n")
    .some((line) => line.startsWith("worktree ") && resolve(line.slice(9)) === wanted);
}

/**
 * Whether `request.base` names what `record` started from: the same ref, or the same commit.
 * No base asked for always agrees.
 */
export async function baseAgrees(
  record: Pick<WorktreeRecord, "base" | "repo">,
  base: string | undefined,
  options?: GitOptions,
): Promise<boolean> {
  if (base === undefined || base === record.base.ref) return true;
  return (await resolveCommit(record.repo, base, options)) === record.base.sha;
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
    return { error: errorText(error) };
  }
}

function commits(count: number): string {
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

/** "uncommitted changes; 2 commits on no remote; merged into main", or "clean". */
export function describeStatus(status: WorktreeStatus, baseRef?: string): string {
  const parts: string[] = [];
  if (status.dirty) parts.push("uncommitted changes");
  if (status.detached > 0) parts.push(`${commits(status.detached)} on no branch`);
  if (status.unpushed > 0) parts.push(`${commits(status.unpushed)} on no remote`);
  if (status.merged && baseRef) parts.push(`merged into ${baseRef}`);
  return parts.length ? parts.join("; ") : "clean";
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

export interface FoundWorktree {
  path: string;
  repo: string;
  branch?: string;
}

/**
 * Linked worktrees under `root` that `known` does not name: ones another
 * session created, or that were added there by hand. Looks where pi-git puts
 * them: three levels deep (`<session>/<branch>/<repo>`), and two for the layout
 * older sessions used (`<repo>/<branch>`, `<workspace>/<repo>`).
 */
export async function findWorktrees(
  root: string,
  known: ReadonlySet<string>,
  options?: GitOptions,
): Promise<FoundWorktree[]> {
  if (!existsSync(root)) return [];
  const found: FoundWorktree[] = [];
  /** Record `candidate` when it is a worktree; true when it is one, known or not. */
  const visit = async (candidate: string): Promise<boolean> => {
    const path = realPath(candidate);
    if (known.has(path)) return true;
    const repo = await worktreeRepo(path);
    if (!repo) return false;
    let branch: string | undefined;
    try {
      branch = await currentBranch(path, options);
    } catch {
      branch = undefined;
    }
    found.push({ path, repo, ...(branch ? { branch } : {}) });
    return true;
  };
  for (const group of subdirectories(root)) {
    for (const candidate of subdirectories(group)) {
      if (await visit(candidate)) continue;
      for (const nested of subdirectories(candidate)) await visit(nested);
    }
  }
  return found;
}

function subdirectories(dir: string): string[] {
  try {
    return readdirSync(dir)
      .map((name) => join(dir, name))
      .filter((path) => {
        try {
          return statSync(path).isDirectory();
        } catch {
          return false;
        }
      });
  } catch {
    return [];
  }
}
