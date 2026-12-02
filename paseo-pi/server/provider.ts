/**
 * Personal Pi as a Paseo provider: the plugin SDK's `ProviderRegistration`
 * around the forked Pi core. Each connection drives one `PiRpcAgentClient`;
 * each `session.open` starts or resumes one Pi (`pi --mode rpc`) and maps its
 * events with `SessionEventMapper`. Pi's session file travels in the
 * session's `persistence`, so reopening a stopped agent resumes the same Pi
 * session and replays its history.
 */
import {
  negotiateProviderCapabilities,
  requireProviderCapabilities,
  type ProviderCatalog,
  type ProviderConnection,
  type ProviderEvent,
  type ProviderInput,
  type ProviderLaunch,
  type ProviderPersistence,
  type ProviderRegistration,
  type ProviderSessionConfig,
} from "@getpaseo/plugin/server/provider";
import { PiRpcAgentClient, type PiRpcAgentSession } from "./agent.js";
import type {
  AgentPersistenceHandle,
  AgentPromptInput,
  AgentSessionConfig,
  AgentStreamEvent,
} from "./agent-types.js";
import { toDiagnosticErrorMessage } from "./diagnostics.js";
import { SessionEventMapper, toJson } from "./events.js";
import { consoleLogger, type Logger } from "./logger.js";
import type { PiRuntime } from "./runtime.js";

export const PROVIDER_ID = "personal-pi";
export const PROVIDER_LABEL = "Personal Pi";
const PERSISTENCE_VERSION = 1;

/** What a Personal Pi session offers Paseo, of what Paseo offers. */
export const SUPPORTED_CAPABILITIES = [
  "prompt.message",
  "permission",
  "session.can_stop_runtime",
  "session.persistence",
] as const;

/** Pi's session in a session's persistence data. */
interface PiPersistenceData {
  sessionId: string;
  sessionFile: string;
  cwd: string;
  model?: string;
  thinkingOptionId?: string;
}

export interface PersonalPiProviderOptions {
  logger?: Logger;
  /** Starts Pi; tests pass a fake. The default runs the launch Paseo resolved. */
  runtime?: PiRuntime;
}

export function createPersonalPiProvider(
  options: PersonalPiProviderOptions = {},
): ProviderRegistration {
  return {
    id: PROVIDER_ID,
    label: PROVIDER_LABEL,
    description: "Pi with this repository's bundle, as a provider we own",
    icon: "icon.svg",
    command: ["pi"],
    async connect(request) {
      if (!request.versions.includes(1)) {
        throw new Error("Personal Pi needs provider protocol version 1");
      }
      return createConnection({
        capabilities: negotiateProviderCapabilities(request.capabilities, SUPPORTED_CAPABILITIES),
        launch: request.launch,
        logger: options.logger ?? consoleLogger(PROVIDER_ID),
        runtime: options.runtime,
      });
    },
  };
}

interface OpenSession {
  session: PiRpcAgentSession;
  mapper: SessionEventMapper;
  unsubscribe: () => void;
  persistence: ProviderPersistence | null;
}

