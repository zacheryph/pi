/**
 * What a Personal Pi session owes the user keeps it from being stopped, and outlasts it: a task
 * waiting on the user (pi-todo's `todo.attention`) reaches the provider through paseo/pi-provider's
 * internal extension, counts as owed (`paseo/pi-provider/shared/attention.ts`, pi-surface's rule), and is
 * published in the agent's Paseo metadata (`paseo/pi-provider/server/attention.ts`), where the Attention
 * plugin reads it (`paseo/attention/client/items.ts`). The session's end keeps it; the reply that
 * answers it removes it, and so does the message the plugin sends with the user's answer.
 */
import { afterEach, expect, it, vi } from "vitest";
import { messageOf } from "../../paseo/attention/client/compose.ts";
import { readAttention } from "../../paseo/attention/client/items.ts";
import { entryOf, sessionOf } from "../../paseo/attention/client/model.ts";
import { createActionRouter } from "../../paseo/pi-provider/server/actions.ts";
import { createAttentionPublisher } from "../../paseo/pi-provider/server/attention.ts";
import { PiChannel } from "../../paseo/pi-provider/server/channel.ts";
import { silentLogger } from "../../paseo/pi-provider/server/logger.ts";
import { channelViews, createViewStore } from "../../paseo/pi-provider/server/views.ts";
import { owedIn } from "../../paseo/pi-provider/shared/attention.ts";
import { bundlePath, defineScenario, session, tool, untilMessages } from "#test/support/session";

const EXTENSION = bundlePath("paseo/pi-provider/pi/index.ts");
const AGENT = "agent-1";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/**
 * The provider's half for one session, wired as `paseo/pi-provider/server/provider.ts` wires it: views
 * to the store, requests through the router, and each change of views published for the agent.
 */
function provider() {
  const metadata: Record<string, unknown> = {};
  const attention = createAttentionPublisher();
  attention.connect({
    read: async () => metadata,
    async write(_agentId, patch) {
      for (const [key, value] of Object.entries(patch))
        if (value === null) delete metadata[key];
        else metadata[key] = value;
    },
  });
  const store = createViewStore();
  const router = createActionRouter();
  const views = channelViews({ store, sessionId: "session-1", logger: silentLogger });
  const channel = new PiChannel({
    onHello: () => router.connected("session-1"),
    onMessage: (message) => {
      views.message(message);
      router.message("session-1", message);
      if (message.type === "views" || message.type === "view")
        attention.report(AGENT, store.list({ sessionId: "session-1" })[0]?.views ?? []);
    },
    onClose: () => {
      views.ended();
      router.ended("session-1");
    },
  });
  cleanups.push(() => {
    channel.close();
    attention.close();
  });
  store.open("session-1", AGENT);
  router.open("session-1", AGENT, (message) => channel.send(message));
  const owed = () => owedIn(store.list({ sessionId: "session-1" })[0]?.views ?? []);
  /** What the Attention plugin reads from the agent. */
  const shown = () => readAttention(metadata);
  return { channel, router, store, owed, shown, metadata };
}

function withChannel(channel: PiChannel, scenario: ReturnType<typeof defineScenario>) {
  return (api: Parameters<ReturnType<typeof defineScenario>>[0]) => {
    for (const [name, value] of Object.entries(channel.env)) {
      cleanups.push(() => delete process.env[name]);
      process.env[name] = value;
    }
    return scenario(api);
  };
}

const WAIT = tool("todo_upsert", {
  tasks: [
    { key: "limit", subject: "Pick the attempt limit", status: "waiting", message: "5 or 8?" },
  ],
});

