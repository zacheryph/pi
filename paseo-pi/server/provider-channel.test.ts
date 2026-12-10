import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setImmediate as nextTick } from "node:timers/promises";
import { PROVIDER_CAPABILITIES, type ProviderEvent } from "@getpaseo/plugin/server/provider";
import { describe, expect, onTestFinished, test, vi } from "vitest";

import { actionRegistry } from "pi-surface/actions";
import { listFormConsumers } from "pi-surface/consumers";
import { viewRegistry } from "pi-surface/views";

import personalPiChannel, { type ChannelPiApi, type ChannelSessionContext } from "../pi/index.js";
import { testBus } from "../pi/test-utils/bus.js";
import { CHANNEL_ENV, CHANNEL_TOKEN_ENV } from "../shared/channel-protocol.js";
import { createActionRouter, type ActionRouter } from "./actions.js";
import { createAttentionFiles, type AttentionFiles } from "./attention-files.js";
import { createStopGate, type StopGate } from "./stop-gate.js";
import type { Logger } from "./logger.js";
import type { PiRuntime, PiStartSessionInput } from "./runtime.js";
import { createPersonalPiProvider } from "./provider.js";
import { FakePi } from "./test-utils/fake-pi.js";
import { createViewStore, type ViewStore } from "./views.js";
import { isolatePaseoHome } from "./test-utils/isolated-paseo-home.js";

isolatePaseoHome();

function recordingLogger() {
  const lines: Array<{ level: string; message?: string; context: object }> = [];
  const record =
    (level: string) =>
    (context: object, message?: string): void => {
      lines.push({ level, message, context });
    };
  const logger: Logger = {
    debug: record("debug"),
    info: record("info"),
    warn: record("warn"),
    error: record("error"),
  };
  return { logger, lines };
}

/** A connection on `runtime`, and the `session.open` it was sent; nothing waits for the open. */
async function sendOpen(
  runtime: PiRuntime,
  extensionPath: string | null,
  views?: ViewStore,
  actions?: ActionRouter,
  more: {
    attention?: AttentionFiles;
    stopGate?: StopGate;
    subagentListWaitMs?: number;
    /** Reopen Pi's saved session, replaying its history. */
    reopen?: boolean;
  } = {},
) {
  const { logger, lines } = recordingLogger();
  const { reopen, ...options } = more;
  const provider = createPersonalPiProvider({
    runtime,
    logger,
    extensionPath,
    ...(views ? { views } : {}),
    ...(actions ? { actions } : {}),
    ...options,
  });
  const connection = await provider.connect({ versions: [1], capabilities: PROVIDER_CAPABILITIES });
  onTestFinished(() => connection.close());
  const events: ProviderEvent[] = [];
  connection.onEvent((event) => events.push(event));
  await connection.send({
    type: "session.open",
    requestId: "open-1",
    sessionId: "session-1",
    config: {
      cwd: "/work",
      env: { PASEO_AGENT_ID: "agent-1" },
      mcpServers: {},
      settings: {},
      persist: true,
    },
    ...(reopen
      ? {
          history: "replay" as const,
          persistence: {
            version: 1,
            data: { sessionId: "pi-session-1", sessionFile: "/tmp/pi-session", cwd: "/work" },
          },
        }
      : { history: "skip" as const }),
  });
  const until = async (type: ProviderEvent["type"]) => {
    for (let i = 0; i < 200 && !events.some((event) => event.type === type); i += 1) {
      await nextTick();
    }
    expect(events.map((event) => event.type)).toContain(type);
  };
  return { connection, events, lines, until };
}

async function openSession(
  extensionPath: string | null,
  views?: ViewStore,
  actions?: ActionRouter,
) {
  const pi = new FakePi();
  const opened = await sendOpen(pi, extensionPath, views, actions);
  await opened.until("session.ready");
  return { pi, ...opened, env: pi.recordedLaunches[0]?.env ?? {} };
}

/** The channel's socket in the environment Pi was started with. */
function socketOf(env: Record<string, string> | undefined): string {
  const address = env?.[CHANNEL_ENV];
  if (!address) throw new Error("Pi was started without a channel");
  return address;
}

