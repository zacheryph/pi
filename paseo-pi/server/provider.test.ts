import { setImmediate as nextTick } from "node:timers/promises";
import {
  PROVIDER_CAPABILITIES,
  type ProviderConnection,
  type ProviderEvent,
  type ProviderInput,
  type ProviderSessionConfig,
} from "@getpaseo/plugin/server/provider";
import { describe, expect, onTestFinished, test } from "vitest";

import { silentLogger } from "./logger.js";
import { createPersonalPiProvider, PROVIDER_ID, SUPPORTED_CAPABILITIES } from "./provider.js";
import { FakePi } from "./test-utils/fake-pi.js";
import { isolatePaseoHome } from "./test-utils/isolated-paseo-home.js";

isolatePaseoHome();

const CWD = "/tmp/personal-pi-provider-test";

function config(overrides: Partial<ProviderSessionConfig> = {}): ProviderSessionConfig {
  return {
    cwd: CWD,
    env: { PASEO_AGENT_ID: "agent-1" },
    mcpServers: {},
    settings: {},
    persist: true,
    model: "pi-scripted/scripted-model",
    ...overrides,
  };
}

/** A connection to the provider over a fake Pi, and every event it sent. */
async function connect(pi = new FakePi()) {
  const provider = createPersonalPiProvider({ runtime: pi, logger: silentLogger });
  const connection = await provider.connect({
    versions: [1],
    capabilities: PROVIDER_CAPABILITIES,
  });
  onTestFinished(() => connection.close());
  const events: ProviderEvent[] = [];
  connection.onEvent((event) => events.push(event));
  return { pi, provider, connection, events, ...helpers(connection, events) };
}

function helpers(connection: ProviderConnection, events: ProviderEvent[]) {
  async function until<T extends ProviderEvent>(
    match: (event: ProviderEvent) => event is T,
  ): Promise<T> {
    for (let i = 0; i < 200; i += 1) {
      const found = events.find(match);
      if (found) return found;
      await nextTick();
    }
    throw new Error(`No matching event in ${JSON.stringify(events.map((e) => e.type))}`);
  }
  const ofType =
    <K extends ProviderEvent["type"]>(
      type: K,
      extra: (event: ProviderEvent) => boolean = () => true,
    ) =>
    (event: ProviderEvent): event is Extract<ProviderEvent, { type: K }> =>
      event.type === type && extra(event);
  async function open(input: Partial<Extract<ProviderInput, { type: "session.open" }>> = {}) {
    const request = {
      type: "session.open" as const,
      requestId: `open-${events.length}`,
      sessionId: input.sessionId ?? "session-1",
      config: config(),
      history: "skip" as const,
      ...input,
    };
    await connection.send(request);
    await until(
      ofType(
        "session.ready",
        (event) => "requestId" in event && event.requestId === request.requestId,
      ),
    );
    return request;
  }
  async function prompt(text: string, sessionId = "session-1") {
    await connection.send({
      type: "session.prompt",
      sessionId,
      prompt: {
        clientMessageId: "client-1",
        delivery: "auto",
        input: { type: "message", content: [{ type: "text", text }] },
      },
    });
    return until(ofType("session.prompt_result"));
  }
  const timeline = () =>
    events.flatMap((event) => (event.type === "timeline.item" ? [event.item] : []));
  return { until, ofType, open, prompt, timeline };
}

