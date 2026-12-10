import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import todoExtension from "#todo";
import {
  collectViews,
  isViewModel,
  onViewChanged,
  readView,
  type ActionBus,
  type ExplorerModel,
  type SummaryModel,
  type ViewEntry,
  type WidgetModel,
} from "#surface";
import { MAIN_AGENT_ENTRY } from "#src/main-agent-profile";
import { SUBAGENT_SUMMARY_VIEW } from "#src/observation/snapshot";
import { delegate, gated, startParent, untilAnnounced } from "#test/characterization/harness";
import { offlineAgentDir, TODO_TOOLS } from "#test/helpers/sdk";
import { toolCall } from "#test-helpers";

const counts = (model: SummaryModel) =>
  Object.fromEntries(model.counts.map((count) => [count.key, count.value]));

it("carries the main agent's profile with no subagents, and follows it across /tree", async () => {
  const dir = offlineAgentDir();
  const manager = SessionManager.inMemory(dir);
  manager.appendMessage({ role: "user", content: "Before the profile", timestamp: 1 });
  manager.appendMessage(fauxAssistantMessage("Noted.", { timestamp: 2 }));
  const before = manager.getLeafId()!;
  manager.appendCustomEntry(MAIN_AGENT_ENTRY, {
    version: 1,
    profile: {
      name: "reviewer",
      displayName: "Reviewer",
      description: "Reviews changes",
      promptMode: "append",
      systemPrompt: "Review.",
    },
  });
  const withProfile = manager.getLeafId()!;

  let bus: ActionBus | undefined;
  const changed: string[] = [];
  const h = await startParent({
    dir,
    manager,
    extensions: [
      (pi) => {
        bus = pi.events;
        onViewChanged(pi.events, (id) => changed.push(id));
      },
    ],
  });
  const summary = () => {
    const model = readView(bus!, SUBAGENT_SUMMARY_VIEW);
    expect(isViewModel("summary", model)).toBe(true);
    return model as SummaryModel;
  };
  // Restored at start: the profile, and no subagent at all.
  expect(summary().profile).toEqual({
    name: "reviewer",
    label: "Reviewer",
    description: "Reviews changes",
  });
  expect(counts(summary()).total).toBe(0);

  changed.length = 0;
  await h.session.navigateTree(before, { summarize: false });
  expect(changed).toContain(SUBAGENT_SUMMARY_VIEW);
  expect(summary().profile).toBeUndefined();

  changed.length = 0;
  await h.session.navigateTree(withProfile, { summarize: false });
  expect(changed).toContain(SUBAGENT_SUMMARY_VIEW);
  expect(summary().profile?.name).toBe("reviewer");
}, 30_000);

it("marks a running subagent live, leaves the tasks unmarked, and drops the marks once it finishes", async () => {
  let bus: ActionBus | undefined;
  const h = await startParent({
    tools: TODO_TOOLS,
    extensions: [todoExtension, (pi) => void (bus = pi.events)],
  });
  const child = gated(fauxAssistantMessage("Finished."));
  h.script({
    parent: [
      toolCall("todo_upsert", {
        tasks: [
          { key: "1", subject: "Write the collector", status: "in_progress" },
          { key: "2", subject: "Review it" },
        ],
      }),
      delegate("Work"),
      fauxAssistantMessage("Started."),
      fauxAssistantMessage("Noted."),
    ],
    child: [child.step],
  });
  await h.session.prompt("Plan and delegate");
  await child.started;
  const [id] = h.agentIds();

  const live = collectViews(bus!);
  for (const entry of live) expect(isViewModel(entry.kind, entry.model)).toBe(true);
  const find = (views: ViewEntry[], viewId: string) =>
    views.find((entry) => entry.id === viewId)?.model;

  // Tasks are persisted: nothing in their summary or widget is process-bound.
  for (const viewId of ["todo.summary", "todo.widget"])
    expect(JSON.stringify(find(live, viewId))).not.toContain('"live"');
  expect((find(live, "todo.summary") as SummaryModel).active).toEqual({
    id: "1",
    label: "Write the collector",
  });

  // The running subagent is this process's: its count and active item are marked live.
  const liveSummary = find(live, SUBAGENT_SUMMARY_VIEW) as SummaryModel;
  expect(counts(liveSummary)).toMatchObject({ running: 1, total: 1 });
  expect(liveSummary.active).toMatchObject({ id, live: true });
  expect(liveSummary.counts.filter((count) => count.live).map((count) => count.key)).toContain(
    "running",
  );

  // The widget's heading is active, and its row carries the live mark.
  const liveWidget = find(live, "subagent.widget") as WidgetModel;
  expect(liveWidget.active).toBe(true);
  expect(liveWidget.rows).toHaveLength(1);
  expect(liveWidget.rows[0]!.live).toBeDefined();

  // The explorer's badge is live too.
  expect((find(live, "subagent.explorer") as ExplorerModel).items).toMatchObject([
    { id, badge: { live: expect.anything() } },
  ]);

  child.release();
  await untilAnnounced(h);
  await h.session.waitForIdle();
  // A finished agent is history: nothing about it is process-bound.
  const after = collectViews(bus!);
  expect(counts(find(after, SUBAGENT_SUMMARY_VIEW) as SummaryModel)).toMatchObject({
    running: 0,
    completed: 1,
  });
  expect(find(after, "subagent.widget")).toBeUndefined();
  expect((find(after, "subagent.explorer") as ExplorerModel).items).toMatchObject([
    { id, badge: { text: "done", tone: "success" } },
  ]);
}, 30_000);
