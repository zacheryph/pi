/**
 * `handoff.worktree` on subagent_start: pi-git creates the branch's worktree
 * and runs the subagent there in one call, a second subagent naming the branch
 * lands in the same worktree, and a todo handoff on the same call still binds
 * its task (pi-git's tool_call hook, pi-subagent's cwd, pi-todo's claims).
 */
import { expect, it } from "vitest";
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
import { git, repository } from "#test/support/repo";

it("starts subagents in a branch's worktree from the handoff, creating it once", async () => {
  const repo = repository();
  const where = [tool("bash", { command: "git branch --show-current && pwd" })];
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
              prompt: "Add the login form.",
              options: {
                handoff: { todo: { keys: ["login"] }, worktree: { branch: "feat/login" } },
              },
              steps: [where, [tool("todo_list", {})], "Added."],
            }),
          ],
          "Started.",
        ],
        // The completion message starts the next turn.
        [
          [
            startAgent({
              type: "general-purpose",
              description: "Review login",
              prompt: "Review the login form.",
              options: { handoff: { worktree: { branch: "feat/login" } } },
              steps: [where, "Reviewed."],
            }),
          ],
          "Started the review.",
        ],
        [[tool("git_worktree_list", {})], [tool("todo_list", { key: "login" })], "Listed."],
      ],
    }),
  });

  await pi.prompt("Add login, then review it");
  await untilMessages(pi, "subagent:completion", 2);
  const [added, reviewed] = customMessages(pi, "subagent:completion");

  // The first subagent ran on the branch, in a new worktree, and saw its task.
  const [bash, list] = childRuns(added!);
  const [branch, path] = bash!.text.trim().split("\n");
  expect(branch).toBe("feat/login");
  expect(path).toMatch(/[\\/]feat-login[\\/][^\\/]+$/);
  expect(path).not.toBe(repo);
  expect((JSON.parse(list!.text) as { tasks: { key: string }[] }).tasks.map((t) => t.key)).toEqual([
    "login",
  ]);

  // The review ran in the same worktree; git has it once.
  expect(childRuns(reviewed!)[0]!.text.trim().split("\n")).toEqual(["feat/login", path]);
  expect(
    git(repo, "worktree", "list")
      .split("\n")
      .filter((line) => line.startsWith(path!)),
  ).toHaveLength(1);

  // pi-git lists both subagents on that worktree.
  const listed = onlyRun(pi, "git_worktree_list");
  const worktrees = (listed.details as { worktrees: { path: string; agents: string[] }[] })
    .worktrees;
  expect(worktrees).toEqual([
    expect.objectContaining({ path, agents: [expect.any(String), expect.any(String)] }),
  ]);
  expect(runsOf(pi, "subagent_start").map((run) => run.isError)).toEqual([false, false]);

  // pi-git told pi-todo the worktree is part of the agent's work: the task shows it.
  const task = runsOf(pi, "todo_list").at(-1)!;
  const [linked] = (JSON.parse(task.text) as { tasks: { key: string; links?: string[] }[] }).tasks;
  expect(linked?.links).toContain("worktree feat/login (clean)");
  // Two subagents in turn, each creating or opening a worktree, outlast the default 5 seconds.
}, 20_000);
