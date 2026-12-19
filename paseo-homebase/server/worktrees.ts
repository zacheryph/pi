/**
 * The worktrees pi-git made for a Pi session, and which of them nothing needs any more.
 *
 * pi-git records every worktree in the session file, so a stopped agent's are known too. A
 * worktree goes only when it is clean, GitHub says the pull request on its branch merged, and the
 * merge has every commit in it. Anything that cannot be told keeps it. Its branch always stays.
 */
import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { realpath, rmdir } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { createInterface } from "node:readline";

/** Custom entries pi-git writes; the last one for a path stands (`extensions/pi-git/src/ledger.ts`). */
const LEDGER_TYPE = "git:ledger";
const COMMAND_TIMEOUT_MS = 30_000;
/** A session's directory goes with its last worktree; the worktree root never does. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;

export interface Worktree {
  path: string;
  branch: string;
}

/** Runs a program in a directory and resolves with its output; rejects when it fails. */
export type Run = (cwd: string, program: string, args: readonly string[]) => Promise<string>;

export const run: Run = (cwd, program, args) =>
  new Promise((resolve, reject) => {
    execFile(
      program,
      [...args],
      {
        cwd,
        timeout: COMMAND_TIMEOUT_MS,
        maxBuffer: 8 * 1024 * 1024,
        // Nobody is there to answer a prompt.
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GH_PROMPT_DISABLED: "1",
          GH_NO_UPDATE_NOTIFIER: "1",
          NO_COLOR: "1",
        },
      },
      (error, stdout, stderr) => {
        if (error) reject(new Error(String(stderr).trim() || error.message, { cause: error }));
        else resolve(String(stdout));
      },
    );
  });

interface Entry {
  type?: unknown;
  customType?: unknown;
  data?: { kind?: unknown; path?: unknown; branch?: unknown; state?: unknown } | null;
}

/** The worktrees a session holds, as pi-git last recorded them; none when there is no such file. */
export async function recordedWorktrees(sessionFile: string): Promise<Worktree[]> {
  const worktrees = new Map<string, Worktree>();
  const lines = createInterface({ input: createReadStream(sessionFile), crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.includes(LEDGER_TYPE)) continue;
      let entry: Entry | null;
      try {
        entry = JSON.parse(line) as Entry | null;
      } catch {
        continue;
      }
      const data = entry?.data;
      if (entry?.type !== "custom" || entry.customType !== LEDGER_TYPE) continue;
      if (data?.kind !== "worktree") continue;
      if (typeof data.path !== "string" || typeof data.branch !== "string") continue;
      if (data.state === "active")
        worktrees.set(data.path, { path: data.path, branch: data.branch });
      else worktrees.delete(data.path);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return [...worktrees.values()];
}

/** The linked worktree at `path` with its repository's Git directory; undefined when it is none. */
async function locate(path: string, exec: Run): Promise<{ common: string } | undefined> {
  try {
    const out = await exec(path, "git", [
      "rev-parse",
      "--path-format=absolute",
      "--show-toplevel",
      "--git-dir",
      "--git-common-dir",
    ]);
    const [top, own, common] = out.trim().split("\n");
    if (!top || !common || own === common) return undefined;
    return (await realpath(top)) === (await realpath(path)) ? { common } : undefined;
  } catch {
    return undefined;
  }
}

export const isWorktree = async (path: string, exec: Run = run) =>
  (await locate(path, exec)) !== undefined;

interface PullRequest {
  state: "OPEN" | "CLOSED" | "MERGED";
  headRefOid: string;
  baseRefName: string;
}

/** Why a worktree on disk stays; undefined when it is merged and clean. */
export async function whyKept(
  { path, branch }: Worktree,
  exec: Run = run,
): Promise<string | undefined> {
  const git = (...args: string[]) => exec(path, "git", args);
  const known = (revision: string) =>
    git("rev-parse", "--verify", "--quiet", `${revision}^{commit}`).then(
      (out) => out.trim() !== "",
      () => false,
    );
  try {
    // Explicit, so a setting that hides untracked files cannot hide what removal would delete.
    if ((await git("status", "--porcelain", "--untracked-files=all")).trim())
      return "uncommitted changes";
    const head = await git("symbolic-ref", "--quiet", "--short", "HEAD").catch(() => "");
    if (head.trim() !== branch) return "not on its own branch";
  } catch {
    return "Git could not read it";
  }
  let pullRequests: PullRequest[];
  try {
    const fields = "state,headRefOid,baseRefName";
    pullRequests = JSON.parse(
      await exec(path, "gh", ["pr", "list", "--head", branch, "--state", "all", "--json", fields]),
    ) as PullRequest[];
  } catch {
    return "GitHub could not be asked";
  }
  if (pullRequests.some(({ state }) => state === "OPEN")) return "not merged";
  const merged = pullRequests.filter(({ state }) => state === "MERGED");
  if (!merged.length) return "not merged";
  // A fork's branch can have the same name, and work can go on after the merge: every commit here
  // must be in what merged, or in the branch it merged into.
  const landed = new Set(
    merged.flatMap((pr) => [pr.headRefOid, `refs/remotes/origin/${pr.baseRefName}`]),
  );
  const present: string[] = [];
  for (const revision of landed) if (await known(revision)) present.push(revision);
  if (!present.length) return "commits that did not merge";
  try {
    const left = await git("rev-list", "--count", "HEAD", "--not", ...present);
    return left.trim() === "0" ? undefined : "commits that did not merge";
  } catch {
    return "Git could not read it";
  }
}

/** Removes a worktree, never by force, and the session and branch directories it leaves empty. */
export async function removeWorktree(path: string, exec: Run = run): Promise<void> {
  const found = await locate(path, exec);
  if (!found) return;
  await exec(found.common, "git", ["worktree", "remove", path]);
  // `<root>/<session>/<branch>/<repository>`: rmdir leaves a directory that holds anything else.
  const branch = dirname(path);
  const session = dirname(branch);
  try {
    await rmdir(branch);
    if (SESSION_ID.test(basename(session))) await rmdir(session);
  } catch {
    // Other worktrees are still there.
  }
}