describe("connecting", () => {
  test("registers as Personal Pi and negotiates only what it supports", async () => {
    const { provider, connection } = await connect();
    expect(provider.id).toBe(PROVIDER_ID);
    expect(provider.label).toBe("Personal Pi");
    expect([...connection.capabilities].sort()).toEqual([...SUPPORTED_CAPABILITIES].sort());
  });

  test("runs Pi with the launch Paseo resolved and the session's env on top", async () => {
    const pi = new FakePi(["/opt/pi-wrapper", "--flag"]);
    const { open } = await connect(pi);
    await open();
    const [launch] = pi.recordedLaunches;
    expect(launch?.cwd).toBe(CWD);
    expect(launch?.argv.slice(0, 4)).toEqual(["/opt/pi-wrapper", "--flag", "--mode", "rpc"]);
    expect(launch?.argv).toContain("pi-scripted/scripted-model");
    expect(launch?.env).toMatchObject({ PASEO_AGENT_ID: "agent-1" });
  });

  test("answers a catalog request with Pi's models and its configured default", async () => {
    const pi = new FakePi();
    pi.queueSessionSetup((session) => {
      session.models = [
        { provider: "pi-scripted", id: "scripted-model", name: "Scripted" },
        { provider: "other", id: "model-b" },
      ];
      session.state = { ...session.state, model: session.models[0]! };
    });
    const { connection, until, ofType } = await connect(pi);
    await connection.send({ type: "catalog", requestId: "catalog-1" });
    const { catalog } = await until(ofType("catalog"));
    expect(catalog.models.map((model) => model.id)).toEqual([
      "pi-scripted/scripted-model",
      "other/model-b",
    ]);
    expect(catalog.defaultModel).toBe("pi-scripted/scripted-model");
  });
});

describe("a new session", () => {
  test("opens with Pi's session file as its persistence, then is ready", async () => {
    const { open, events } = await connect();
    await open();
    expect(events.map((event) => event.type)).toEqual([
      "session.opened",
      "session.config",
      "session.ready",
    ]);
    expect(events[0]).toMatchObject({
      type: "session.opened",
      sessionId: "session-1",
      restoration: "core",
      cwd: CWD,
      persistence: {
        version: 1,
        data: { sessionId: "pi-session-1", sessionFile: "/tmp/pi-session", cwd: CWD },
      },
    });
  });

  test("an unpersisted session runs Pi without a session file", async () => {
    const { pi, open } = await connect();
    await open({ config: config({ persist: false }) });
    expect(pi.recordedLaunches[0]?.argv).toContain("--no-session");
  });

  test("streams a turn: user message, text and reasoning snapshots, tool calls, completion", async () => {
    const { pi, open, prompt, until, ofType, timeline, events } = await connect();
    await open();
    const result = await prompt("hello");
    expect(result.result.type).toBe("turn");
    const turnId = (result.result as { turnId: string }).turnId;

    const fake = pi.latestSession();
    fake.emit({ type: "turn_start" });
    fake.finishSubmittedUserMessage({ id: "entry-1", parentId: null, text: "hello" });
    const assistant = { role: "assistant" as const, content: [], responseId: "response-1" };
    fake.emit({ type: "message_start", message: assistant });
    for (const delta of ["hel", "lo"]) {
      fake.emit({
        type: "message_update",
        message: assistant,
        assistantMessageEvent: { type: "text_delta", delta },
      });
    }
    for (const delta of ["think", "ing"]) {
      fake.emit({
        type: "message_update",
        message: { role: "assistant", content: [] },
        assistantMessageEvent: { type: "thinking_delta", delta },
      });
    }
    fake.emit({
      type: "tool_execution_start",
      toolCallId: "tool-1",
      toolName: "bash",
      args: { command: "echo hi" },
    });
    fake.emit({
      type: "tool_execution_end",
      toolCallId: "tool-1",
      toolName: "bash",
      result: { output: "hi\n", exitCode: 0 },
      isError: false,
    });
    fake.finishTurn();
    await until(
      ofType("session.turn", (event) => (event as { state: string }).state !== "started"),
    );

    expect(
      events.flatMap((event) =>
        event.type === "session.turn" ? [{ turnId: event.turnId, state: event.state }] : [],
      ),
    ).toEqual([
      { turnId, state: "started" },
      { turnId, state: "completed" },
    ]);
    expect(timeline()).toEqual([
      {
        type: "user_message",
        id: "user:entry-1",
        text: "hello",
        messageId: "entry-1",
        clientMessageId: "client-1",
      },
      {
        type: "assistant_message",
        id: "assistant:response-1",
        text: "hel",
        messageId: "response-1",
      },
      {
        type: "assistant_message",
        id: "assistant:response-1",
        text: "hello",
        messageId: "response-1",
      },
      { type: "reasoning", id: expect.stringMatching(/^reasoning:/), text: "think" },
      { type: "reasoning", id: expect.stringMatching(/^reasoning:/), text: "thinking" },
      {
        type: "tool_call",
        id: "tool:tool-1",
        callId: "tool-1",
        name: "bash",
        status: "running",
        detail: { type: "shell", command: "echo hi" },
        error: null,
      },
      {
        type: "tool_call",
        id: "tool:tool-1",
        callId: "tool-1",
        name: "bash",
        status: "completed",
        detail: { type: "shell", command: "echo hi", output: "hi\n", exitCode: 0 },
        error: null,
      },
    ]);
    const reasoning = timeline().filter((item) => item.type === "reasoning");
    expect(reasoning[0]?.id).toBe(reasoning[1]?.id);
  });

  test("a turn that ends in Pi's error fails with that error", async () => {
    const { pi, open, prompt, until, ofType } = await connect();
    await open();
    await prompt("hello");
    const fake = pi.latestSession();
    fake.emit({ type: "turn_start" });
    fake.finishTurn({ role: "assistant", content: [], errorMessage: "rate limited" });
    const failed = await until(
      ofType("session.turn", (event) => (event as { state: string }).state === "failed"),
    );
    expect(failed.error?.message).toMatch(/^rate limited/);
  });

  test("Pi exiting mid-turn fails the turn", async () => {
    const { pi, open, prompt, until, ofType } = await connect();
    await open();
    await prompt("hello");
    const fake = pi.latestSession();
    fake.emit({ type: "turn_start" });
    fake.emit({ type: "process_exit", error: "Pi RPC process exited with code 1" });
    const failed = await until(
      ofType("session.turn", (event) => (event as { state: string }).state === "failed"),
    );
    expect(failed.error?.message).toContain("exited with code 1");
  });

  test("a prompt for an unknown session fails without a turn", async () => {
    const { prompt } = await connect();
    const result = await prompt("hello", "nope");
    expect(result.result).toEqual({
      type: "failed",
      error: { message: "Unknown session: nope" },
    });
  });

  test("answers whether its runtime can stop, and closes", async () => {
    const { pi, connection, open, until, ofType, events } = await connect();
    await open();
    await connection.send({
      type: "session.can_stop_runtime",
      requestId: "probe-1",
      sessionId: "session-1",
    });
    expect((await until(ofType("session.can_stop_runtime"))).canStop).toBe(true);

    await connection.send({ type: "session.close", requestId: "close-1", sessionId: "session-1" });
    await until(
      ofType(
        "request.completed",
        (event) => (event as { requestId: string }).requestId === "close-1",
      ),
    );
    expect(events.some((event) => event.type === "session.closed")).toBe(true);
    expect(pi.latestSession().closeCalls).toBe(1);
  });
});

