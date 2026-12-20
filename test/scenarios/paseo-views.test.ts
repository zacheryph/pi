/**
 * Personal Pi for Paseo's internal extension (`paseo/pi-provider/pi/index.ts`) sends
 * the session's pi-surface views one view at a time (paseo/pi-provider's channel across
 * pi-todo and pi-stash): every view once the provider has answered, then one
 * message per changed view, coalesced, and nothing for a view that did not
 * change. The provider's store (`paseo/pi-provider/server/views.ts`) ends up holding
 * what each view shows.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { PiChannel } from "../../paseo/pi-provider/server/channel.ts";
import { silentLogger } from "../../paseo/pi-provider/server/logger.ts";
import { channelViews, createViewStore } from "../../paseo/pi-provider/server/views.ts";
import type {
  ExtensionMessage,
  ViewMessage,
  ViewsMessage,
} from "../../paseo/pi-provider/shared/channel-protocol.ts";
import { VIEW_DELAY_MS } from "../../paseo/pi-provider/pi/views.ts";
import { bundlePath, defineScenario, session, tool } from "#test/support/session";

const EXTENSION = bundlePath("paseo/pi-provider/pi/index.ts");
/** Long enough for every pending view to have been read and sent. */
const SETTLE_MS = 3 * VIEW_DELAY_MS;

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const ids = (messages: readonly ExtensionMessage[]) =>
  messages.map((message) => (message.type === "view" ? message.id : message.type));
const of = (prefix: string, messages: readonly ExtensionMessage[]) =>
  ids(messages).filter((id) => id.startsWith(prefix));

/** Ids of the views sent again with nothing changed since the last time. */
function repeated(messages: readonly ExtensionMessage[]): string[] {
  const last = new Map<string, string>();
  return messages.flatMap((message) => {
    if (message.type !== "view") return [];
    const shown = JSON.stringify(message.view);
    if (last.get(message.id) === shown) return [message.id];
    last.set(message.id, shown);
    return [];
  });
}

it("sends every view on connect, then one message per changed view", async () => {
  const store = createViewStore();
  const messages: ExtensionMessage[] = [];
  const views = channelViews({ store, sessionId: "session-1", logger: silentLogger });
  const channel = new PiChannel({
    onHello: () => store.open("session-1", "agent-1"),
    onMessage: (message) => {
      messages.push(message);
      views.message(message);
    },
    onClose: () => views.ended(),
  });
  cleanups.push(() => channel.close());

  const scenario = defineScenario({
    replies: [
      [
        [
          tool("todo_upsert", {
            tasks: [
              { key: "retry", subject: "Move retries into the queue worker" },
              { key: "dlq", subject: "Dead-letter jobs" },
            ],
          }),
          tool("stash_put", { name: "plan", content: "1. retries\n2. dead letters\n" }),
        ],
        "Planned.",
      ],
      [[tool("todo_upsert", { tasks: [{ key: "retry", status: "in_progress" }] })], "On it."],
      [[tool("stash_put", { name: "notes", content: "attempt limit: 5\n" })], "Noted."],
    ],
  });
  const pi = await session({
    mode: "rpc",
    settings: { extensions: [EXTENSION] },
    // The provider starts Pi with the channel in its environment; the harness clears
    // token-like variables when it opens the session, so set them as extensions load.
    scenario: (api) => {
      for (const [name, value] of Object.entries(channel.env)) {
        cleanups.push(() => delete process.env[name]);
        process.env[name] = value;
      }
      return scenario(api);
    },
  });

  // Every view the bundle defines, at once, once the provider has answered.
  await vi.waitFor(() => expect(messages.length).toBeGreaterThan(0));
  const [first] = messages as [ViewsMessage];
  expect(first.type).toBe("views");
  expect(first.views.map((view) => view.id)).toEqual(
    expect.arrayContaining([
      "todo.widget",
      "todo.explorer",
      "todo.summary",
      "stash.explorer",
      "stash.summary",
    ]),
  );

  await pi.prompt("Plan the retry work and stash the plan");
  await sleep(SETTLE_MS);

  // One todo changes: one message for each todo view it changed, none for the stash.
  // pi-todo announces todo.attention too, but nothing waits on the user: it stays unsent.
  let mark = messages.length;
  await pi.prompt("Start the retries");
  await sleep(SETTLE_MS);
  const todoTurn = messages.slice(mark);
  expect(todoTurn.every((message) => message.type === "view")).toBe(true);
  expect(of("todo.", todoTurn).sort()).toEqual(["todo.explorer", "todo.summary", "todo.widget"]);
  expect(of("stash.", todoTurn)).toEqual([]);
  const widget = todoTurn.find(
    (message): message is ViewMessage => message.type === "view" && message.id === "todo.widget",
  );
  expect(JSON.stringify(widget?.view?.model)).toContain("Move retries into the queue worker");

  // One stash entry: messages for the stash's views, none for the todos.
  mark = messages.length;
  await pi.prompt("Stash the attempt limit");
  await sleep(SETTLE_MS);
  const stashTurn = messages.slice(mark);
  expect(stashTurn.every((message) => message.type === "view")).toBe(true);
  expect(of("stash.", stashTurn).sort()).toEqual(["stash.explorer", "stash.summary"]);
  expect(of("todo.", stashTurn)).toEqual([]);

  // A view that keeps changing, as the session's token counts do, is sent again in a turn longer
  // than VIEW_DELAY_MS; one that did not change never is.
  expect(repeated(messages)).toEqual([]);

  // The provider's store holds what each view shows now.
  const held = store.list({ agentId: "agent-1" })[0]?.views ?? [];
  expect(JSON.stringify(held.find((view) => view.id === "stash.explorer")?.model)).toContain(
    "notes",
  );
  expect(held.find((view) => view.id === "todo.widget")?.model).toEqual(widget?.view?.model);

  await pi.dispose();
  await vi.waitFor(() => expect(store.list()[0]?.views).toEqual([]));
});