it("owes a waiting task, publishes it, keeps it past the session's end, and drops it once answered", async () => {
  const first = provider();
  const pi = await session({
    mode: "rpc",
    settings: { extensions: [EXTENSION] },
    scenario: withChannel(
      first.channel,
      defineScenario({ replies: [[[WAIT], "The attempt limit is yours to pick."]] }),
    ),
  });
  // Connected with nothing waiting: nothing owed, nothing shown.
  await vi.waitFor(() => expect(first.store.isConnected("session-1")).toBe(true));
  expect(first.owed()).toEqual({ blocking: 0, owed: 0 });
  expect(first.shown()).toEqual([]);

  await pi.prompt("Plan the dead-letter queue");
  await vi.waitFor(() => expect(first.owed()).toEqual({ blocking: 0, owed: 1 }));
  const item = {
    id: "task:limit",
    title: "Pick the attempt limit",
    category: "task",
    reason: "5 or 8?",
    detail: "5 or 8?",
    state: "ready",
    since: expect.any(Number),
    ask: { ref: "todo:limit@1" },
  };
  await vi.waitFor(() =>
    expect(first.shown()).toEqual([{ name: "todo", items: [item], total: 1 }]),
  );

  // The session ends: the connection's end leaves the item as it was.
  await pi.dispose();
  await vi.waitFor(() => expect(first.store.isConnected("session-1")).toBe(false));
  expect(first.shown()).toEqual([{ name: "todo", items: [item], total: 1 }]);
});

it("stops owing a waiting task once the reply answers it, and shows it no more", async () => {
  const { channel, router, store, owed, shown } = provider();
  const pi = await session({
    mode: "rpc",
    settings: { extensions: [EXTENSION] },
    scenario: withChannel(
      channel,
      defineScenario({
        replies: [[[WAIT], "The attempt limit is yours to pick."], ["Using 8 attempts."]],
      }),
    ),
  });
  await pi.prompt("Plan the dead-letter queue");
  await vi.waitFor(() => expect(owed().owed).toBe(1));
  await vi.waitFor(() => expect(shown()).toHaveLength(1));
  const attention = store.get("session-1", "todo.attention")?.model as {
    items: Array<{ reply: { action: string; args: object } }>;
  };
  const reply = attention.items[0]!.reply;
  expect(
    await router.run({ agentId: AGENT }, reply.action, { ...reply.args, text: "8" }),
  ).toMatchObject({ ok: true });
  await untilMessages(pi, "todo:reply");
  await vi.waitFor(() => expect(owed()).toEqual({ blocking: 0, owed: 0 }));
  await vi.waitFor(() => expect(shown()).toEqual([]));
  await pi.dispose();
  expect(pi.extensionErrors).toEqual([]);
});

it("takes the Attention screen's message as the answer to each question in it", async () => {
  const { channel, shown, metadata } = provider();
  const pi = await session({
    mode: "rpc",
    settings: { extensions: [EXTENSION] },
    scenario: withChannel(
      channel,
      defineScenario({
        replies: [
          [
            [
              tool("todo_upsert", {
                tasks: [
                  {
                    key: "limit",
                    subject: "Pick the [attempt] limit",
                    status: "waiting",
                    message: "How many attempts?",
                    options: [{ label: "8", description: "What payments uses." }, { label: "5" }],
                  },
                  { key: "days", subject: "Retention", status: "waiting", message: "How long?" },
                ],
              }),
            ],
            "Two are yours.",
          ],
          ["Using 8 attempts and 30 days."],
        ],
      }),
    ),
  });
  await pi.prompt("Plan the dead-letter queue");
  await vi.waitFor(() => expect(shown()).toMatchObject([{ total: 2 }]));
  const screen = sessionOf(entryOf({ id: AGENT, title: "Queue", status: "idle", metadata })!);
  const [limit, days] = screen.asks.map(({ question }) => question);
  expect(limit!.options[0]).toEqual({ label: "8", description: "What payments uses." });
  const requests = pi.requests().length;
  await pi.prompt(
    messageOf(screen, {
      answers: new Map([
        [limit!.key, { picked: [0], text: "" }],
        [days!.key, { picked: [], text: "30 days\n\nbut payments for good" }],
      ]),
      ticked: new Set(),
      note: "Then open the PR.",
    }),
  );
  await vi.waitFor(() => expect(shown()).toEqual([]));
  const run = pi.toolRuns().length;
  expect(run).toBe(1);
  // One message and one turn: the agent is not woken again for each task.
  expect(pi.requests().length).toBe(requests + 1);
  const note = JSON.stringify(pi.requests().at(-1)!.messages);
  expect(note).toContain("limit: waiting → pending, by the user");
  expect(note).toContain("days: waiting → pending, by the user");
  await pi.dispose();
  expect(pi.extensionErrors).toEqual([]);
});