describe("a reopened session", () => {
  const persistence = {
    version: 1,
    data: {
      sessionId: "pi-session-1",
      sessionFile: "/tmp/saved-session.jsonl",
      cwd: CWD,
      model: "pi-scripted/scripted-model",
    },
  };

  test("resumes Pi's session file and replays its history before it is ready", async () => {
    const pi = new FakePi();
    pi.queueSessionSetup((session) => {
      session.messages = [
        { role: "user", content: "Old question" },
        { role: "assistant", content: [{ type: "text", text: "Old answer" }] },
      ];
    });
    const { open, events } = await connect(pi);
    await open({ persistence, history: "replay" });

    expect(pi.recordedLaunches[0]?.argv).toEqual(
      expect.arrayContaining(["--session", "/tmp/saved-session.jsonl"]),
    );
    const types = events.map((event) =>
      event.type === "timeline.item" ? `timeline:${event.item.type}` : event.type,
    );
    expect(types).toEqual([
      "session.opened",
      "session.config",
      "timeline:user_message",
      "timeline:assistant_message",
      "session.ready",
    ]);
    expect(events[0]).toMatchObject({
      persistence: { data: { sessionFile: "/tmp/saved-session.jsonl" } },
    });
  });

  test("skips the replay when Paseo asks it to", async () => {
    const pi = new FakePi();
    pi.queueSessionSetup((session) => {
      session.messages = [{ role: "user", content: "Old question" }];
    });
    const { open, timeline } = await connect(pi);
    await open({ persistence, history: "skip" });
    expect(timeline()).toEqual([]);
  });

  test("refuses persistence another provider saved", async () => {
    const { connection, until, ofType } = await connect();
    await connection.send({
      type: "session.open",
      requestId: "open-foreign",
      sessionId: "session-2",
      config: config(),
      history: "replay",
      persistence: { version: 1, data: { threadId: "codex-thread" } },
    });
    const failed = await until(ofType("request.failed"));
    expect(failed.requestId).toBe("open-foreign");
    expect(failed.error.message).toContain("not saved by Personal Pi");
  });
});

