/** A repository with worktrees laid out as pi-git lays them out, and a GitHub that answers for it. */
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { run, type Run } from "./worktrees.ts";

export const SESSION = "0199aaaa-bbbb-7ccc-8ddd-eeeeffff0000";

export interface FakePullRequest {
  state: "OPEN" | "CLOSED" | "MERGED";
  headRefOid: string;
  baseRefName: string;
}

export function fixture(directory: string) {
  const root = realpathSync(directory);
  const repo = join(root, "repo");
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
    return git(cwd, "rev-parse", "HEAD");
  };
  mkdirSync(repo);
  git(repo, "init", "--quiet", "--initial-branch=main");
  commit(repo, "start");

  /** What GitHub has for each head branch; a branch without an entry has no pull request. */
  const pullRequests = new Map<string, FakePullRequest[]>();
  const exec: Run = async (cwd, program, args) => {
    if (program !== "gh") return run(cwd, program, args);
    return JSON.stringify(pullRequests.get(args[args.indexOf("--head") + 1]!) ?? []);
  };

  /** A worktree on a new branch with one commit of its own. */
  const worktree = (branch: string, session = SESSION) => {
    const path = join(root, "worktrees", session, branch.replaceAll("/", "-"), "repo");
    mkdirSync(dirname(path), { recursive: true });
    git(repo, "worktree", "add", "--quiet", "-b", branch, path);
    return { path, branch, head: commit(path, branch.replaceAll("/", "-")) };
  };
  const merged = (branch: string, headRefOid: string) =>
    pullRequests.set(branch, [{ state: "MERGED", headRefOid, baseRefName: "main" }]);

  /** A Pi session file whose ledger holds these records, in order. */
  const session = (records: { path: string; branch: string; state?: string }[]) => {
    const file = join(root, `${SESSION}.jsonl`);
    const lines = [
      { type: "session", id: SESSION },
      { type: "message", message: { role: "user", content: "mentions git:ledger" } },
      ...records.map(({ path, branch, state = "active" }) => ({
        type: "custom",
        customType: "git:ledger",
        data: { v: 1, kind: "worktree", path, branch, repo, state },
      })),
      { type: "custom", customType: "git:ledger", data: { v: 1, kind: "pr", key: "x" } },
    ];
    writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n{"git:ledger`);
    return file;
  };
  return { root, repo, git, commit, exec, pullRequests, worktree, merged, session };
}