function createConnection(input: {
  capabilities: readonly string[];
  launch: ProviderLaunch | undefined;
  logger: Logger;
  runtime: PiRuntime | undefined;
}): ProviderConnection {
  const { capabilities, logger } = input;
  const client = new PiRpcAgentClient({
    logger,
    runtime: input.runtime,
    runtimeSettings: input.launch
      ? {
          command: { mode: "replace", argv: [input.launch.command, ...input.launch.args] },
          env: input.launch.env,
        }
      : undefined,
  });
  const listeners = new Set<(event: ProviderEvent) => void>();
  const sessions = new Map<string, OpenSession>();
  const opening = new Set<string>();
  // Pi sessions started for a `session.open` that has not finished: `close()` stops them too.
  const starting = new Set<PiRpcAgentSession>();
  // Set as `close()` begins, so an open that finishes while sessions are closing closes too.
  let closing = false;
  let closed = false;

  const emit = (event: ProviderEvent) => {
    if (closed) return;
    for (const listener of listeners) listener(event);
  };
  const fail = (requestId: string, error: unknown) =>
    emit({
      type: "request.failed",
      requestId,
      error: { message: toDiagnosticErrorMessage(error) },
    });
  const throwIfClosing = () => {
    if (closing) throw new Error("The Personal Pi connection is closed");
  };

  async function openSession(request: Extract<ProviderInput, { type: "session.open" }>) {
    const { sessionId, config } = request;
    const data = request.persistence ? readPersistence(request.persistence) : null;
    const session = data
      ? await client.resumeSession(
          persistenceHandle(data),
          sessionConfig(config),
          launchContext(config),
        )
      : await client.createSession(sessionConfig(config), launchContext(config));
    starting.add(session);
    let unsubscribe: (() => void) | null = null;
    try {
      throwIfClosing();
      const runtime = await session.getRuntimeInfo();
      throwIfClosing();
      const mapper = new SessionEventMapper(sessionId, {
        model: runtime.model ?? undefined,
        thinkingOption: runtime.thinkingOptionId ?? undefined,
      });
      // Events can come before the session is announced; hold them until it is.
      let held: AgentStreamEvent[] | null = [];
      unsubscribe = session.subscribe((event) => {
        if (held) held.push(event);
        else forward(sessionId, event);
      });
      const persistence = describe(session);
      sessions.set(sessionId, { session, mapper, unsubscribe, persistence });
      emit({
        type: "session.opened",
        requestId: request.requestId,
        sessionId,
        capabilities,
        restoration: "core",
        ...(persistence ? { persistence } : {}),
        ...(config.title ? { title: config.title } : {}),
        cwd: config.cwd,
      });
      emit(mapper.configEvent());
      if (request.history === "replay" && data) {
        for await (const event of session.streamHistory()) {
          for (const mapped of mapper.mapHistory(event)) emit(mapped);
        }
      }
      throwIfClosing();
      for (const event of held) forward(sessionId, event);
      held = null;
      emit({ type: "session.ready", requestId: request.requestId, sessionId });
    } catch (error) {
      // A session that cannot finish opening stops its Pi; Paseo gets `request.failed`.
      unsubscribe?.();
      if (sessions.get(sessionId)?.session === session) sessions.delete(sessionId);
      await session.close().catch((closeError: unknown) => {
        logger.warn(
          { err: closeError },
          "Personal Pi could not stop a session that failed to open",
        );
      });
      throw error;
    } finally {
      starting.delete(session);
    }
  }

  function forward(sessionId: string, event: AgentStreamEvent) {
    const open = sessions.get(sessionId);
    if (!open) return;
    for (const mapped of open.mapper.map(event)) emit(mapped);
    // Pi can move to another session file (a fork, `/new`), so report it after each turn.
    if (event.type === "turn_completed" || event.type === "turn_failed") {
      const persistence = describe(open.session);
      if (persistence && JSON.stringify(persistence) !== JSON.stringify(open.persistence)) {
        open.persistence = persistence;
        emit({ type: "session.persistence", sessionId, persistence });
      }
    }
  }

  async function prompt(request: Extract<ProviderInput, { type: "session.prompt" }>) {
    const { sessionId, prompt } = request;
    const result = (outcome: Extract<ProviderEvent, { type: "session.prompt_result" }>["result"]) =>
      emit({
        type: "session.prompt_result",
        sessionId,
        clientMessageId: prompt.clientMessageId,
        result: outcome,
      });
    try {
      if (prompt.input.type !== "message") throw new Error("Personal Pi takes messages only");
      const { turnId } = await requireSession(sessionId).session.startTurn(
        prompt.input.content as AgentPromptInput,
        { clientMessageId: prompt.clientMessageId },
      );
      result({ type: "turn", turnId });
    } catch (error) {
      result({ type: "failed", error: { message: toDiagnosticErrorMessage(error) } });
    }
  }

  async function closeSession(sessionId: string) {
    const open = sessions.get(sessionId);
    if (!open) return;
    sessions.delete(sessionId);
    open.unsubscribe();
    await open.session.close();
    emit({ type: "session.closed", sessionId });
  }

  function requireSession(sessionId: string): OpenSession {
    const open = sessions.get(sessionId);
    if (!open) throw new Error(`Unknown session: ${sessionId}`);
    return open;
  }

  async function dispatch(request: ProviderInput): Promise<void> {
    switch (request.type) {
      case "catalog":
        emit({
          type: "catalog",
          requestId: request.requestId,
          catalog: toCatalog(
            await client.fetchCatalog(
              request.cwd
                ? { scope: "workspace", cwd: request.cwd, force: false }
                : { scope: "global", force: false },
            ),
          ),
        });
        return;
      case "session.open":
        opening.add(request.sessionId);
        try {
          await openSession(request);
        } finally {
          opening.delete(request.sessionId);
        }
        return;
      case "session.prompt":
        await prompt(request);
        return;
      case "session.interrupt":
        await requireSession(request.sessionId).session.interrupt();
        emit({ type: "request.completed", requestId: request.requestId });
        return;
      case "session.permission":
        await requireSession(request.sessionId).session.respondToPermission(
          request.permissionId,
          request.response,
        );
        return;
      case "session.can_stop_runtime": {
        const open = sessions.get(request.sessionId);
        emit({
          type: "session.can_stop_runtime",
          requestId: request.requestId,
          sessionId: request.sessionId,
          canStop: open ? await open.session.canStopRuntime() : true,
        });
        return;
      }
      case "session.close":
        await closeSession(request.sessionId);
        emit({ type: "request.completed", requestId: request.requestId });
        return;
      case "request.cancel":
        return;
      default:
        throw new Error(`Personal Pi does not handle ${request.type} yet`);
    }
  }

  return {
    version: 1,
    capabilities,
    async send(request) {
      if (closing) throw new Error("The Personal Pi connection is closed");
      requireProviderCapabilities(capabilities, request);
      if (
        request.type === "session.open" &&
        (sessions.has(request.sessionId) || opening.has(request.sessionId))
      ) {
        throw new Error(`Session already exists: ${request.sessionId}`);
      }
      void dispatch(request).catch((error: unknown) => {
        logger.warn({ err: error, input: request.type }, "Personal Pi request failed");
        if ("requestId" in request) fail(request.requestId, error);
      });
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async close() {
      if (closing) return;
      closing = true;
      await Promise.allSettled([
        ...[...sessions.keys()].map((sessionId) => closeSession(sessionId)),
        ...[...starting].map((session) => session.close()),
      ]);
      closed = true;
      listeners.clear();
    },
  };
}

/** The core's session config for what Paseo asked to open. */
function sessionConfig(config: ProviderSessionConfig): AgentSessionConfig {
  return {
    provider: PROVIDER_ID,
    cwd: config.cwd,
    ...(config.systemPrompt ? { systemPrompt: config.systemPrompt } : {}),
    ...(config.model ? { model: config.model } : {}),
    ...(config.thinkingOption ? { thinkingOptionId: config.thinkingOption } : {}),
    ...(config.title ? { title: config.title } : {}),
    mcpServers: { ...config.mcpServers },
    internal: !config.persist,
  };
}

function launchContext(config: ProviderSessionConfig) {
  return { env: { ...config.env }, ...(config.wrap ? { wrap: config.wrap } : {}) };
}

function describe(session: PiRpcAgentSession): ProviderPersistence | null {
  const handle = session.describePersistence();
  const sessionFile = handle?.nativeHandle;
  if (!handle?.sessionId || !sessionFile) return null;
  const metadata = handle.metadata ?? {};
  const data: PiPersistenceData = {
    sessionId: handle.sessionId,
    sessionFile,
    cwd: String(metadata.cwd ?? ""),
    ...(typeof metadata.model === "string" ? { model: metadata.model } : {}),
    ...(typeof metadata.thinkingOptionId === "string"
      ? { thinkingOptionId: metadata.thinkingOptionId }
      : {}),
  };
  return { version: PERSISTENCE_VERSION, data: toJson(data) };
}

function readPersistence(persistence: ProviderPersistence): PiPersistenceData {
  const data = persistence.data;
  if (
    persistence.version !== PERSISTENCE_VERSION ||
    typeof data !== "object" ||
    data === null ||
    Array.isArray(data) ||
    typeof data.sessionFile !== "string" ||
    typeof data.sessionId !== "string"
  ) {
    throw new Error("This agent was not saved by Personal Pi: its persistence has no Pi session");
  }
  return data as unknown as PiPersistenceData;
}

function persistenceHandle(data: PiPersistenceData): AgentPersistenceHandle {
  return {
    provider: PROVIDER_ID,
    sessionId: data.sessionId,
    nativeHandle: data.sessionFile,
    metadata: {
      ...(data.cwd ? { cwd: data.cwd } : {}),
      ...(data.model ? { model: data.model } : {}),
      ...(data.thinkingOptionId ? { thinkingOptionId: data.thinkingOptionId } : {}),
    },
  };
}

function toCatalog(
  catalog: Awaited<ReturnType<PiRpcAgentClient["fetchCatalog"]>>,
): ProviderCatalog {
  const defaultModel = catalog.models.find((model) => model.isDefault)?.id;
  return {
    models: catalog.models.map(({ provider: _provider, ...model }) => toJson(model)),
    modes: catalog.modes,
    ...(defaultModel ? { defaultModel } : {}),
  };
}
