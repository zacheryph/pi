/**
 * The branch names a project already has, so a new worktree's branch can be one that is free.
 *
 * The plugin `paseo` API has no branch list (the daemon's branch validation and suggestions are
 * not exposed to plugins), so this uses the two sources a plugin server can reach, strongest
 * first: Git itself, asked on the daemon host in the project's root (every local branch and every
 * remote-tracking branch, with the remote's name dropped), and the branch of every workspace the
 * project has, which covers a branch checked out in a worktree even when Git cannot be read. The
 * answer is the union. A failing `git` is not an error: the workspaces still answer.
 */
import { execFile } from "node:child_process";

/** The part of the plugin's `paseo` this reads. */
export interface BranchPaseo {
  workspaces: {
    list(options: { filter: { projectId: string }; page: { limit: number } }): Promise<{
      entries: readonly {
        projectRootPath?: string | null;
        branch?: string | null;
        archivingAt?: string | null;
      }[];
    }>;
  };
}

/** Runs `git` with these arguments in a directory and returns its output; rejects on failure. */
export type RunGit = (args: string[], cwd: string) => Promise<string>;

export const runGit: RunGit = (args, cwd) =>
  new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd, timeout: 5_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

/** Branch names from `git for-each-ref --format=%(refname)` output. */
export function parseRefs(output: string): string[] {
  const names = new Set<string>();
  for (const line of output.split("\n")) {
    const ref = line.trim();
    if (ref.startsWith("refs/heads/")) names.add(ref.slice("refs/heads/".length));
    else if (ref.startsWith("refs/remotes/")) {
      // `refs/remotes/<remote>/<branch>`: the branch is what follows the remote's name.
      const name = ref.slice("refs/remotes/".length).split("/").slice(1).join("/");
      if (name && name !== "HEAD") names.add(name);
    }
  }
  return [...names];
}

export function createBranchLister(
  paseo: BranchPaseo,
  git: RunGit = runGit,
): (projectId: string) => Promise<string[]> {
  return async (projectId) => {
    const { entries } = await paseo.workspaces.list({
      filter: { projectId },
      page: { limit: 200 },
    });
    const names = new Set<string>();
    for (const entry of entries) if (entry.branch) names.add(entry.branch);
    const root = entries.find((entry) => entry.projectRootPath)?.projectRootPath;
    if (root) {
      try {
        const out = await git(
          ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"],
          root,
        );
        for (const name of parseRefs(out)) names.add(name);
      } catch {
        // Git could not be read here: the workspaces' branches stand.
      }
    }
    return [...names];
  };
}
