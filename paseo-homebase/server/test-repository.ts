/** A repository with worktrees laid out as pi-git lays them out, a saved session, and a GitHub. */
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { LEDGER_TYPE, type WorktreeRecord } from "pi-worktrees/ledger";
import { POLICY_TYPE, type RetirementPolicy } from "pi-worktrees/policy";
import { prKey, prUrl, type PrRecord } from "pi-worktrees/prs";

import type { Gh } from "./worktrees.ts";

export const SESSION = "0199aaaa-bbbb-7ccc-8ddd-eeeeffff0000";

export function fixture(directory: string) {
  const root = realpathSync(directory);
  const repo = join(root, "repo");
  const worktreeRoot = join(root, "worktrees");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    }).trim();
  const commit = (cwd: string, file: string) => {
    writeFileSync(join(cwd, file), file);
    git(cwd, "add", file);
    git(cwd, "commit", "--quiet", "-m", file);
  };
  mkdirSync(repo);
  git(repo, "init", "--quiet", "--initial-branch=main");
  git(repo, "remote", "add", "origin", "https://github.com/acme/api.git");
  commit(repo, "start");

  /** A worktree on a new branch with one commit of its own, as pi-git records it. */
  const worktree = (branch: string, over: Partial<WorktreeRecord> = {}): WorktreeRecord => {
    const path = join(worktreeRoot, SESSION, branch.replaceAll("/", "-"), "repo");
    const sha = git(repo, "rev-parse", "HEAD");
    mkdirSync(dirname(path), { recursive: true });
    git(repo, "worktree", "add", "--quiet", "-b", branch, path);
    commit(path, "work");
    return {
      v: 1,
      kind: "worktree",
      path,
      repo,
      branch,
      base: { ref: "main", sha },
      agents: [],
      state: "active",
      createdAt: 1,
      updatedAt: 1,
      ...over,
    };
  };

  /** What GitHub answers for a pull request's URL; it fails for any other. */
  const github = new Map<string, { state: "OPEN" | "CLOSED" | "MERGED"; headRefName: string }>();
  const asked: string[] = [];
  const gh: Gh = async (args) => {
    const url = args.find((arg) => arg.startsWith("https://"))!;
    asked.push(url);
    const answer = github.get(url);
    if (!answer) throw new Error("offline");
    return JSON.stringify(answer);
  };
  /** A pull request as the session last saw it: open, unless GitHub has been read since. */
  const pullRequest = (
    number: number,
    headRef: string,
    { name = "api", ...over }: Partial<PrRecord> & { name?: string } = {},
  ): PrRecord => {
    const ref = { host: "github.com", owner: "acme", repo: name, number };
    return {
      v: 1,
      kind: "pr",
      key: prKey(ref),
      ...ref,
      url: prUrl(ref),
      origin: "created",
      status: { state: "open", headRef, observedAt: 1, source: "gh" },
      calls: [],
      createdAt: 1,
      updatedAt: 1,
      ...over,
    };
  };
  /** A pull request from this branch that merged after the session last looked. */
  const merged = (number: number, branch: string) => {
    const pr = pullRequest(number, branch);
    github.set(pr.url, { state: "MERGED", headRefName: branch });
    return pr;
  };

  /** A saved session with these records; `null` is one that never recorded its settings. */
  const session = (
    records: readonly (WorktreeRecord | PrRecord)[],
    policy: Partial<RetirementPolicy> | null = {},
  ) => {
    const file = join(root, `${SESSION}.jsonl`);
    const entry = (customType: string, data: unknown) =>
      JSON.stringify({ type: "custom", customType, data });
    const lines = records.map((record) => entry(LEDGER_TYPE, record));
    if (policy)
      lines.push(entry(POLICY_TYPE, { v: 1, root: worktreeRoot, retire: true, ...policy }));
    writeFileSync(file, `${lines.join("\n")}\n`);
    return file;
  };
  return { root, repo, git, worktree, github, asked, gh, pullRequest, merged, session };
}