/** The internal extension as Pi would run it for the session Paseo started, in RPC mode. */
function runExtension(
  env: Record<string, string | undefined>,
  bus = testBus(),
  branch: unknown[] = [],
) {
  let start: ((event: { reason: "startup" }, ctx: ChannelSessionContext) => void) | undefined;
  let shutdown: ((event: { reason: "quit" }) => void) | undefined;
  const pi = {
    events: bus,
    on(event: string, handler: never) {
      if (event === "session_start") start = handler;
      if (event === "session_shutdown") shutdown = handler;
    },
  } as ChannelPiApi;
  personalPiChannel(pi, { env: { ...env }, viewDelayMs: 10 });
  start?.(
    { reason: "startup" },
    {
      mode: "rpc",
      sessionManager: {
        getSessionId: () => "pi-session-1",
        getSessionFile: () => "/tmp/pi-session",
        getCwd: () => "/work",
        getBranch: () => branch,
      },
    },
  );
  return { quit: () => shutdown?.({ reason: "quit" }) };
}

describe("the session's channel", () => {
  test("starts Pi with a channel that the internal extension connects to once", async () => {
    const { connection, lines, env } = await openSession("/plugin/pi/index.ts");
    const address = env[CHANNEL_ENV];
    expect(address).toBeTruthy();
    expect(env[CHANNEL_TOKEN_ENV]).toMatch(/^[0-9a-f]{64}$/);
    expect(env.PASEO_AGENT_ID).toBe("agent-1");

    runExtension(env);
    runExtension(env);
    await vi.waitFor(() =>
      expect(
        lines.filter((line) => line.level !== "debug" && line.message?.startsWith("Pi channel")),
      ).toEqual([
        {
          level: "info",
          message: "Pi channel: hello",
          context: {
            sessionId: "session-1",
            piSessionId: "pi-session-1",
            reason: "startup",
            pid: process.pid,
          },
        },
        {
          level: "warn",
          message: "Pi channel: refused a connection",
          context: { sessionId: "session-1", why: "its token is wrong or already used" },
        },
      ]),
    );

    await connection.send({ type: "session.close", requestId: "close-1", sessionId: "session-1" });
    await vi.waitFor(() => expect(existsSync(address!)).toBe(false));
  });

  test("a session opened again while its Pi stops gets a channel of its own, which stays", async () => {
    const pi = new FakePi();
    const { connection, until, events } = await sendOpen(pi, "/plugin/pi/index.ts");
    await until("session.ready");
    const first = socketOf(pi.recordedLaunches[0]?.env);
    // Paseo may open the id again while the first Pi is still stopping.
    await connection.send({ type: "session.close", requestId: "close-1", sessionId: "session-1" });
    await connection.send({
      type: "session.open",
      requestId: "open-2",
      sessionId: "session-1",
      config: { cwd: "/work", env: {}, mcpServers: {}, settings: {}, persist: true },
      history: "skip",
    });
    await vi.waitFor(() =>
      expect(events.filter((event) => event.type === "session.ready")).toHaveLength(2),
    );
    await vi.waitFor(() => expect(events.map((event) => event.type)).toContain("session.closed"));
    const second = socketOf(pi.recordedLaunches[1]?.env);
    expect(second).not.toBe(first);
    await vi.waitFor(() => expect(existsSync(first)).toBe(false));
    expect(existsSync(second)).toBe(true);
  });

  test("keeps the session's views by agent, as its extension sends them, until it closes", async () => {
    const store = createViewStore();
    const { connection, env } = await openSession("/plugin/pi/index.ts", store);
    expect(store.list()).toEqual([{ sessionId: "session-1", agentId: "agent-1", views: [] }]);
    const bus = testBus();
    const views = viewRegistry(bus);
    let text = "write tests";
    const model = () => ({ title: "Tasks", rows: [{ left: text }] });
    views.define({ id: "todo.widget", kind: "widget", title: "Tasks", model });
    const extension = runExtension(env, bus);
    const todo = () => ({ id: "todo.widget", kind: "widget", title: "Tasks", model: model() });
    await vi.waitFor(() =>
      expect(store.list({ agentId: "agent-1" })).toEqual([
        { sessionId: "session-1", agentId: "agent-1", views: [todo()] },
      ]),
    );
    text = "ship it";
    views.changed("todo.widget");
    await vi.waitFor(() => expect(store.get("session-1", "todo.widget")).toEqual(todo()));

    // The connection's end leaves the session no views; its close forgets it.
    extension.quit();
    await vi.waitFor(() => expect(store.list()[0]?.views).toEqual([]));
    await connection.send({ type: "session.close", requestId: "close-1", sessionId: "session-1" });
    await vi.waitFor(() => expect(store.list()).toEqual([]));
  });

  test("shows the session's tasks and counts in Paseo's displays, and lists Pi's commands again on each connection", async () => {
    const store = createViewStore();
    const { pi, events } = await openSession("/plugin/pi/index.ts", store);
    const ofType = <K extends ProviderEvent["type"]>(type: K) =>
      events.flatMap((event) =>
        event.type === type ? [event as Extract<ProviderEvent, { type: K }>] : [],
      );
    const tasks = (status: string) => ({
      id: "todo.explorer",
      kind: "explorer",
      title: "Todos",
      model: {
        title: "Todos",
        items: [{ id: "t1", label: "t1: Ship it", badge: { text: status } }],
      },
    });
    const counts = (value: number) => ({
      id: "todo.summary",
      kind: "summary",
      title: "Tasks",
      model: { counts: [{ key: "total", label: "tasks", value }] },
    });

    // What the extension sends as it connects, after Pi has registered another command.
    pi.latestSession().commands = [{ name: "todo", description: "Tasks", source: "extension" }];
    store.replace("session-1", [tasks("○ pending"), counts(2)]);
    store.set("session-1", "todo.explorer", tasks("✓ completed"));

    await vi.waitFor(() => expect(ofType("session.commands")).toHaveLength(2));
    expect(ofType("session.commands")[1]?.commands.at(-1)).toEqual({
      name: "todo",
      description: "Tasks",
      kind: "command",
    });
    expect(ofType("timeline.item").map((event) => event.item)).toEqual([
      {
        type: "todo",
        id: "todo:session-1",
        items: [{ id: "t1", text: "Ship it", status: "pending", completed: false }],
      },
      {
        type: "todo",
        id: "todo:session-1",
        items: [{ id: "t1", text: "Ship it", status: "completed", completed: true }],
      },
    ]);
    expect(ofType("session.metrics").at(-1)?.metrics).toEqual([
      { label: "Tasks", value: "2 tasks" },
    ]);
  });

  test("runs a client's actions and form answers in the session's Pi, and offers forms only while a client answers them", async () => {
    const router = createActionRouter();
    const { connection, env } = await openSession("/plugin/pi/index.ts", undefined, router);
    const bus = testBus();
    const calls: unknown[] = [];
    const actions = actionRegistry(bus);
    actions.define({
      id: "todo.unblock",
      title: "Reply",
      handler: (args) => {
        calls.push(["todo.unblock", args]);
        return { unblocked: "limit" };
      },
    });
    for (const id of ["ask.submit", "ask.cancel"])
      actions.define({
        id,
        title: id,
        handler: (args) => {
          calls.push([id, args]);
          return { status: id === "ask.submit" ? "answered" : "cancelled" };
        },
      });
    const ref = (action: string) => ({ action, args: { id: "call-1" } });
    viewRegistry(bus).define({
      id: "ask.questions",
      kind: "form",
      title: "Questions",
      model: () => ({
        questionnaires: [
          {
            id: "call-1",
            questions: [{ question: "Which limit?", options: [{ label: "5" }, { label: "8" }] }],
            submit: ref("ask.submit"),
            cancel: ref("ask.cancel"),
          },
        ],
      }),
    });
    const agent = { agentId: "agent-1" };

    // Pi has started, but its extension has not connected yet.
    expect(await router.run(agent, "todo.unblock", {})).toMatchObject({
      ok: false,
      code: "unavailable",
    });

    // A client that answers this agent's forms is watching before its Pi connects.
    const stopAnswering = router.answerForms(agent);
    const extension = runExtension(env, bus);
    await vi.waitFor(() =>
      expect(listFormConsumers(bus)).toEqual([{ name: "paseo", singleQuestionDialogs: true }]),
    );
    // It leaves: forms go back to Pi's dialogs; it returns: they come to Paseo again.
    stopAnswering();
    await vi.waitFor(() => expect(listFormConsumers(bus)).toEqual([]));
    router.answerForms(agent);
    await vi.waitFor(() =>
      expect(listFormConsumers(bus)).toEqual([{ name: "paseo", singleQuestionDialogs: true }]),
    );
    expect(await router.run(agent, "todo.unblock", { key: "limit", text: "8" })).toEqual({
      ok: true,
      result: { unblocked: "limit" },
    });
    expect(await router.run({ sessionId: "session-1" }, "todo.nope")).toEqual({
      ok: false,
      code: "failed",
      error: 'Unknown action "todo.nope".',
    });
    const answer = { answers: [{ questionIndex: 0, optionIndexes: [1] }] };
    expect(await router.answer(agent, "call-1", answer)).toEqual({
      ok: true,
      result: { status: "answered" },
    });
    expect(await router.answer(agent, "call-1", null)).toEqual({
      ok: true,
      result: { status: "cancelled" },
    });
    expect(await router.answer(agent, "call-2", null)).toEqual({
      ok: false,
      code: "failed",
      error: 'Questionnaire "call-2" is no longer open.',
    });
    expect(calls).toEqual([
      ["todo.unblock", { key: "limit", text: "8" }],
      ["ask.submit", { id: "call-1", ...answer }],
      ["ask.cancel", { id: "call-1" }],
    ]);

    // The connection's end withdraws the form consumer; the session's close forgets it.
    extension.quit();
    await vi.waitFor(() => expect(listFormConsumers(bus)).toEqual([]));
    // Until the provider has read the close, a request goes out and is lost with it.
    await vi.waitFor(async () =>
      expect(await router.run(agent, "todo.unblock", {})).toMatchObject({ code: "unavailable" }),
    );
    await connection.send({ type: "session.close", requestId: "close-1", sessionId: "session-1" });
    await vi.waitFor(async () =>
      expect(await router.run(agent, "todo.unblock", {})).toEqual({
        ok: false,
        code: "not-running",
        error: "Agent agent-1 has no running Personal Pi session.",
      }),
    );
    expect(calls).toHaveLength(3);
  });

  test("shows a questionnaire in the agent as a question card, answered from there or elsewhere", async () => {
    const router = createActionRouter();
    const { connection, events, env } = await openSession("/plugin/pi/index.ts", undefined, router);
    const bus = testBus();
    const calls: unknown[] = [];
    let open = ["call-1"];
    const actions = actionRegistry(bus);
    for (const id of ["ask.submit", "ask.cancel"])
      actions.define({
        id,
        title: id,
        handler: (args) => {
          calls.push([id, args]);
          open = open.filter((questionnaire) => questionnaire !== (args as { id: string }).id);
          views.changed("ask.questions");
          return { status: id === "ask.submit" ? "answered" : "cancelled" };
        },
      });
    const ref = (action: string, id: string) => ({ action, args: { id } });
    const views = viewRegistry(bus);
    views.define({
      id: "ask.questions",
      kind: "form",
      title: "Questions",
      model: () => ({
        questionnaires: open.map((id) => ({
          id,
          questions: [
            {
              question: "Which limit?",
              header: "Limit",
              options: [{ label: "5" }, { label: "8" }],
            },
            {
              question: "Which checks?",
              header: "Checks",
              multiSelect: true,
              options: [{ label: "Lint" }, { label: "Tests" }],
            },
          ],
          submit: ref("ask.submit", id),
          cancel: ref("ask.cancel", id),
        })),
      }),
    });
    router.answerForms({ agentId: "agent-1" });
    const extension = runExtension(env, bus);
    onTestFinished(() => extension.quit());
    const permissions = () =>
      events.flatMap((event) => (event.type === "session.permission" ? [event.request.id] : []));
    const resolved = () =>
      events.flatMap((event) =>
        event.type === "session.permission_resolved" ? [event.permissionId] : [],
      );

    await vi.waitFor(() => expect(permissions()).toEqual(["pi-ask:call-1"]));
    const card = events.find((event) => event.type === "session.permission");
    expect(card).toMatchObject({
      sessionId: "session-1",
      request: { kind: "question", title: "Questions (2)" },
    });

    // Answered from the card: Pi hears it as the form's answer, and the card resolves once.
    await connection.send({
      type: "session.permission",
      sessionId: "session-1",
      permissionId: "pi-ask:call-1",
      response: {
        behavior: "allow",
        updatedInput: { answers: { Limit: "8", Checks: "Tests, Lint" } },
      },
    });
    await vi.waitFor(() => expect(resolved()).toEqual(["pi-ask:call-1"]));
    expect(calls).toEqual([
      [
        "ask.submit",
        {
          id: "call-1",
          answers: [
            { questionIndex: 0, optionIndexes: [1] },
            { questionIndex: 1, optionIndexes: [1, 0] },
          ],
        },
      ],
    ]);

    // Answered elsewhere (the Attention screen): the card in the agent resolves.
    open = ["call-2"];
    views.changed("ask.questions");
    await vi.waitFor(() => expect(permissions()).toEqual(["pi-ask:call-1", "pi-ask:call-2"]));
    expect(await router.answer({ agentId: "agent-1" }, "call-2", null)).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(resolved()).toEqual(["pi-ask:call-1", "pi-ask:call-2"]));
    expect(permissions()).toHaveLength(2);
  });

  /** A subagent's session file: its task and its answer. */
  async function subagentFile() {
    const dir = await mkdtemp(path.join(tmpdir(), "paseo-subagent-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, "child.jsonl");
    const lines = [
      { type: "session", version: 3, id: "child", timestamp: "t", cwd: "/work" },
      {
        type: "message",
        id: "m1",
        parentId: null,
        timestamp: "t",
        message: { role: "user", content: [{ type: "text", text: "Find every retry" }] },
      },
      {
        type: "message",
        id: "m2",
        parentId: "m1",
        timestamp: "t",
        message: { role: "assistant", content: [{ type: "text", text: "Two call sites." }] },
      },
    ];
    await writeFile(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
    return file;
  }
  /** pi-subagent's record of subagent a1, as it appends one on the parent's branch. */
  const record = (status: string, outcome?: string, outputFile?: string) => ({
    type: "custom",
    customType: "subagent:record",
    data: {
      version: 2,
      id: "a1",
      type: "Explore",
      description: "Find every retry call site",
      status,
      outcome,
      outputFile,
    },
  });
  /** The result of the `subagent_start` call that spawned a1. */
  const spawned = {
    type: "message",
    message: {
      role: "toolResult",
      toolName: "subagent_start",
      toolCallId: "call-spawn",
      content: [],
      details: { agentId: "a1" },
    },
  };
  const CHILD = "subagent:agent-1:a1";
  const ofChild = (events: ProviderEvent[]) =>
    events.filter((event) => "sessionId" in event && event.sessionId === CHILD);

  test("opens each subagent as a child of the session, with its own timeline, and closes it when it is done", async () => {
    const file = await subagentFile();
    const { events, env } = await openSession("/plugin/pi/index.ts");
    const bus = testBus();
    // pi-subagent's records, in its order: queued with no session, then its session file.
    const branch: unknown[] = [record("queued")];
    runExtension(env, bus, branch);
    // The spawn's result names the call (the bus names it too, once the extension listens).
    branch.push(spawned);
    branch.push(record("running", undefined, file));
    bus.emit("subagent:started", { id: "a1" });
    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "session.opened",
          sessionId: CHILD,
          parentSessionId: "session-1",
          toolCallId: "call-spawn",
          restoration: "parent",
          title: "Find every retry call site",
          description: "Explore",
        }),
      ),
    );
    const child = () => ofChild(events);
    await vi.waitFor(() =>
      expect(child().map((event) => event.type)).toEqual([
        "session.opened",
        "session.turn",
        "timeline.item",
        "timeline.item",
      ]),
    );

    branch.push(record("idle", "completed", file));
    bus.emit("subagent:completed", { id: "a1" });
    await vi.waitFor(() => expect(child().at(-1)?.type).toBe("session.closed"));
    expect(child().at(-2)).toMatchObject({ type: "session.turn", state: "completed" });
  });

  test("replays a reopened session's subagents with its history, before it is ready, once", async () => {
    const file = await subagentFile();
    const pi = new FakePi();
    const { events, until } = await sendOpen(pi, "/plugin/pi/index.ts", undefined, undefined, {
      reopen: true,
      subagentListWaitMs: 5_000,
    });
    // The extension connects while Pi resumes; the session waits for its list.
    await vi.waitFor(() => expect(pi.recordedLaunches[0]?.env).toBeDefined());
    const bus = testBus();
    runExtension(pi.recordedLaunches[0]!.env!, bus, [spawned, record("idle", "completed", file)]);
    await until("session.ready");
    const ready = events.findIndex((event) => event.type === "session.ready");
    expect(ofChild(events).map((event) => event.type)).toEqual([
      "session.opened",
      "session.turn",
      "timeline.item",
      "timeline.item",
      "session.turn",
      "session.closed",
    ]);
    expect(ofChild(events).every((event) => events.indexOf(event) < ready)).toBe(true);
    expect(
      events.find((event) => event.type === "session.opened" && "parentSessionId" in event),
    ).toMatchObject({ parentSessionId: "session-1", toolCallId: "call-spawn" });

    // The extension lists it again as its views change: nothing more for the child.
    bus.emit("subagent:completed", { id: "a1" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ofChild(events)).toHaveLength(6);
  });

  test("announces a reopened session whose extension lists no subagents in time", async () => {
    const pi = new FakePi();
    const { events, until } = await sendOpen(pi, "/plugin/pi/index.ts", undefined, undefined, {
      reopen: true,
      subagentListWaitMs: 20,
    });
    await vi.waitFor(() => until("session.ready"));
    expect(
      events.some((event) => event.type === "session.opened" && "parentSessionId" in event),
    ).toBe(false);
  });

  test("switches profiles through the channel and reports only the profile Pi applied", async () => {
    const { connection, events, env } = await openSession("/plugin/pi/index.ts");
    const bus = testBus();
    const registry = viewRegistry(bus);
    let current = "assist";
    registry.define({
      id: "subagent.summary",
      kind: "summary",
      title: "Subagents",
      model: () => ({ counts: [], profile: { name: current } }),
    });
    const actions = actionRegistry(bus);
    actions.define({
      id: "subagent.profiles",
      title: "Profiles",
      parse: () => undefined,
      handler: () => ({ profiles: [{ name: "assist" }, { name: "dig" }] }),
    });
    const requested = vi.fn();
    actions.define({
      id: "subagent.switch",
      title: "Switch",
      parse: (args) => args,
      handler: (args) => {
        requested(args);
        return { switching: "dig" };
      },
    });
    runExtension(env, bus);
    const config = () => events.filter((event) => event.type === "session.config").at(-1)?.config;
    await vi.waitFor(() =>
      expect(config()).toMatchObject({
        providerOptions: { profile: "assist" },
        controls: [{ key: "profile", type: "select" }],
      }),
    );
    await connection.send({
      type: "session.configure",
      sessionId: "session-1",
      requestId: "profile-1",
      changes: { providerOptions: { profile: "dig" } },
    });
    await vi.waitFor(() =>
      expect(events).toContainEqual({ type: "request.completed", requestId: "profile-1" }),
    );
    expect(requested).toHaveBeenCalledWith({ profile: "dig" });
    expect(config()?.providerOptions).toEqual({ profile: "assist" });
    current = "dig";
    registry.changed("subagent.summary");
    await vi.waitFor(() => expect(config()?.providerOptions).toEqual({ profile: "dig" }));
  });

  test("starts Pi without a channel when there is no internal extension", async () => {
    const { env } = await openSession(null);
    expect(env[CHANNEL_ENV]).toBeUndefined();
    expect(env[CHANNEL_TOKEN_ENV]).toBeUndefined();
  });

  test("warns when the plugin directory cannot be found, and runs Pi without the extension", async () => {
    const { logger, lines } = recordingLogger();
    const provider = createPersonalPiProvider({ runtime: new FakePi(), logger });
    const connection = await provider.connect({
      versions: [1],
      capabilities: PROVIDER_CAPABILITIES,
    });
    onTestFinished(() => connection.close());
    expect(lines).toEqual([
      expect.objectContaining({
        level: "warn",
        message:
          "Personal Pi starts Pi without its internal extension: the plugin directory is unknown",
      }),
    ]);
  });
});

