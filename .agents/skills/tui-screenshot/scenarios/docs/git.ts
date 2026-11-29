/**
 * pi-git and pi-todo: an orchestrator starts two workers, each on its task in
 * its own branch's worktree with one `subagent_start`. One opens a pull request;
 * the other is still working. Shown as the Todos widget with each task's agent,
 * worktree and pull request links, then in /git:worktrees.
 *
 * A fake `gh` goes first on this process's PATH, so the worker's `gh pr create`
 * and the orchestrator's `git_pr_status` read a canned pull request.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import { defineScenario, startAgent, text, tool } from "#scripted-model/scenario";

const PR = "https://github.com/acme/api/pull/42";
const bin = join(homedir(), ".fake-gh");
mkdirSync(bin, { recursive: true });
const reply = join(bin, "pr.json");
writeFileSync(
  reply,
  JSON.stringify({
    number: 42,
    url: PR,
    title: "Retry failed jobs with exponential backoff",
    state: "OPEN",
    isDraft: false,
    reviewDecision: "",
    mergeable: "MERGEABLE",
    headRefName: "feat/backoff",
    headRefOid: "4a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
    statusCheckRollup: [
      { __typename: "CheckRun", name: "unit", status: "IN_PROGRESS", conclusion: "" },
    ],
    comments: [],
    reviews: [],
  }),
);
// `gh pr create` prints the new pull request's URL, as the real one does; every
// other call (`gh pr view --json`) prints the pull request.
writeFileSync(
  join(bin, "gh"),
  `#!/bin/sh\n[ "$1 $2" = "pr create" ] && exec echo '${PR}'\nexec cat '${reply}'\n`,
);
chmodSync(join(bin, "gh"), 0o755);
if (!process.env.PATH?.startsWith(bin)) process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
// The demo repository is acme/api on GitHub, so its pull requests join its worktrees.
try {
  execFileSync("git", ["remote", "get-url", "origin"], { stdio: "ignore" });
} catch {
  execFileSync("git", ["remote", "add", "origin", "https://github.com/acme/api.git"]);
}

const commit = (file: string, body: string, subject: string) =>
  `mkdir -p src/queue && printf '${body}' > ${file} && git add -A` +
  " && git -c user.name=demo -c user.email=demo@example.com -c commit.gpgsign=false" +
  ` commit -qm '${subject}' && git log --oneline -1`;

export default defineScenario({
  title: "queue-retries",
  replies: [
    [
      [
        text("Two independent tasks: one worker each, in its own worktree."),
        tool("todo_upsert", {
          tasks: [
            { key: "backoff", subject: "Retry with backoff", status: "in_progress" },
            { key: "dlq", subject: "Dead-letter after 5 tries", status: "in_progress" },
          ],
        }),
      ],
      [
        startAgent({
          type: "general-purpose",
          description: "Dead-letter after 5 tries",
          prompt: "Move a job to the dead-letter queue after 5 failed attempts.",
          options: {
            handoff: { todo: { keys: ["dlq"] }, worktree: { branch: "feat/dlq" } },
          },
          steps: [
            [
              tool("bash", {
                command:
                  "mkdir -p src/queue && printf 'export const MAX_ATTEMPTS = 5;\\n' > src/queue/dead-letter.ts",
              }),
            ],
            [tool("bash", { command: "sleep 120" })],
            "Dead-lettering is in src/queue/dead-letter.ts.",
          ],
        }),
        startAgent({
          type: "general-purpose",
          description: "Retry with backoff",
          prompt: "Retry failed jobs with exponential backoff, then open a pull request.",
          options: {
            handoff: { todo: { keys: ["backoff"] }, worktree: { branch: "feat/backoff" } },
          },
          steps: [
            [
              tool("bash", {
                command: commit(
                  "src/queue/backoff.ts",
                  "export const delay = (n: number) => 2 ** n * 100;\\n",
                  "Retry failed jobs with exponential backoff",
                ),
              }),
            ],
            [tool("bash", { command: "gh pr create --fill" })],
            "Backoff is in src/queue/backoff.ts; opened the pull request.",
          ],
        }),
      ],
      "Both workers are running; I'll pick up each as it reports.",
    ],
    [
      [tool("git_pr_status", { pr: PR }), tool("git_worktree_list", {})],
      "The backoff pull request is open; checks are running.",
    ],
  ],
});
