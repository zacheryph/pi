/**
 * The worktrees of a saved Pi session, and which of them pi-git would retire. The records, the
 * rule and the removal are pi-git's own (`packages/pi-worktrees`); this adds only what a session
 * that no longer runs cannot do for itself: ask GitHub what became of its pull requests.
 */
import { execFile } from "node:child_process";
import { repositoryIdentity } from "pi-worktrees/git";
import { sameRepository, type RepositoryIdentity } from "pi-worktrees/join";
import type { WorktreeRecord } from "pi-worktrees/ledger";
import type { PrRecord, PrState } from "pi-worktrees/prs";
import { atRisk, inspect, isLive, removeWorktree, within } from "pi-worktrees/remove";
import { dueToRetire } from "pi-worktrees/retire";
import { readSessionFile } from "pi-worktrees/session-file";

const GH_TIMEOUT_MS = 30_000;

/** Runs `gh` and resolves with its output; rejects when it fails. */
export type Gh = (args: readonly string[]) => Promise<string>;

export const runGh: Gh = (args) =>
  new Promise((resolve, reject) => {
    execFile(
      "gh",
      [...args],
      {
        timeout: GH_TIMEOUT_MS,
        // Nobody is there to answer a prompt.
        env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" },
      },
      (error, stdout, stderr) => {
        if (error) reject(new Error(String(stderr).trim() || error.message, { cause: error }));
        else resolve(String(stdout));
      },
    );
  });

export interface Judged {
  path: string;
  /** Why it stays; undefined when it is due to retire and nothing in it would be lost. */
  kept?: string;
  remove: () => Promise<void>;
}

const settled = (state: PrState | undefined) => state === "merged" || state === "closed";

/** The record with its state and head branch as GitHub has them now; undefined when it did not say. */
async function refreshed(pr: PrRecord, gh: Gh): Promise<PrRecord | undefined> {
  try {
    const read = JSON.parse(await gh(["pr", "view", pr.url, "--json", "state,headRefName"])) as {
      state: string;
      headRefName: string;
    };
    const status = {
      observedAt: Date.now(),
      source: "gh",
      ...pr.status,
      state: read.state.toLowerCase() as PrState,
      headRef: read.headRefName,
    };
    return { ...pr, status };
  } catch {
    return undefined;
  }
}

/** The session's worktrees that are still on disk, each with why it stays, if it does. */
export async function judgeSession(sessionFile: string, gh: Gh = runGh): Promise<Judged[]> {
  const { worktrees, prs, policy } = await readSessionFile(sessionFile);
  const live: WorktreeRecord[] = [];
  for (const record of worktrees.values())
    if (record.state === "active" && (await isLive(record.path))) live.push(record);
  if (!live.length) return [];
  const judged = (record: WorktreeRecord, kept?: string): Judged => ({
    path: record.path,
    ...(kept === undefined ? {} : { kept }),
    remove: async () => {
      if (kept !== undefined || !policy) throw new Error(`${record.path} is kept: ${kept}`);
      await removeWorktree({ ...record, root: policy.root });
    },
  });
  if (!policy)
    return live.map((record) => judged(record, "saved before pi-git recorded its settings"));
  if (!policy.retire) return live.map((record) => judged(record, "pi-git is set to keep them"));

  const repositories = new Map<string, RepositoryIdentity>();
  for (const repo of new Set(live.map((record) => record.repo))) {
    const identity = await repositoryIdentity(repo);
    if (identity) repositories.set(repo, identity);
  }
  const ours = [...prs.values()].filter((pr) =>
    [...repositories.values()].some((identity) => sameRepository(identity, pr)),
  );
  let unanswered = false;
  const current = await Promise.all(
    ours.map(async (pr) => {
      if (settled(pr.status?.state) && pr.status?.headRef !== undefined) return pr;
      const now = await refreshed(pr, gh);
      if (!now) unanswered = true;
      return now ?? pr;
    }),
  );
  const due = dueToRetire(live, current, repositories, policy.root);
  return Promise.all(
    live.map(async (record) => {
      if (!within(policy.root, record.path)) return judged(record, "outside pi-git's directory");
      if (!due.has(record.path))
        return judged(record, unanswered ? "GitHub could not be asked" : "not merged");
      const found = await inspect(record.path, record.base);
      return judged(record, "error" in found ? "Git could not read it" : atRisk(found.status));
    }),
  );
}
