/**
 * A merged worktree retires on its own: a worker opens a pull request from the
 * worktree its handoff made, the main session reads it merged, and pi-git
 * removes the worktree (keeping its branch) with one hidden note and no model
 * call, once the worker has ended (pi-git's join, its record of running agents
 * from pi-subagent's events, and its worktree link on the pi-todo task).
 */
import { existsSync } from "node:fs";
import { expect, it, vi } from "vitest";
import {
  childRuns,
  customMessages,
  defineScenario,
  onlyRun,
  runsOf,
  session,
  startAgent,
  tool,
  untilMessages,
} from "#test/support/session";
import { fakeGh } from "#test/support/gh";
import { git, repository } from "#test/support/repo";

const PR = "https://github.com/acme/api/pull/12";
/** What `gh pr view --json` prints for the worker's pull request on feat/login. */
const view = (state: string) => ({
  number: 12,
  url: PR,
  title: "Add login",
  state,
  isDraft: false,
  reviewDecision: "",
  mergeable: "MERGEABLE",
  headRefName: "feat/login",
  headRefOid: "1a2b3c4d5e6f7a8b",
  statusCheckRollup: [{ __typename: "CheckRun", name: "unit", status: "COMPLETED" }],
  comments: [],
  reviews: [],
});

it("removes a worker's worktree once its pull request merges, without a model call", async () => {
  const repo = repository();
  git(repo, "remote", "add", "origin", "https://github.com/acme/api.git");
  // `gh pr create` prints the reply too: its URL is the new pull request's.
  const gh = fakeGh(view("OPEN"));
  const pi = await session({
    cwd: repo,
    scenario: defineScenario({
      replies: [
        [
          [tool("todo_upsert", { tasks: [{ key: "login", subject: "Add login" }] })],
          [
            startAgent({
              type: "general-purpose",
              description: "Add login",
              prompt: "Add the login form and open a pull request.",
              options: {
                handoff: { todo: { keys: ["login"] }, worktree: { branch: "feat/login" } },
              },
              steps: [[tool("bash", { command: "pwd && gh pr create --fill" })], "Opened it."],
            }),
          ],
          "Started.",
        ],
        // The completion message starts the next turn; by then the pull request merged.
        [
          () => {
            gh.answer(view("MERGED"));
            return [tool("git_pr_status", { pr: PR })];
          },
          "Merged.",
        ],
        [
          [tool("git_worktree_list", { includeRemoved: true })],
          [tool("todo_list", { key: "login" })],
          "Listed.",
        ],
      ],
    }),
  });

  await pi.prompt("Add login");
  await untilMessages(pi, "subagent:completion");
  const [completion] = customMessages(pi, "subagent:completion");
  const [bash] = childRuns(completion!);
  const path = bash!.text.trim().split("\n")[0]!;
  expect(path).toMatch(/[\\/]feat-login[\\/][^\\/]+$/);
  const asked = pi.requests().length;

  // The read that showed the merge retired the worktree: one hidden note, no new turn.
  await vi.waitFor(() => expect(customMessages(pi, "git:retired")).toHaveLength(1), {
    timeout: 10_000,
  });
  expect(pi.session.messages.at(-1)).toMatchObject({ role: "custom", customType: "git:retired" });
  expect(customMessages(pi, "git:retired")).toEqual([
    `pi-git removed worktree ${path}: acme/api#12 merged and every pull request joined to it has settled. Branch feat/login is kept in ${repo}.`,
  ]);
  expect(pi.requests()).toHaveLength(asked);
  expect(existsSync(path)).toBe(false);
  expect(git(repo, "branch", "--list", "feat/login").trim()).toBe("feat/login");

  await pi.prompt("List the worktrees");
  const listed = onlyRun(pi, "git_worktree_list").text;
  expect(listed).toContain(`- ${path}`);
  expect(listed).toContain("@ feat/login — removed");
  // The task shows the worktree as removed and the pull request as merged.
  const task = runsOf(pi, "todo_list").at(-1)!;
  const [linked] = (JSON.parse(task.text) as { tasks: { key: string; links?: string[] }[] }).tasks;
  expect(linked?.links).toEqual(
    expect.arrayContaining(["worktree feat/login (removed)", `pr PR #12 (merged) ${PR}`]),
  );
}, 20_000);
