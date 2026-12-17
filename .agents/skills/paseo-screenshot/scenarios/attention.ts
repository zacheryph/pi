/**
 * An agent with a bit of everything the Attention screen shows: a question it is stopped for,
 * two it goes on without, one with choices that need explaining, and something only you can do.
 */
import { defineScenario, text, tool } from "#scripted-model/scenario";

export default defineScenario({
  title: "queue-retries",
  prompts: {
    "Work for a while": [[tool("bash", { command: "sleep 25; echo slept" })], "Finished."],
  },
  replies: [
    [
      [
        tool("todo_upsert", {
          tasks: [
            {
              key: "retention",
              subject: "Keep failed jobs",
              status: "waiting",
              message: "How long do we keep failed jobs?",
              options: [
                {
                  label: "30 days (Recommended)",
                  description:
                    "Long enough to replay a bad release after a holiday. Costs about 4 GB in Postgres.",
                },
                {
                  label: "14 days",
                  description: "Half the storage, but an incident found late can't be replayed.",
                },
              ],
            },
            {
              key: "limit",
              subject: "Dead-letter limit",
              status: "waiting",
              message: "QUEUE_MAX_ATTEMPTS in staging?",
              options: [{ label: "5" }, { label: "8" }],
            },
            {
              key: "key",
              subject: "Add the alerting key",
              status: "waiting",
              message: "Put the PagerDuty key in .env.staging as PAGERDUTY_KEY.",
            },
          ],
        }),
      ],
      [
        text("One decision before I change the worker."),
        tool("ask", {
          questions: [
            {
              header: "Backoff",
              question: "How should failed jobs back off?",
              options: [
                {
                  label: "Exponential with jitter (Recommended)",
                  description:
                    "Starts at 5 seconds and doubles up to 10 minutes. Spreads retries out, so a recovering service isn't hit all at once.",
                },
                {
                  label: "Fixed 30 seconds",
                  description:
                    "Simple and predictable, but every failed job retries together after an outage.",
                },
              ],
            },
          ],
        }),
      ],
      "Using that backoff.",
    ],
    ["On it."],
    ["On it."],
    ["On it."],
  ],
});
