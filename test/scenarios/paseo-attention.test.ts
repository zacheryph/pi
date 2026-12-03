/**
 * What a Personal Pi session owes the user keeps it from being stopped, and outlasts it: a task
 * waiting on the user (pi-todo's `todo.attention`) reaches the provider through paseo-pi's
 * internal extension, counts as owed (`paseo-pi/shared/attention.ts`, pi-surface's rule), and is
 * saved for the agent (`paseo-pi/server/attention-files.ts`) as it changes. The session's end
 * keeps the saved item; the reply that answers it removes it.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createActionRouter } from "../../paseo-pi/server/actions.ts";
import { createAttentionFiles } from "../../paseo-pi/server/attention-files.ts";
import { PiChannel } from "../../paseo-pi/server/channel.ts";
import { silentLogger } from "../../paseo-pi/server/logger.ts";
import { channelViews, createViewStore } from "../../paseo-pi/server/views.ts";
import { owedIn } from "../../paseo-pi/shared/attention.ts";
import { defineScenario, session, tool, untilMessages } from "#test/support/session";

const EXTENSION = resolve(import.meta.dirname, "../../paseo-pi/pi/index.ts");
const AGENT = "agent-1";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/**
 * The provider's half for one session, wired as `paseo-pi/server/provider.ts` wires it: views
 * to the store, requests through the router, and each change of views saved for the agent.
 */
function provider() {
  const directory = mkdtempSync(join(tmpdir(), "paseo-attention-"));
  const files = createAttentionFiles({ directory });
  const store = createViewStore();
  const router = createActionRouter();
  const views = channelViews({ store, sessionId: "session-1", logger: silentLogger });
  const channel = new PiChannel({
    onHello: () => router.connected("session-1"),
    onMessage: (message) => {
      views.message(message);
      router.message("session-1", message);
      if (message.type === "views" || message.type === "view")
        files.save(AGENT, "session-1", store.list({ sessionId: "session-1" })[0]?.views ?? []);
    },
    onClose: () => {
      views.ended();
      router.ended("session-1");
    },
  });
  cleanups.push(() => {
    channel.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.open("session-1", AGENT);
  router.open("session-1", AGENT, (message) => channel.send(message));
  const owed = () => owedIn(store.list({ sessionId: "session-1" })[0]?.views ?? []);
  const saved = async () => {
    await files.flush();
    try {
      return JSON.parse(readFileSync(join(directory, `${AGENT}.json`), "utf8"));
    } catch {
      return undefined;
    }
  };
  return { channel, router, store, owed, saved };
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

it("owes a waiting task, saves it, keeps it past the session's end, and drops it once answered", async () => {
  const first = provider();
  const pi = await session({
    mode: "rpc",
    settings: { extensions: [EXTENSION] },
    scenario: withChannel(
      first.channel,
      defineScenario({ replies: [[[WAIT], "The attempt limit is yours to pick."]] }),
    ),
  });
  // Connected with nothing waiting: nothing owed, nothing saved.
  await vi.waitFor(() => expect(first.store.isConnected("session-1")).toBe(true));
  expect(first.owed()).toEqual({ blocking: 0, owed: 0 });
  expect(await first.saved()).toBeUndefined();

  await pi.prompt("Plan the dead-letter queue");
  await vi.waitFor(() => expect(first.owed()).toEqual({ blocking: 0, owed: 1 }));
  const saved = await first.saved();
  expect(saved).toMatchObject({ version: 1, agentId: AGENT, sessionId: "session-1" });
  expect(saved.views).toEqual([
    expect.objectContaining({
      id: "todo.attention",
      model: {
        items: [expect.objectContaining({ id: "task:limit", reply: expect.anything() })],
        total: 1,
      },
    }),
  ]);

  // The session ends: the connection's end leaves the saved item as it was.
  await pi.dispose();
  await vi.waitFor(() => expect(first.store.isConnected("session-1")).toBe(false));
  expect((await first.saved()).views).toEqual(saved.views);
});

it("stops owing a waiting task once the reply answers it, and removes what was saved", async () => {
  const { channel, router, store, owed, saved } = provider();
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
  expect(await saved()).toBeDefined();
  const attention = store.get("session-1", "todo.attention")?.model as {
    items: Array<{ reply: { action: string; args: object } }>;
  };
  const reply = attention.items[0]!.reply;
  expect(
    await router.run({ agentId: AGENT }, reply.action, { ...reply.args, text: "8" }),
  ).toMatchObject({ ok: true });
  await untilMessages(pi, "todo:reply");
  await vi.waitFor(() => expect(owed()).toEqual({ blocking: 0, owed: 0 }));
  expect(await saved()).toBeUndefined();
  await pi.dispose();
  expect(pi.extensionErrors).toEqual([]);
});
