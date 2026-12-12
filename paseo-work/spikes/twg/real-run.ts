/**
 * Runs the real twg client against the real site and prints the tickets (keys, summaries,
 * statuses, sprints; nothing about people). Read-only. Run it with Node 24 from `paseo-work/`:
 *
 *   node spikes/twg/real-run.ts [PROJECT_KEY ...]
 */
import { DEFAULT_JIRA_SETTINGS } from "../../shared/jira.ts";
import { createJiraService } from "../../server/jira/service.ts";
import { createTwgClient, createTwgRunner, findTwg } from "../../server/jira/twg.ts";

const projectKeys = process.argv.slice(2);
const settings = { ...DEFAULT_JIRA_SETTINGS, projectKeys };
console.log("twg:", findTwg() ?? "not found");

const client = createTwgClient({
  run: createTwgRunner(),
  config: () => ({ site: settings.site, projectKeys, sprintField: settings.sprintField }),
});
const service = createJiraService({
  client,
  settings: {
    read: async () => ({ status: "ready", values: settings }),
    subscribe: () => () => undefined,
  },
});

const state = await service.refresh();
console.log("status:", state.status.state, state.status.message);
for (const scope of ["current", "next", "any"] as const) {
  console.log(`\n${scope}:`);
  for (const { ticket, scopes } of state.tickets) {
    if (!scopes.includes(scope)) continue;
    console.log(
      `  ${ticket.key}  [${ticket.status.name} / ${ticket.status.category}]  ${ticket.priority ?? "-"}  ${ticket.sprint?.name ?? "no sprint"} (${ticket.sprint?.state ?? "-"})  ${ticket.url}  ${ticket.summary}`,
    );
  }
}
const first = state.tickets[0]?.ticket.key;
if (first) {
  const detail = await client.ticket(first);
  console.log(
    `\n${first}: description ${detail.description.length} chars, ${detail.comments.length} comments`,
  );
}
service.close();
