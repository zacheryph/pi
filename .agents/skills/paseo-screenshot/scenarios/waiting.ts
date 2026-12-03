/**
 * A task waiting on the user: something is owed, so a provider that vetoes
 * idle stops keeps this agent past the idle period (`up --idle-seconds 90`).
 * A reply starts the second turn, which answers with the second reply.
 *
 *   node .agents/skills/paseo-screenshot/scripts/paseo-harness.mjs agent \
 *     --scenario .agents/skills/paseo-screenshot/scenarios/waiting.ts \
 *     --prompt "Plan the dead-letter queue"
 */
import { defineScenario, tool } from "#scripted-model/scenario";

export default defineScenario({
  title: "dead-letter-queue",
  replies: [
    [
      [
        tool("todo_upsert", {
          tasks: [
            {
              key: "limit",
              subject: "Pick the dead-letter attempt limit",
              status: "waiting",
              message: "Set QUEUE_MAX_ATTEMPTS in .env.staging: 5 or 8?",
            },
            { key: "dlq", subject: "Dead-letter jobs", dependsOn: ["limit"] },
          ],
        }),
      ],
      "The attempt limit is yours to pick; reply on the task.",
    ],
    // The user's reply starts this turn.
    ["Thanks, using that limit."],
  ],
});
