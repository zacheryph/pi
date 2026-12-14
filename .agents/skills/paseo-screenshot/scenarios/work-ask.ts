/**
 * An agent that asks the user a pi-ask questionnaire and waits for the answer: a question
 * for the Work screen.
 *
 *   node .agents/skills/paseo-screenshot/scripts/paseo-harness.mjs agent --provider personal-pi \
 *     --scenario .agents/skills/paseo-screenshot/scenarios/work-ask.ts --prompt "Plan the retry queue"
 */
import { defineScenario, tool } from "#scripted-model/scenario";

export default defineScenario({
  title: "retry-queue-limits",
  replies: [
    [
      [
        tool("ask", {
          questions: [
            {
              question: "How many attempts before a job is dead-lettered?",
              options: [
                { label: "5", description: "Fails fast; fewer duplicate emails" },
                { label: "8", description: "Rides out a long provider outage" },
              ],
            },
            { question: "Anything the retry log should include?" },
          ],
        }),
      ],
      "Using what you picked.",
    ],
  ],
});