describe("a session that does not open", () => {
  const EXTENSION = "/plugin/pi/index.ts";

  test("closes its channel when the open fails after Pi started", async () => {
    const pi = new FakePi();
    pi.queueSessionSetup((session) => {
      const getState = session.getState.bind(session);
      let calls = 0;
      // The first read builds the session; the second is the open's own.
      session.getState = async () => {
        calls += 1;
        if (calls > 1) throw new Error("Pi state unavailable");
        return getState();
      };
    });
    const { until } = await sendOpen(pi, EXTENSION);
    await until("request.failed");
    const address = socketOf(pi.recordedLaunches[0]?.env);
    expect(pi.latestSession().closeCalls).toBe(1);
    await vi.waitFor(() => expect(existsSync(address)).toBe(false));
  });

  test("closes its channel when Pi does not start", async () => {
    const launches: PiStartSessionInput[] = [];
    const runtime: PiRuntime = {
      async startSession(input) {
        launches.push(input);
        throw new Error("no Pi here");
      },
    };
    const { until } = await sendOpen(runtime, EXTENSION);
    await until("request.failed");
    const address = socketOf(launches[0]?.env);
    await vi.waitFor(() => expect(existsSync(address)).toBe(false));
  });

  test("closes the channel of a session still starting when the connection closes", async () => {
    const pi = new FakePi();
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const launches: PiStartSessionInput[] = [];
    const runtime: PiRuntime = {
      async startSession(input) {
        launches.push(input);
        await released;
        return pi.startSession(input);
      },
    };
    const { connection } = await sendOpen(runtime, EXTENSION);
    for (let i = 0; i < 50 && launches.length === 0; i += 1) await nextTick();
    const address = socketOf(launches[0]?.env);
    await vi.waitFor(() => expect(existsSync(address)).toBe(true));
    const closed = connection.close();
    await vi.waitFor(() => expect(existsSync(address)).toBe(false));
    // Pi comes up after the connection closed: the open stops it.
    release();
    await closed;
    await vi.waitFor(() => expect(pi.recordedLaunches).toHaveLength(1));
    await vi.waitFor(() => expect(pi.latestSession().closeCalls).toBe(1));
  });
});