describe("a session that fails to open", () => {
  test("stops Pi when its runtime state cannot be read", async () => {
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
    const { connection, until, ofType, events } = await connect(pi);
    await connection.send({
      type: "session.open",
      requestId: "open-1",
      sessionId: "session-1",
      config: config(),
      history: "skip",
    });
    const failed = await until(ofType("request.failed"));
    expect(failed.error.message).toContain("Pi state unavailable");
    expect(pi.latestSession().closeCalls).toBe(1);
    expect(events.some((event) => event.type === "session.opened")).toBe(false);
  });

  test("stops Pi and forgets the session when its history cannot be read", async () => {
    const pi = new FakePi();
    pi.queueSessionSetup((session) => {
      session.getHistoryError = new Error("Pi history unavailable");
    });
    const { connection, until, ofType, prompt } = await connect(pi);
    await connection.send({
      type: "session.open",
      requestId: "open-1",
      sessionId: "session-1",
      config: config(),
      history: "replay",
      persistence: {
        version: 1,
        data: { sessionId: "pi-session-1", sessionFile: "/tmp/saved-session.jsonl", cwd: CWD },
      },
    });
    const failed = await until(ofType("request.failed"));
    expect(failed.error.message).toContain("Pi history unavailable");
    expect(pi.latestSession().closeCalls).toBe(1);
    expect((await prompt("hello")).result).toEqual({
      type: "failed",
      error: { message: "Unknown session: session-1" },
    });
  });
});

describe("closing the connection", () => {
  test("stops a session whose open finishes while other sessions are closing", async () => {
    const pi = new FakePi();
    let finishFirstClose!: () => void;
    pi.queueSessionSetup((session) => {
      const close = session.close.bind(session);
      session.close = async () => {
        await new Promise<void>((resolve) => (finishFirstClose = resolve));
        await close();
      };
    });
    let startSecond!: () => void;
    const secondStarted = new Promise<void>((resolve) => (startSecond = resolve));
    const runtime = {
      async startSession(input: Parameters<FakePi["startSession"]>[0]) {
        if (pi.recordedLaunches.length > 0) await secondStarted;
        return pi.startSession(input);
      },
    };
    const provider = createPersonalPiProvider({ runtime, logger: silentLogger });
    const connection = await provider.connect({
      versions: [1],
      capabilities: PROVIDER_CAPABILITIES,
    });
    const events: ProviderEvent[] = [];
    connection.onEvent((event) => events.push(event));
    const { open } = helpers(connection, events);
    await open();
    const first = pi.latestSession();

    await connection.send({
      type: "session.open",
      requestId: "open-2",
      sessionId: "session-2",
      config: config(),
      history: "skip",
    });
    const closed = connection.close();
    startSecond();
    for (let i = 0; i < 50 && pi.latestSession() === first; i += 1) await nextTick();
    const second = pi.latestSession();
    expect(second).not.toBe(first);
    for (let i = 0; i < 50 && second.closeCalls === 0; i += 1) await nextTick();
    finishFirstClose();
    await closed;
    expect(second.closeCalls).toBe(1);
    expect(first.closeCalls).toBe(1);
  });
});
