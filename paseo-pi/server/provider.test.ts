import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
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
import type { PiAgentMessage, PiModel } from "./rpc-types.js";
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

/** Let pending work run: a turn of the event loop, then real time for file writes (about 1 s). */
function settle(attempt: number) {
  return attempt < 200 ? nextTick() : new Promise((resolve) => setTimeout(resolve, 5));
}

/** A connection to the provider over a fake Pi, and every event it sent. */
async function connect(pi = new FakePi(), options: { sessionDir?: string } = {}) {
  const provider = createPersonalPiProvider({ runtime: pi, logger: silentLogger, ...options });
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
    for (let i = 0; i < 400; i += 1) {
      const found = events.find(match);
      if (found) return found;
      await settle(i);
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

  test("lists Pi's saved sessions for import, with the persistence that reopens them", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "personal-pi-sessions-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const file = path.join(root, "project", "one.jsonl");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(
      file,
      [
        {
          type: "session",
          version: 3,
          id: "pi-1",
          timestamp: "2026-06-09T00:00:00.000Z",
          cwd: CWD,
        },
        {
          type: "message",
          id: "m1",
          timestamp: "2026-06-09T00:00:02.000Z",
          message: { role: "user", content: [{ type: "text", text: "fix the tofu plan" }] },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
    const { connection, until, ofType } = await connect(new FakePi(), { sessionDir: root });
    expect([...connection.capabilities]).toContain("session.list");
    await connection.send({ type: "sessions", requestId: "list-1" });
    const { sessions } = await until(ofType("sessions"));
    expect(sessions).toEqual([
      expect.objectContaining({
        cwd: CWD,
        title: "fix the tofu plan",
        persistence: {
          version: 1,
          data: { sessionId: "pi-1", sessionFile: file, cwd: CWD },
        },
      }),
    ]);

    await connection.send({ type: "sessions", requestId: "list-2", query: "no such text" });
    const empty = await until(
      ofType("sessions", (event) => "requestId" in event && event.requestId === "list-2"),
    );
    expect(empty.sessions).toEqual([]);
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
      "session.commands",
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

  test("reports an extension's settled model handoff in config and persistence, not at an intermediate agent_end", async () => {
    const { pi, open, prompt, until, ofType, events } = await connect();
    await open({ config: config({ model: "agent/dig" }) });
    await prompt("Investigate");
    const fake = pi.latestSession();
    events.length = 0;
    fake.finishAgentRun({ message: { role: "assistant", content: [] }, willRetry: false });
    expect(events.some((event) => event.type === "session.config")).toBe(false);
    fake.state = {
      ...fake.state,
      model: { provider: "pi-scripted", id: "scripted-model" },
      thinkingLevel: "high",
    };
    fake.settleTurn();
    const refreshed = await until(ofType("session.config"));
    expect(refreshed.config).toMatchObject({
      model: "pi-scripted/scripted-model",
      thinkingOption: "high",
    });
    const saved = await until(ofType("session.persistence"));
    expect(saved).toMatchObject({
      persistence: { data: { model: "pi-scripted/scripted-model", thinkingOptionId: "high" } },
    });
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

  test("passes the selected profile at startup and rejects unknown options", async () => {
    const { pi, open, connection, until, ofType } = await connect();
    await open({ config: config({ providerOptions: { profile: "dig" } }) });
    expect(pi.recordedLaunches[0]?.env?.PI_MAIN_AGENT).toBe("dig");
    await connection.send({
      type: "session.configure",
      sessionId: "session-1",
      requestId: "bad-options",
      changes: { providerOptions: { invented: true } },
    });
    const failed = await until(
      ofType(
        "request.failed",
        (event) => "requestId" in event && event.requestId === "bad-options",
      ),
    );
    expect(failed.error.message).toContain("Unknown Personal Pi option: invented");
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
      "session.commands",
      "timeline:user_message",
      "timeline:assistant_message",
      "session.metrics",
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

const REASONING_MODEL = {
  provider: "pi-scripted",
  id: "scripted-model",
  name: "Scripted",
  reasoning: true,
  input: ["text", "image"],
};
const TEXT_MODEL = { provider: "other", id: "model-b", name: "Model B" };

/** A FakePi whose sessions know two models and run on `model`. */
function piWithModels(model: PiModel = REASONING_MODEL) {
  const pi = new FakePi();
  for (let i = 0; i < 4; i += 1) {
    pi.queueSessionSetup((session) => {
      session.models = [REASONING_MODEL, TEXT_MODEL];
      session.state = { ...session.state, model };
    });
  }
  return pi;
}

type Harness = Awaited<ReturnType<typeof connect>>;

/** Start a turn on session-1 and wait until Pi is running it. */
async function startTurn(harness: Harness) {
  const result = await harness.prompt("hello");
  const turnId = (result.result as { turnId: string }).turnId;
  const fake = harness.pi.latestSession();
  fake.emit({ type: "turn_start" });
  await harness.until(
    harness.ofType("session.turn", (event) => (event as { state: string }).state === "started"),
  );
  return { turnId, fake };
}

async function sendPrompt(
  harness: Harness,
  prompt: Omit<Extract<ProviderInput, { type: "session.prompt" }>["prompt"], "clientMessageId">,
  clientMessageId = "client-2",
) {
  await harness.connection.send({
    type: "session.prompt",
    sessionId: "session-1",
    prompt: { clientMessageId, ...prompt },
  });
  return harness.until(
    harness.ofType(
      "session.prompt_result",
      (event) => (event as { clientMessageId: string }).clientMessageId === clientMessageId,
    ),
  );
}

async function eventually(check: () => boolean) {
  for (let i = 0; i < 400 && !check(); i += 1) await settle(i);
  expect(check()).toBe(true);
}

const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

describe("models and thinking", () => {
  test("the catalog lists each model's thinking options", async () => {
    const { connection, until, ofType } = await connect(piWithModels());
    await connection.send({ type: "catalog", requestId: "catalog-1" });
    const { catalog } = await until(ofType("catalog"));
    const [reasoning, text] = catalog.models;
    expect(reasoning?.thinkingOptions?.map((option) => option.id)).toEqual([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
    ]);
    expect(reasoning?.defaultThinkingOptionId).toBe("medium");
    expect(text?.thinkingOptions).toBeUndefined();
  });

  test("an opened session reports its model, Pi's models and the model's thinking options", async () => {
    const { open, until, ofType } = await connect(piWithModels());
    await open();
    const { config } = await until(ofType("session.config"));
    expect(config.model).toBe("pi-scripted/scripted-model");
    expect(config.thinkingOption).toBe("medium");
    expect(config.models.map((model) => model.id)).toEqual([
      "pi-scripted/scripted-model",
      "other/model-b",
    ]);
    expect(config.thinkingOptions.map((option) => option.id)).toContain("high");
    expect(config.modes).toEqual([]);
  });

  test("switches the model, then reports the config and the persistence that reopens on it", async () => {
    const { pi, connection, open, until, ofType, events } = await connect(piWithModels());
    await open();
    const fake = pi.latestSession();
    fake.setModelResult = TEXT_MODEL;
    events.length = 0;
    await connection.send({
      type: "session.configure",
      requestId: "configure-1",
      sessionId: "session-1",
      changes: { model: "other/model-b" },
    });
    await until(ofType("request.completed"));
    expect(fake.setModelRequests).toEqual([{ provider: "other", modelId: "model-b" }]);
    expect(events.map((event) => event.type)).toEqual([
      "session.config",
      "session.persistence",
      "request.completed",
    ]);
    expect(events[0]).toMatchObject({
      config: { model: "other/model-b", thinkingOptions: [] },
    });
    expect(events[1]).toMatchObject({ persistence: { data: { model: "other/model-b" } } });
  });

  test("switches the thinking option and reports the level Pi took", async () => {
    const { pi, connection, open, until, ofType, events } = await connect(piWithModels());
    await open();
    const fake = pi.latestSession();
    fake.setThinkingLevel = async (level) => {
      fake.setThinkingLevelRequests.push(level);
      fake.state = { ...fake.state, thinkingLevel: level as typeof fake.state.thinkingLevel };
    };
    events.length = 0;
    await connection.send({
      type: "session.configure",
      requestId: "configure-1",
      sessionId: "session-1",
      changes: { thinkingOption: "high" },
    });
    await until(ofType("request.completed"));
    expect(fake.setThinkingLevelRequests).toEqual(["high"]);
    expect(events[0]).toMatchObject({ type: "session.config", config: { thinkingOption: "high" } });
    expect(events[1]).toMatchObject({
      type: "session.persistence",
      persistence: { data: { thinkingOptionId: "high" } },
    });
  });

  test("refuses a mode, which Pi does not have", async () => {
    const { connection, open, until, ofType } = await connect(piWithModels());
    await open();
    await connection.send({
      type: "session.configure",
      requestId: "configure-1",
      sessionId: "session-1",
      changes: { mode: "plan" },
    });
    expect((await until(ofType("request.failed"))).error.message).toBe("Pi has no modes");
  });
});

describe("prompts", () => {
  test("an image goes to Pi as an image when the model takes images", async () => {
    const harness = await connect(piWithModels(REASONING_MODEL));
    await harness.open();
    const result = await sendPrompt(harness, {
      delivery: "auto",
      input: {
        type: "message",
        content: [
          { type: "text", text: "What is this?" },
          { type: "image", data: PIXEL, mimeType: "image/png" },
        ],
      },
    });
    expect(result.result.type).toBe("turn");
    const fake = harness.pi.latestSession();
    await eventually(() => fake.prompts.length > 0);
    expect(fake.prompts[0]).toEqual({ message: "What is this?", imageCount: 1 });
  });

  test("an image becomes a file path for a model without image input", async () => {
    const harness = await connect(piWithModels(TEXT_MODEL));
    await harness.open();
    await sendPrompt(harness, {
      delivery: "auto",
      input: { type: "message", content: [{ type: "image", data: PIXEL, mimeType: "image/png" }] },
    });
    const fake = harness.pi.latestSession();
    await eventually(() => fake.prompts.length > 0);
    expect(fake.prompts[0]?.imageCount).toBe(0);
    expect(fake.prompts[0]?.message).toMatch(/^\[Image available at: .+\.png\]$/);
  });

  test("a steered message joins the running turn", async () => {
    const harness = await connect(piWithModels());
    await harness.open();
    const { turnId, fake } = await startTurn(harness);
    const result = await sendPrompt(harness, {
      delivery: "steer",
      input: { type: "message", content: [{ type: "text", text: "Also check the tests" }] },
    });
    expect(result.result).toEqual({ type: "steer", turnId });
    expect(fake.steerCalls).toEqual([{ message: "Also check the tests", imageCount: 0 }]);
  });

  test("a steer with no turn running fails, so Paseo sends it as a prompt", async () => {
    const harness = await connect(piWithModels());
    await harness.open();
    const result = await sendPrompt(harness, {
      delivery: "steer",
      input: { type: "message", content: [{ type: "text", text: "Also check the tests" }] },
    });
    expect(result.result.type).toBe("failed");
    expect(harness.pi.latestSession().steerCalls).toEqual([]);
  });

  test("interrupt cancels the running turn", async () => {
    const harness = await connect(piWithModels());
    await harness.open();
    const { turnId, fake } = await startTurn(harness);
    await harness.connection.send({
      type: "session.interrupt",
      requestId: "interrupt-1",
      sessionId: "session-1",
    });
    await harness.until(harness.ofType("request.completed"));
    expect(fake.controlRequests).toEqual(["clear_queue", "abort"]);
    expect(
      await harness.until(
        harness.ofType("session.turn", (event) => (event as { state: string }).state !== "started"),
      ),
    ).toMatchObject({ turnId, state: "canceled", error: { message: "interrupted" } });
  });
});

describe("commands", () => {
  test("an opened session offers the commands the provider runs itself", async () => {
    const { open, until, ofType } = await connect(piWithModels());
    await open();
    const { commands } = await until(ofType("session.commands"));
    expect(commands.map((command) => command.name)).toEqual(["compact", "autocompact"]);
  });

  test("then lists Pi's own commands after them, with their descriptions and kinds, but not the provider's internal ones", async () => {
    const pi = piWithModels();
    pi.queueCommands([
      { name: "todo", description: "Browse the task list", source: "extension" },
      { name: "todo:add", description: "Add a task", source: "extension" },
      { name: "review", source: "prompt" },
      { name: "skill:make-it-easy", description: "Plan a change", source: "skill" },
      // The provider's own bridge commands are not for typing.
      { name: "paseo_tree", description: "Internal Paseo tree navigation", source: "extension" },
    ]);
    const { open, events } = await connect(pi);
    await open();
    await eventually(
      () => events.filter((event) => event.type === "session.commands").length === 2,
    );
    const [first, second] = events.flatMap((event) =>
      event.type === "session.commands" ? [event.commands] : [],
    );
    expect(first?.map((command) => command.name)).toEqual(["compact", "autocompact"]);
    expect(second).toEqual([
      ...first!,
      { name: "todo", description: "Browse the task list", kind: "command" },
      { name: "todo:add", description: "Add a task", kind: "command" },
      { name: "review", description: "prompt", kind: "command" },
      { name: "skill:make-it-easy", description: "Plan a change", kind: "skill" },
    ]);
  });

  test("a bundle command Paseo sends as a command reaches Pi's prompt as its slash command", async () => {
    const pi = piWithModels();
    pi.queueCommands([{ name: "todo:add", description: "Add a task", source: "extension" }]);
    const harness = await connect(pi);
    await harness.open();
    const result = await sendPrompt(harness, {
      delivery: "auto",
      input: { type: "command", name: "todo:add", arguments: "Write the docs" },
    });
    expect(result.result).toMatchObject({ type: "turn" });
    const fake = harness.pi.latestSession();
    await eventually(() => fake.prompts.length > 0);
    expect(fake.prompts).toEqual([{ message: "/todo:add Write the docs", imageCount: 0 }]);
  });

  test("/compact compacts outside a turn and shows one compaction item", async () => {
    const harness = await connect(piWithModels());
    await harness.open();
    const result = await sendPrompt(harness, {
      delivery: "auto",
      input: { type: "command", name: "compact", arguments: "keep the plan" },
    });
    expect(result.result).toEqual({ type: "completed" });
    expect(harness.pi.latestSession().compactRequests).toEqual([
      { customInstructions: "keep the plan" },
    ]);
    const items = harness.timeline().filter((item) => item.type === "compaction");
    expect(items).toMatchObject([
      { status: "loading", trigger: "manual" },
      { status: "completed", trigger: "manual" },
    ]);
    expect(items[0]?.id).toBe(items[1]?.id);
    expect(harness.events.some((event) => event.type === "session.turn")).toBe(false);
  });

  test("a failed /compact says so in the timeline", async () => {
    const harness = await connect(piWithModels());
    await harness.open();
    harness.pi.latestSession().compactError = new Error("nothing to compact");
    const result = await sendPrompt(harness, {
      delivery: "auto",
      input: { type: "command", name: "compact", arguments: "" },
    });
    expect(result.result).toEqual({ type: "completed" });
    expect(harness.timeline().at(-1)).toMatchObject({
      type: "assistant_message",
      text: "[Error] Failed to compact context: nothing to compact",
    });
  });

  test("/autocompact turns Pi's automatic compaction off", async () => {
    const harness = await connect(piWithModels());
    await harness.open();
    await sendPrompt(harness, {
      delivery: "auto",
      input: { type: "command", name: "autocompact", arguments: "off" },
    });
    expect(harness.pi.latestSession().setAutoCompactionRequests).toEqual([false]);
    expect(harness.timeline().at(-1)).toMatchObject({
      type: "assistant_message",
      text: "Auto-compaction disabled.",
    });
  });
});

describe("usage and metrics", () => {
  test("a finished turn completes with its metrics, then reports its usage and the session's metrics", async () => {
    const harness = await connect(piWithModels());
    await harness.open();
    const { turnId, fake } = await startTurn(harness);
    fake.stats = {
      tokens: { input: 3_000, output: 1_800, cacheRead: 9_000, cacheWrite: 0 },
      cost: 0.036,
      toolCalls: 2,
      contextUsage: { contextWindow: 200_000, tokens: 12_000 },
    };
    const answer = {
      role: "assistant",
      content: [{ type: "text", text: "done" }],
      stopReason: "stop",
      usage: { input: 1_000, output: 600, cacheRead: 3_000, cacheWrite: 0, cost: { total: 0.012 } },
      durationMs: 1_500,
    } as PiAgentMessage;
    fake.emit({ type: "message_start", message: { ...answer, content: [] } });
    fake.emit({ type: "message_end", message: answer });
    fake.finishTurn(answer);
    const completed = await harness.until(
      harness.ofType("session.turn", (event) => (event as { state: string }).state === "completed"),
    );
    expect(completed.turnId).toBe(turnId);
    // As on Paseo's built-in Pi, the turn's final usage follows its completion.
    const usage = await harness.until(harness.ofType("session.usage"));
    expect(usage).toMatchObject({
      turnId,
      usage: {
        inputTokens: 3_000,
        outputTokens: 1_800,
        cachedInputTokens: 9_000,
        totalCostUsd: 0.036,
        contextWindowMaxTokens: 200_000,
        contextWindowUsedTokens: 12_000,
      },
    });
    expect(completed.metrics).toContainEqual({ label: "Tokens", value: "1.0K ↑ · 600 ↓" });
    const metrics = await harness.until(harness.ofType("session.metrics"));
    expect(metrics.metrics).toContainEqual({ label: "Tool calls", value: "2" });
  });

  test("a reopened session replays each turn's metrics and the session's metrics", async () => {
    const pi = new FakePi();
    pi.queueSessionSetup((session) => {
      session.messages = [
        { role: "user", content: "first", timestamp: 9_000 } as PiAgentMessage,
        {
          role: "assistant",
          content: [{ type: "text", text: "done" }],
          stopReason: "stop",
          timestamp: 10_000,
          durationMs: 1_000,
        } as PiAgentMessage,
      ];
      session.stats = {
        tokens: { input: 10, output: 5 },
        toolCalls: 1,
        contextUsage: { contextWindow: 200_000, tokens: 12_000 },
      };
    });
    const { open, events } = await connect(pi);
    await open({
      persistence: {
        version: 1,
        data: { sessionId: "pi-session-1", sessionFile: "/tmp/saved-session.jsonl", cwd: CWD },
      },
      history: "replay",
    });
    const types = events.map((event) =>
      event.type === "timeline.item" ? `timeline:${event.item.type}` : event.type,
    );
    expect(types.slice(types.indexOf("timeline:user_message"))).toEqual([
      "timeline:user_message",
      "timeline:assistant_message",
      "session.turn",
      "session.metrics",
      "session.usage",
      "session.ready",
    ]);
    expect(events.find((event) => event.type === "session.usage")).toMatchObject({
      usage: { contextWindowMaxTokens: 200_000, contextWindowUsedTokens: 12_000 },
    });
    const turn = events.find((event) => event.type === "session.turn");
    expect(turn).toMatchObject({ state: "completed", turnId: expect.stringMatching(/^history:/) });
    expect((turn as { metrics?: unknown[] }).metrics?.length).toBeGreaterThan(0);
  });
});

describe("messages Pi shows by itself", () => {
  test("a message an extension shows outside a turn closes a turn of its own", async () => {
    const harness = await connect(piWithModels());
    await harness.open();
    harness.pi.latestSession().emit({
      type: "message_end",
      message: {
        role: "custom",
        customType: "agent:notice",
        content: [{ type: "text", text: "Agent dig · defaults applied" }],
      } as PiAgentMessage,
    });
    expect(harness.timeline().at(-1)).toMatchObject({
      type: "tool_call",
      name: "agent:notice",
      status: "completed",
    });
    const turn = await harness.until(harness.ofType("session.turn"));
    expect(turn).toMatchObject({
      state: "completed",
      turnId: expect.stringMatching(/^autonomous-/),
    });
  });
});