describe("stopping a session", () => {
  const EXTENSION = "/plugin/pi/index.ts";
  const waitingTask = {
    items: [
      {
        id: "task:limit",
        category: "waiting",
        title: "Which retry limit?",
        state: "ready" as const,
        since: 1,
        reply: { action: "todo.unblock", args: { key: "limit" } },
      },
    ],
    total: 1,
  };

  async function attentionFiles() {
    const directory = await mkdtemp(path.join(tmpdir(), "personal-pi-attention-"));
    const files = createAttentionFiles({ directory });
    onTestFinished(async () => {
      await files.flush();
      await rm(directory, { recursive: true, force: true });
    });
    return { files, file: path.join(directory, "agent-1.json") };
  }

  /** Ask whether the session may stop, as Paseo's idle sweep does, and read the answer. */
  async function probe(
    connection: Awaited<ReturnType<typeof sendOpen>>["connection"],
    events: ProviderEvent[],
  ) {
    const requestId = `probe-${events.length}-${Math.random()}`;
    await connection.send({ type: "session.can_stop_runtime", requestId, sessionId: "session-1" });
    let answer: ProviderEvent | undefined;
    await vi.waitFor(() => {
      answer = events.find(
        (event) => event.type === "session.can_stop_runtime" && event.requestId === requestId,
      );
      expect(answer).toBeDefined();
    });
    return (answer as Extract<ProviderEvent, { type: "session.can_stop_runtime" }>).canStop;
  }

  /** A Pi bus whose todo extension has a task waiting on the user, while `waiting()` says so. */
  function todoBus(waiting: () => boolean) {
    const bus = testBus();
    const views = viewRegistry(bus);
    views.define({
      id: "todo.attention",
      kind: "attention",
      title: "Tasks",
      model: () => (waiting() ? waitingTask : { items: [], total: 0 }),
    });
    return { bus, changed: () => views.changed("todo.attention") };
  }

  test("answers no until its Pi sends its views, then while a task waits, and saves it", async () => {
    const { files, file } = await attentionFiles();
    const pi = new FakePi();
    const { connection, events, until } = await sendOpen(pi, EXTENSION, undefined, undefined, {
      attention: files,
    });
    await until("session.ready");
    // Pi runs, but its extension has not said what the session owes yet.
    expect(await probe(connection, events)).toBe(false);

    let waiting = true;
    const todo = todoBus(() => waiting);
    runExtension(pi.recordedLaunches[0]!.env!, todo.bus);
    await vi.waitFor(() => expect(files.get("agent-1")?.views).toHaveLength(1));
    expect(await probe(connection, events)).toBe(false);
    await files.flush();
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      agentId: "agent-1",
      sessionId: "session-1",
      views: [{ id: "todo.attention", kind: "attention", model: waitingTask }],
    });

    // Answered: nothing is owed, the file goes, and the session may stop.
    waiting = false;
    todo.changed();
    await vi.waitFor(() => expect(files.get("agent-1")).toBeUndefined());
    expect(await probe(connection, events)).toBe(true);
    await files.flush();
    expect(existsSync(file)).toBe(false);
  });

  test("keeps what is owed on close, and holds the reopened session from it until its Pi says otherwise", async () => {
    const { files, file } = await attentionFiles();
    const first = new FakePi();
    const opened = await sendOpen(first, EXTENSION, undefined, undefined, { attention: files });
    await opened.until("session.ready");
    const extension = runExtension(first.recordedLaunches[0]!.env!, todoBus(() => true).bus);
    await vi.waitFor(() => expect(files.get("agent-1")).toBeDefined());
    // The extension's end and the session's close keep what was saved.
    extension.quit();
    await opened.connection.send({
      type: "session.close",
      requestId: "close-1",
      sessionId: "session-1",
    });
    await opened.until("session.closed");
    expect(JSON.parse(readFileSync(file, "utf8")).views).toHaveLength(1);
    await opened.connection.close();

    // A later plugin process reads it back; the reopened session waits for its views, and
    // then holds because the task still waits.
    const later = createAttentionFiles({ directory: path.dirname(file) });
    const second = new FakePi();
    const reopened = await sendOpen(second, EXTENSION, undefined, undefined, { attention: later });
    await reopened.until("session.ready");
    expect(later.get("agent-1")?.views).toHaveLength(1);
    expect(await probe(reopened.connection, reopened.events)).toBe(false);
    const again = runExtension(second.recordedLaunches[0]!.env!, todoBus(() => true).bus);
    const owed = "Personal Pi keeps the session: something is owed";
    await vi.waitFor(async () => {
      expect(await probe(reopened.connection, reopened.events)).toBe(false);
      expect(reopened.lines.map((line) => line.message)).toContain(owed);
    });
    // Between two connections (a reload in Pi), what was saved still holds it.
    again.quit();
    await vi.waitFor(() =>
      expect(reopened.lines.map((line) => line.message)).toContain("Pi channel: closed"),
    );
    expect(await probe(reopened.connection, reopened.events)).toBe(false);
  });

  test("lets a session go whose Pi never connects, once the bound has passed", async () => {
    const { files } = await attentionFiles();
    let now = 0;
    const pi = new FakePi();
    const { connection, events, until } = await sendOpen(pi, EXTENSION, undefined, undefined, {
      attention: files,
      stopGate: createStopGate({ now: () => now, timeoutMs: 1_000 }),
    });
    await until("session.ready");
    expect(await probe(connection, events)).toBe(false);
    now = 1_000;
    expect(await probe(connection, events)).toBe(true);
  });

  test("holds a reopened session from what was saved only for a while, when its Pi never connects", async () => {
    const { files } = await attentionFiles();
    // An earlier session saved a waiting task for the agent.
    files.save("agent-1", "session-0", [
      { id: "todo.attention", kind: "attention", title: "Todos", model: waitingTask },
    ]);
    let now = 0;
    const pi = new FakePi();
    const { connection, events, until } = await sendOpen(pi, EXTENSION, undefined, undefined, {
      attention: files,
      stopGate: createStopGate({ now: () => now, timeoutMs: 1_000, savedHoldMs: 5_000 }),
    });
    await until("session.ready");
    // Its Pi never connects: the first-views wait ends, the saved task still holds it...
    now = 1_000;
    expect(await probe(connection, events)).toBe(false);
    now = 4_999;
    expect(await probe(connection, events)).toBe(false);
    // ...but only for a while after the open, and the file stays for the screen and a reopen.
    now = 5_000;
    expect(await probe(connection, events)).toBe(true);
    expect(files.get("agent-1")?.views).toHaveLength(1);
  });

  test("lets a session go at once that runs without the internal extension", async () => {
    const pi = new FakePi();
    const { connection, events, until } = await sendOpen(pi, null);
    await until("session.ready");
    expect(await probe(connection, events)).toBe(true);
  });
});
