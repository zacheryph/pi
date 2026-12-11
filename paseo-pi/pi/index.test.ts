import { connect } from "node:net";
import { actionRegistry, type ActionBus } from "pi-surface/actions";
import { listFormConsumers } from "pi-surface/consumers";
import { viewRegistry } from "pi-surface/views";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PiChannel } from "../server/channel.js";
import { dial, helloWith } from "../server/test-utils/channel-client.js";
import {
  CHANNEL_ENV,
  CHANNEL_TOKEN_ENV,
  type CloseMessage,
  type ExtensionHello,
  type ExtensionMessage,
  type SessionEndReason,
  type SessionStartReason,
} from "../shared/channel-protocol.js";
import personalPiChannel, { type ChannelPiApi, type ChannelSessionContext } from "./index.js";
import type { QuestionDialogs } from "./questions.js";
import { testBus } from "./test-utils/bus.js";

const channels: PiChannel[] = [];

/** Pi's dialogs, as a session in RPC mode has them; nothing here answers. */
const dialogs = (): QuestionDialogs => ({
  input: () => new Promise(() => undefined),
  notify: () => undefined,
});
afterEach(() => {
  for (const channel of channels.splice(0)) channel.close();
});

function openChannel() {
  const hellos: ExtensionHello[] = [];
  const closes: Array<SessionEndReason | "lost"> = [];
  const closeMessages: Array<CloseMessage | undefined> = [];
  const refusals: string[] = [];
  const messages: ExtensionMessage[] = [];
  const channel = new PiChannel({
    onHello: (hello) => hellos.push(hello),
    onMessage: (message) => messages.push(message),
    onClose: (reason, close) => {
      closes.push(reason);
      closeMessages.push(close);
    },
    onRefused: (why) => refusals.push(why),
  });
  channels.push(channel);
  return { channel, hellos, closes, closeMessages, refusals, messages };
}

type Env = Record<string, string | undefined>;

/** One copy of the extension, as Pi loads it for one session, on the process environment `env`. */
function load(
  env: Env,
  warnings: string[] = [],
  bus: ActionBus = testBus(),
  branch: unknown[] = [],
  ui?: QuestionDialogs,
) {
  const starts: Array<(event: { reason: SessionStartReason }, ctx: ChannelSessionContext) => void> =
    [];
  const shutdowns: Array<(event: { reason: SessionEndReason }) => void> = [];
  const pi = {
    events: bus,
    on(event: string, handler: never) {
      if (event === "session_start") starts.push(handler);
      if (event === "session_shutdown") shutdowns.push(handler);
    },
  } as ChannelPiApi;
  let answered = 0;
  personalPiChannel(pi, {
    env,
    pid: 7,
    warn: (message) => warnings.push(message),
    viewDelayMs: 10,
    connect: (address) => {
      const socket = connect(address);
      socket.on("data", () => (answered += 1));
      return socket;
    },
  });
  return {
    start(mode: string, id: string, reason: SessionStartReason = "startup") {
      const ctx: ChannelSessionContext = {
        mode,
        ...(ui ? { ui } : {}),
        sessionManager: {
          getSessionId: () => id,
          getSessionFile: () => `/sessions/${id}.jsonl`,
          getCwd: () => "/work",
          getBranch: () => branch,
        },
      };
      for (const handler of starts) handler({ reason }, ctx);
    },
    shutdown(reason: SessionEndReason) {
      for (const handler of shutdowns) handler({ reason });
    },
    /** Whether the provider's hello reached this copy. */
    answered: () => answered > 0,
  };
}

