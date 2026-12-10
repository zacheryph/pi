/** pi-ask: two questions, one multi-select, waiting for an answer (the README's questionnaire image). */
import { defineScenario, text, tool } from "#scripted-model/scenario";

export default defineScenario({
  title: "queue-retries",
  replies: [
    [
      [
        text("Two decisions before I change the worker."),
        tool("ask", {
          questions: [
            {
              header: "Backoff",
              question: "How should failed jobs be retried?",
              options: [
                { label: "Exponential (Recommended)", description: "1s, 2s, 4s… capped at 5 min" },
                { label: "Fixed interval", description: "Every 30 seconds" },
                { label: "No retries", description: "Fail the job at once" },
              ],
            },
            {
              header: "Alerts",
              question: "Where should dead-lettered jobs be reported?",
              multiSelect: true,
              options: [
                { label: "Slack", description: "#queue-alerts" },
                { label: "PagerDuty", description: "Pages the on-call engineer" },
                { label: "Dashboard", description: "The queue health board" },
              ],
            },
          ],
        }),
      ],
    ],
    ["Done."],
  ],
});
