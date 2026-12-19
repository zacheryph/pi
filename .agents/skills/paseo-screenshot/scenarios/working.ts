/**
 * Everything the Workspaces sidebar counts while an agent works: tasks, a
 * worktree in another repository (`../demo-repo` beside the harness's Homebase, or
 * `$PI_PASEO_DEMO_REPO`), a running subagent and a background job that outlasts
 * the turn.
 *
 *   node .agents/skills/paseo-screenshot/scripts/paseo-harness.mjs agent \
 *     --provider personal-pi --prompt "Retry webhooks from the queue" \
 *     --scenario .agents/skills/paseo-screenshot/scenarios/working.ts
 */
import { defineScenario, startAgent, text, tool } from "#scripted-model/scenario";

const repo = process.env.PI_PASEO_DEMO_REPO ?? "../../../demo-repo";

export default defineScenario({
  title: "retry-webhooks",
  replies: [
    [
      [
        text("Starting with a worktree of the service."),
        tool("todo_upsert", {
          tasks: [
            { key: "table", subject: "Add the delivery_attempts table", status: "completed" },
            { key: "backoff", subject: "Exponential backoff with jitter", status: "completed" },
            {
              key: "worker",
              subject: "Move retries into the queue worker",
              status: "in_progress",
              dependsOn: ["table"],
            },
            { key: "tests", subject: "Retry tests", dependsOn: ["worker"] },
          ],
        }),
        tool("git_worktree_create", { repo, branch: "feat/retry-queue" }),
      ],
      [
        tool("job_start", {
          command: "sleep 3600",
          label: "Replay a day of webhooks",
          timeoutSeconds: 3600,
        }),
        startAgent({
          type: "Explore",
          description: "Find every retry call site",
          prompt: "Find every place that retries a delivery.",
          steps: [[tool("bash", { command: "sleep 3600", timeout: 3600 })]],
        }),
      ],
      "The replay and the survey are running; I continue when they end.",
    ],
  ],
});