describe("the internal extension", () => {
  it("connects the session Paseo started once, and takes the token out of the environment", async () => {
    const { channel, hellos } = openChannel();
    const env: Env = { ...channel.env, PATH: "/bin" };
    load(env).start("rpc", "root");
    await vi.waitFor(() => expect(hellos).toHaveLength(1));
    expect(hellos[0]).toEqual(
      helloWith(channel.env[CHANNEL_TOKEN_ENV]!, {
        pid: 7,
        session: { id: "root", file: "/sessions/root.jsonl", cwd: "/work" },
      }),
    );
    expect(env).toEqual({ PATH: "/bin" });
  });

  it("never connects a subagent child in the same process", async () => {
    const { channel, hellos, refusals } = openChannel();
    const env: Env = { ...channel.env };
    // A child runs in print mode: it neither connects nor takes the token.
    load(env).start("print", "early-child");
    expect(env).toEqual(channel.env);
    load(env).start("rpc", "root");
    // Once the root has taken the token, even a child in RPC mode has nothing to connect with.
    load(env).start("print", "child");
    load(env).start("rpc", "rpc-child");
    await vi.waitFor(() => expect(hellos).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(hellos.map((hello) => hello.session.id)).toEqual(["root"]);
    expect(refusals).toEqual([]);
  });

  it("closes with the session's reason when the session ends", async () => {
    const { channel, hellos, closes } = openChannel();
    const env: Env = { ...channel.env };
    const root = load(env);
    root.start("rpc", "root");
    await vi.waitFor(() => expect(root.answered()).toBe(true));
    root.shutdown("quit");
    await vi.waitFor(() => expect(closes).toEqual(["quit"]));
    expect(hellos).toHaveLength(1);
    expect(env).toEqual({});
  });

  it("hands the next token to the copy that follows a reload, which connects once with it", async () => {
    const { channel, hellos, closes, refusals } = openChannel();
    const first = channel.env[CHANNEL_TOKEN_ENV]!;
    const env: Env = { ...channel.env };
    const before = load(env);
    before.start("rpc", "root");
    await vi.waitFor(() => expect(before.answered()).toBe(true));
    before.shutdown("reload");
    expect(env[CHANNEL_ENV]).toBe(channel.env[CHANNEL_ENV]);
    expect(env[CHANNEL_TOKEN_ENV]).toMatch(/^[0-9a-f]{64}$/);
    expect(env[CHANNEL_TOKEN_ENV]).not.toBe(first);

    const second = env[CHANNEL_TOKEN_ENV]!;
    load(env).start("rpc", "root", "reload");
    await vi.waitFor(() =>
      expect(hellos.map((hello) => hello.reason)).toEqual(["startup", "reload"]),
    );
    // The close is reported unless the successor's hello was read first and replaced it.
    expect([[], ["reload"]]).toContainEqual(closes);
    expect(env).toEqual({});

    // The live connection's token does not work a second time.
    await dial(channel.env[CHANNEL_ENV]!, helloWith(second)).closed;
    expect(refusals).toEqual(["its token is wrong or already used"]);
    expect(channel.connected).toBe(true);

    // A successor Pi started with a stale environment reconnects with the token an earlier
    // connection already presented, and the channel takes it over (see server/channel.ts).
    const respawn = dial(channel.env[CHANNEL_ENV]!, helloWith(first, { pid: 666 }));
    await vi.waitFor(() => expect(respawn.received()).not.toBe(""));
    expect(hellos.map((hello) => hello.pid)).toEqual([7, 7, 666]);
    expect(respawn.socket.destroyed).toBe(false);
    expect(channel.connected).toBe(true);
  });

  it("says so, on both sides, when Pi switches sessions before the provider's hello arrived", async () => {
    const { channel, hellos, closes, closeMessages } = openChannel();
    const env: Env = { ...channel.env };
    const warnings: string[] = [];
    const before = load(env, warnings);
    before.start("rpc", "root");
    // Pi reloads at once: the provider has not answered yet.
    before.shutdown("reload");
    expect(before.answered()).toBe(false);
    expect(env).toEqual({});
    expect(warnings).toEqual([
      "Personal Pi: the session ended (reload) before the provider's hello arrived; the session that follows has no channel.",
    ]);
    await vi.waitFor(() => expect(closes).toEqual(["reload"]));
    expect(closeMessages).toEqual([{ type: "close", reason: "reload", handover: false }]);
    expect(hellos).toHaveLength(1);
  });

  it("sends the session's subagents once the provider answers, then as they change", async () => {
    const { channel, messages } = openChannel();
    const env: Env = { ...channel.env };
    const bus = testBus();
    const branch: unknown[] = [];
    const root = load(env, [], bus, branch);
    root.start("rpc", "root");
    const lists = () => messages.filter((message) => message.type === "subagents");
    await vi.waitFor(() => expect(lists()).toEqual([{ type: "subagents", agents: [] }]));
    branch.push({
      type: "custom",
      customType: "subagent:record",
      data: { version: 2, id: "a", type: "Explore", description: "Survey", status: "running" },
    });
    bus.emit("subagent:session:created", {
      sessionId: "child",
      parentSessionId: "root",
      agentId: "a",
      toolCallId: "call-a",
    });
    await vi.waitFor(() => expect(lists()).toHaveLength(2));
    expect(lists()[1]).toEqual({
      type: "subagents",
      agents: [
        { id: "a", agentType: "Explore", title: "Survey", state: "running", toolCallId: "call-a" },
      ],
    });
  });

  it("sends every view once the provider answers, then each changed view on its own", async () => {
    const { channel, messages: all } = openChannel();
    // This test follows the views alone.
    const sent = () => all.filter((message) => message.type !== "subagents");
    const env: Env = { ...channel.env };
    const bus = testBus();
    const views = viewRegistry(bus);
    let rows = ["write tests"];
    const model = () => ({ title: "Tasks", rows: rows.map((left) => ({ left })) });
    views.define({ id: "todo.widget", kind: "widget", title: "Tasks", model });
    views.define({ id: "stash.widget", kind: "widget", title: "Stash", model: () => undefined });
    const root = load(env, [], bus);
    root.start("rpc", "root");
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toEqual({
      type: "views",
      views: [
        { id: "stash.widget", kind: "widget", title: "Stash", model: null },
        { id: "todo.widget", kind: "widget", title: "Tasks", model: model() },
      ],
    });

    rows = ["write tests", "ship"];
    views.changed("todo.widget");
    views.changed("todo.widget");
    views.changed("stash.widget");
    await vi.waitFor(() => expect(sent()).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent().slice(1)).toEqual([
      {
        type: "view",
        id: "todo.widget",
        view: { id: "todo.widget", kind: "widget", title: "Tasks", model: model() },
      },
    ]);

    // Nothing after the session ends.
    root.shutdown("quit");
    rows = [];
    views.changed("todo.widget");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent()).toHaveLength(2);
  });

  it("sends no views before the provider has answered", async () => {
    const { channel, messages, refusals } = openChannel();
    const env: Env = { ...channel.env, [CHANNEL_TOKEN_ENV]: "not-the-token" };
    const bus = testBus();
    viewRegistry(bus).define({
      id: "todo.widget",
      kind: "widget",
      title: "Tasks",
      model: () => ({ title: "Tasks", rows: [] }),
    });
    load(env, [], bus).start("rpc", "root");
    await vi.waitFor(() => expect(refusals).toHaveLength(1));
    expect(messages).toEqual([]);
  });

  it("runs the provider's actions, and answers forms for as long as it is connected", async () => {
    const { channel, messages, hellos } = openChannel();
    const env: Env = { ...channel.env };
    const bus = testBus();
    actionRegistry(bus).define({
      id: "todo.unblock",
      title: "Reply",
      handler: (args) => ({ got: args ?? null }),
    });
    const root = load(env, [], bus, [], dialogs());
    root.start("rpc", "root");
    await vi.waitFor(() => expect(root.answered()).toBe(true));
    expect(hellos).toHaveLength(1);

    channel.send({ type: "action", requestId: "r1", action: "todo.unblock", args: { text: "8" } });
    await vi.waitFor(() =>
      expect(messages.filter((message) => message.type === "action.result")).toEqual([
        { type: "action.result", requestId: "r1", ok: true, result: { got: { text: "8" } } },
      ]),
    );
    // Every questionnaire goes to Paseo as a question request, so pi-ask hands them over.
    expect(listFormConsumers(bus)).toEqual([{ name: "paseo" }]);
    // Whether an Attention client watches changes nothing.
    channel.send({ type: "forms", answer: false });
    channel.send({ type: "forms", answer: true });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(listFormConsumers(bus)).toEqual([{ name: "paseo" }]);

    root.shutdown("quit");
    expect(listFormConsumers(bus)).toEqual([]);
  });

  it("answers no forms without Pi's dialogs to ask them in", async () => {
    const { channel } = openChannel();
    const env: Env = { ...channel.env };
    const bus = testBus();
    const root = load(env, [], bus);
    root.start("rpc", "root");
    await vi.waitFor(() => expect(root.answered()).toBe(true));
    expect(listFormConsumers(bus)).toEqual([]);
  });

  it("stops answering forms when the provider goes away", async () => {
    const { channel } = openChannel();
    const env: Env = { ...channel.env };
    const bus = testBus();
    const root = load(env, [], bus, [], dialogs());
    root.start("rpc", "root");
    await vi.waitFor(() => expect(listFormConsumers(bus)).toEqual([{ name: "paseo" }]));
    channel.close();
    await vi.waitFor(() => expect(listFormConsumers(bus)).toEqual([]));
  });

  it("offers to answer no forms when the provider refused it", async () => {
    const { channel, refusals } = openChannel();
    const env: Env = { ...channel.env, [CHANNEL_TOKEN_ENV]: "not-the-token" };
    const bus = testBus();
    load(env, [], bus, [], dialogs()).start("rpc", "root");
    await vi.waitFor(() => expect(refusals).toHaveLength(1));
    expect(listFormConsumers(bus)).toEqual([]);
  });

  it("stays dormant when Pi was not started with a channel", () => {
    const env: Env = { PATH: "/bin" };
    const copy = load(env);
    copy.start("rpc", "root");
    copy.shutdown("quit");
    expect(env).toEqual({ PATH: "/bin" });
  });
});
