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
  type ProviderSessionSummary,
} from "@getpaseo/plugin/server/provider";
import {
  PI_HANDLED_BUILTIN_SLASH_COMMANDS,
  PiRpcAgentClient,
  type PiRpcAgentSession,
} from "./agent.js";
import { openSessionChannel, type PiChannel } from "./channel.js";
import { locatePiExtension, withExtension } from "./extension-path.js";
import type {
  AgentPersistenceHandle,
  AgentPromptInput,
  AgentSessionConfig,
  AgentStreamEvent,
} from "./agent-types.js";
import { listPiImportableSessions } from "./session-descriptor.js";
import { toDiagnosticErrorMessage } from "./diagnostics.js";
import { providerCommands, watchSessionDisplays } from "./displays.js";
import { SessionEventMapper, toJson, toProviderModel } from "./events.js";
import { consoleLogger, type Logger } from "./logger.js";
import type { PiRuntime } from "./runtime.js";
import { channelViews, createViewStore, type ViewStore } from "./views.js";
import { createActionRouter, type ActionRouter } from "./actions.js";
import { createAttentionPublisher, type AttentionPublisher } from "./attention.js";
import { createWorkspaceTitles, type WorkspaceTitles } from "./workspace-title.js";
import { owedIn } from "../shared/attention.js";
import { readProfileOptions, watchProfiles } from "./profiles.js";
import { watchQuestionnaires, type SessionQuestionnaires } from "./questionnaires.js";
import { createStopGate, type StopGate } from "./stop-gate.js";
import { createSubsessions, type Subsessions } from "./subsessions.js";
import type { ChannelSubagent } from "../shared/channel-protocol.js";

export const PROVIDER_ID = "personal-pi";
export const PROVIDER_LABEL = "Personal Pi";
const PERSISTENCE_VERSION = 1;

/** What a Personal Pi session offers Paseo, of what Paseo offers. */
export const SUPPORTED_CAPABILITIES = [
  "prompt.message",
  "prompt.image",
  "prompt.command",
  "prompt.steer",
  "permission",
  "session.can_stop_runtime",
  "session.configure",
  "session.list",
  "session.metrics",
  "session.persistence",
  "session.subsession",
] as const;

/**
 * The slash commands the provider runs itself, outside Pi's prompt, as Paseo's built-in Pi does.
 * A session lists them as it opens, then with Pi's own commands once Pi has listed them.
 */
export const PROVIDER_COMMANDS = providerCommands(PI_HANDLED_BUILTIN_SLASH_COMMANDS);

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
  /** Where Pi keeps its saved sessions, for the session list. Default: Pi's own directory. */
  sessionDir?: string;
  /** Starts Pi; tests pass a fake. The default runs the launch Paseo resolved. */
  runtime?: PiRuntime;
  /**
   * The internal Pi extension Pi starts with (`pi/index.ts`), or `null` for none. Default:
   * found through Paseo's config (`extension-path.ts`).
   */
  extensionPath?: string | null;
  /**
   * Where each session's pi-surface views go, as its channel sends them; the plugin's RPC reads
   * the same store. Default: a store of this provider's own.
   */
  views?: ViewStore;
  /**
   * Where the plugin's RPC sends actions and form answers for each session, through its
   * channel. Default: a router of this provider's own.
   */
  actions?: ActionRouter;
  /**
   * Publishes what each agent owes in its Paseo metadata, as its sessions report it, so it
   * outlasts them. Default: one that is never connected, and so writes nothing.
   */
  attention?: AttentionPublisher;
  /**
   * Titles each agent's workspace with its session's name. Default: one that never hears of an
   * agent opening, and so titles nothing.
   */
  titles?: WorkspaceTitles;
  /** What may stop a session's runtime beside Pi itself (`stop-gate.ts`); tests pass their own. */
  stopGate?: StopGate;
  /**
   * How long a reopened session waits for its extension to list its subagents, so they replay
   * with its history. Default: 3 seconds.
   */
  subagentListWaitMs?: number;
}

export function createPersonalPiProvider(
  options: PersonalPiProviderOptions = {},
): ProviderRegistration {
  const views = options.views ?? createViewStore();
  const actions = options.actions ?? createActionRouter();
  const attention = options.attention ?? createAttentionPublisher({ logger: options.logger });
  const titles = options.titles ?? createWorkspaceTitles({ logger: options.logger });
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
      const logger = options.logger ?? consoleLogger(PROVIDER_ID);
      return createConnection({
        capabilities: negotiateProviderCapabilities(request.capabilities, SUPPORTED_CAPABILITIES),
        launch: request.launch,
        logger,
        runtime: options.runtime,
        views,
        actions,
        attention,
        titles,
        stopGate: options.stopGate ?? createStopGate({ logger }),
        sessionDir: options.sessionDir,
        extensionPath:
          options.extensionPath === undefined ? findExtension(logger) : options.extensionPath,
        subagentListWaitMs: options.subagentListWaitMs ?? 3000,
      });
    },
  };
}

interface OpenSession {
  session: PiRpcAgentSession;
  /** Paseo's id for the agent, when it gave one. */
  agentId: string | null;
  mapper: SessionEventMapper;
  unsubscribe: () => void;
  persistence: ProviderPersistence | null;
  /** Stops following the session's views into Paseo's displays (`displays.ts`). */
  stopDisplays: () => void;
  /**
   * The session's subagents as Paseo child sessions (`subsessions.ts`), once it is announced, or
   * while it replays its history when it reopens.
   */
  subsessions: Subsessions | null;
  stopProfiles: () => void;
  /** pi-ask's questionnaires as Paseo question cards in the agent (`questionnaires.ts`). */
  questionnaires: SessionQuestionnaires | null;
}

function createConnection(input: {
  capabilities: readonly string[];
  launch: ProviderLaunch | undefined;
  logger: Logger;
  runtime: PiRuntime | undefined;
  views: ViewStore;
  actions: ActionRouter;
  attention: AttentionPublisher;
  titles: WorkspaceTitles;
  stopGate: StopGate;
  extensionPath: string | null;
  sessionDir: string | undefined;
  subagentListWaitMs: number;
}): ProviderConnection {
  const {
    capabilities,
    logger,
    extensionPath,
    sessionDir,
    views,
    actions,
    attention,
    titles,
    stopGate,
  } = input;
  // Paseo's agent id for each session, when it gave one.
  const agentOf = new Map<string, string>();
  const launchArgv = (launch: ProviderLaunch): [string, ...string[]] => {
    const argv: [string, ...string[]] = [launch.command, ...launch.args];
    return extensionPath ? withExtension(argv, extensionPath) : argv;
  };
  const client = new PiRpcAgentClient({
    logger,
    runtime: input.runtime,
    runtimeSettings: input.launch
      ? {
          command: { mode: "replace", argv: launchArgv(input.launch) },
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
  // Each session's private channel to the internal extension (`channel.ts`).
  const channels = new Map<string, PiChannel>();
  // The subagents each session's extension listed last, kept until the session is announced.
  const subagentLists = new Map<string, readonly ChannelSubagent[]>();
  // A reopening session waits for its first list (`listedSubagents`).
  const subagentWaiters = new Map<string, () => void>();
  /**
   * Close the session's channel, or only `which` when given and still the session's, and forget
   * the session's views with it.
   */
  const closeChannel = (sessionId: string, which?: PiChannel) => {
    const channel = which ?? channels.get(sessionId);
    if (!channel) return;
    channel.close();
    if (channels.get(sessionId) !== channel) return;
    channels.delete(sessionId);
    views.close(sessionId);
    actions.close(sessionId);
    stopGate.close(sessionId);
    subagentWaiters.get(sessionId)?.();
    subagentLists.delete(sessionId);
    const agentId = agentOf.get(sessionId);
    if (agentId) attention.ended(agentId);
    agentOf.delete(sessionId);
  };
  const openChannel = (sessionId: string, agentId: string | null): Record<string, string> => {
    if (!extensionPath) return {};
    // One channel per session: an earlier one for the same id never outlives its replacement.
    closeChannel(sessionId);
    const viewsOf = channelViews({ store: views, sessionId, logger });
    // Only the session's current channel speaks for it.
    const current = () => channels.get(sessionId) === channel;
    const channel: PiChannel = openSessionChannel(sessionId, logger, {
      onHello: () => {
        if (current()) actions.connected(sessionId);
      },
      onMessage: (message) => {
        if (!current()) return;
        viewsOf.message(message);
        actions.message(sessionId, message);
        if (message.type === "subagents") {
          subagentLists.set(sessionId, message.agents);
          subagentWaiters.get(sessionId)?.();
          sessions.get(sessionId)?.subsessions?.update(message.agents);
          return;
        }
        if (message.type !== "views" && message.type !== "view") return;
        if (message.type === "views") stopGate.views(sessionId);
        // What the agent owes and counts outlasts the session: publish it as it changes.
        if (agentId) attention.report(agentId, views.list({ sessionId })[0]?.views ?? []);
      },
      onClose: () => {
        if (!current()) return;
        viewsOf.ended();
        if (agentId) attention.ended(agentId);
        stopGate.disconnected(sessionId);
        actions.ended(sessionId);
      },
    });
    channels.set(sessionId, channel);
    stopGate.open(sessionId, true);
    if (agentId) agentOf.set(sessionId, agentId);
    views.open(sessionId, agentId);
    actions.open(sessionId, agentId, (message) => current() && channel.send(message));
    return channel.env;
  };
  let closed = false;

  const emit = (event: ProviderEvent) => {
    if (closed) return;
    for (const listener of listeners) listener(event);
  };
  const emitAny = (event: ProviderEvent | null) => event && emit(event);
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
    const initialProfile = readProfileOptions({ ...config.settings, ...config.providerOptions });
    const agentId = config.env.PASEO_AGENT_ID || null;
    const channelEnv = {
      ...openChannel(sessionId, agentId),
      ...(initialProfile ? { PI_MAIN_AGENT: initialProfile } : {}),
    };
    const session = data
      ? await client.resumeSession(
          persistenceHandle(data),
          sessionConfig(config),
          launchContext(config, channelEnv),
        )
      : await client.createSession(sessionConfig(config), launchContext(config, channelEnv));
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
      // Only `session.config` lists them; Paseo's model picker reads the catalog.
      mapper.setModels(
        await session.listModels().catch((error: unknown) => {
          logger.warn({ err: error }, "Personal Pi could not list the session's models");
          return [];
        }),
      );
      throwIfClosing();
      // Events can come before the session is announced; hold them until it is.
      let held: AgentStreamEvent[] | null = [];
      unsubscribe = session.subscribe((event) => {
        if (held) held.push(event);
        else forward(sessionId, event);
      });
      const persistence = describe(session);
      const open: OpenSession = {
        session,
        agentId,
        mapper,
        unsubscribe,
        persistence,
        stopDisplays: () => undefined,
        subsessions: null,
        stopProfiles: () => undefined,
        questionnaires: null,
      };
      sessions.set(sessionId, open);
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
      emitAny(mapper.commandsEvent(PROVIDER_COMMANDS));
      if (request.history === "replay" && data) {
        for await (const event of session.streamHistory()) {
          for (const mapped of mapper.mapHistory(event)) emit(mapped);
        }
        await replaySubsessions(sessionId, open, config.cwd);
      }
      throwIfClosing();
      for (const event of held) forward(sessionId, event);
      held = null;
      emit({ type: "session.ready", requestId: request.requestId, sessionId });
      showDisplays(sessionId, open);
      showSubsessions(sessionId, open, config.cwd);
      open.questionnaires = watchQuestionnaires({
        sessionId,
        views,
        actions,
        logger,
        raised: (request) =>
          sessions.get(sessionId) === open &&
          emit({ type: "session.permission", sessionId, request }),
        resolved: (permissionId) =>
          sessions.get(sessionId) === open &&
          emit({ type: "session.permission_resolved", sessionId, permissionId }),
      });
      open.stopProfiles = watchProfiles({
        sessionId,
        views,
        actions,
        changed: (controls, profile) => {
          if (sessions.get(sessionId) === open) emit(open.mapper.setProfiles(controls, profile));
        },
      });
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
    if (event.type === "session_renamed" && open.agentId)
      void titles.named(open.agentId, event.name);
    // Extensions can change the model at final idle (agent-model startup handoff), and
    // Pi can move to another session file. Read Pi, not the original launch selection.
    if (event.type === "turn_completed" || event.type === "turn_failed") {
      void open.session.getRuntimeInfo().then(
        (runtime) => {
          if (sessions.get(sessionId) !== open) return;
          open.mapper.setConfig({
            model: runtime.model ?? undefined,
            thinkingOption: runtime.thinkingOptionId ?? undefined,
          });
          emit(open.mapper.configEvent());
          reportPersistence(sessionId, open);
        },
        (error: unknown) => {
          logger.warn(
            { err: error },
            "Personal Pi could not refresh Pi's configuration after a turn",
          );
          if (sessions.get(sessionId) === open) reportPersistence(sessionId, open);
        },
      );
    }
  }

  /**
   * Show the session's todos and counts in Paseo's own displays as its views change, and list
   * Pi's slash commands now and whenever its extension (re)connects (a reload or session switch
   * can change them). Mappings in `displays.ts`.
   */
  function showDisplays(sessionId: string, open: OpenSession) {
    const current = () => sessions.get(sessionId) === open;
    const listCommands = () =>
      void open.session.listCommands().then(
        (commands) => {
          if (current()) emitAny(open.mapper.commandsEvent(providerCommands(commands)));
        },
        (error: unknown) => {
          if (current()) logger.warn({ err: error }, "Personal Pi could not list Pi's commands");
        },
      );
    open.stopDisplays = watchSessionDisplays(views, sessionId, {
      todos: (items) => current() && emit(open.mapper.todoEvent(items)),
      counts: (metrics) => current() && emit(open.mapper.setCounts(metrics)),
      connected: listCommands,
    });
    listCommands();
  }

  /**
   * Open the session's subagents as Paseo child sessions, now with the list its extension sent
   * while it opened, then as the extension lists them again. Paseo shows them in the "N subagents"
   * chip and opens each one's timeline from there.
   */
  function showSubsessions(sessionId: string, open: OpenSession, cwd: string) {
    if (!capabilities.includes("session.subsession") || open.subsessions) return;
    open.subsessions = createSubsessions({
      parentSessionId: sessionId,
      scope: agentOf.get(sessionId) ?? sessionId,
      cwd,
      provider: PROVIDER_ID,
      emit: (event) => sessions.get(sessionId) === open && emit(event),
      logger,
    });
    const listed = subagentLists.get(sessionId);
    if (listed) open.subsessions.update(listed);
  }

  /**
   * A reopened session's subagents are part of its history. Paseo keeps children that open
   * before the session is announced with that history, and takes them only when it rebuilds the
   * session's timeline from it, so a daemon that still holds them does not get them twice. So
   * wait (briefly) for the extension's list, open them and replay their files, then announce.
   */
  async function replaySubsessions(sessionId: string, open: OpenSession, cwd: string) {
    if (!capabilities.includes("session.subsession") || !channels.has(sessionId)) return;
    await listedSubagents(sessionId);
    if (sessions.get(sessionId) !== open) return;
    showSubsessions(sessionId, open, cwd);
    await open.subsessions?.settled();
  }

  /** Resolves once the session's extension has listed its subagents, or after a short wait. */
  function listedSubagents(sessionId: string): Promise<void> {
    return new Promise((resolve) => {
      if (subagentLists.has(sessionId) || !channels.has(sessionId)) return resolve();
      const done = () => {
        clearTimeout(timer);
        if (subagentWaiters.get(sessionId) === done) subagentWaiters.delete(sessionId);
        resolve();
      };
      const timer = setTimeout(done, input.subagentListWaitMs);
      subagentWaiters.set(sessionId, done);
    });
  }

  /** Send `session.persistence` when what reopens the session changed. */
  function reportPersistence(sessionId: string, open: OpenSession) {
    const persistence = describe(open.session);
    if (persistence && JSON.stringify(persistence) !== JSON.stringify(open.persistence)) {
      open.persistence = persistence;
      emit({ type: "session.persistence", sessionId, persistence });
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
      const { session } = requireSession(sessionId);
      const { input, clientMessageId } = prompt;
      if (input.type === "command") {
        const text = `/${input.name}${input.arguments ? ` ${input.arguments}` : ""}`;
        // `/compact` and `/autocompact` run outside Pi's prompt, as on Paseo's built-in Pi: they
        // report into the timeline and the prompt completes without a turn. Unlike the built-in
        // Pi, Paseo has interrupted any running turn first: plugins have no out-of-band path.
        const outOfBand = session.tryHandleOutOfBand(text);
        if (outOfBand) {
          await outOfBand.run({ emit: (event) => forward(sessionId, event) });
          result({ type: "completed" });
          return;
        }
        const { turnId } = await session.startTurn(text, { clientMessageId });
        result({ type: "turn", turnId });
        return;
      }
      const content = input.content as AgentPromptInput;
      if (prompt.delivery === "steer") {
        // Pi takes the message into the running turn, or Paseo interrupts it and sends anew.
        const turnId = session.currentTurnId;
        const steered = turnId
          ? await session.steerActiveTurn(content, {
              expectedTurnId: turnId,
              clientMessageId,
              ...(prompt.clearPendingPermissions ? { clearPendingPermissions: true } : {}),
            })
          : ({ status: "unavailable" } as const);
        // Like Pi's dialogs, a questionnaire's card gives way to the message: pi-ask hears it
        // declined, and the turn goes on with the message. The steer does not wait for it.
        if (turnId && steered.status === "accepted" && prompt.clearPendingPermissions)
          void requireSession(sessionId).questionnaires?.declineAll();
        if (turnId && steered.status === "accepted") result({ type: "steer", turnId });
        else result({ type: "failed", error: { message: "Pi cannot steer this message" } });
        return;
      }
      const { turnId } = await session.startTurn(content, { clientMessageId });
      result({ type: "turn", turnId });
    } catch (error) {
      result({ type: "failed", error: { message: toDiagnosticErrorMessage(error) } });
    }
  }

  /** Switch the session's model or thinking option, then report its config and persistence. */
  async function configure(request: Extract<ProviderInput, { type: "session.configure" }>) {
    const open = requireSession(request.sessionId);
    const { model, mode, thinkingOption, providerOptions, settings } = request.changes;
    if (mode) throw new Error("Pi has no modes");
    const profile = readProfileOptions({ ...settings, ...providerOptions });
    if (profile !== undefined) {
      const outcome = await actions.run({ sessionId: request.sessionId }, "subagent.switch", {
        profile,
      });
      if (!outcome.ok) throw new Error(outcome.error);
    }
    if (model !== undefined) await open.session.setModel(model);
    if (thinkingOption !== undefined) await open.session.setThinkingOption(thinkingOption);
    const runtime = await open.session.getRuntimeInfo();
    open.mapper.setConfig({
      model: runtime.model ?? undefined,
      thinkingOption: runtime.thinkingOptionId ?? undefined,
    });
    emit(open.mapper.configEvent());
    reportPersistence(request.sessionId, open);
  }

  async function closeSession(sessionId: string) {
    const open = sessions.get(sessionId);
    if (!open) return;
    sessions.delete(sessionId);
    open.stopDisplays();
    // Paseo closes the children with their parent: only stop following their files.
    open.subsessions?.close();
    open.stopProfiles();
    open.questionnaires?.stop();
    // The channel this session had: an open for the same id may start while Pi stops.
    const channel = channels.get(sessionId);
    open.unsubscribe();
    try {
      await open.session.close();
    } finally {
      if (channel) closeChannel(sessionId, channel);
    }
    emit({ type: "session.closed", sessionId });
  }

  /**
   * Whether Paseo may stop the session now: not before its Pi has sent its views, nor while it
   * owes anything (`stop-gate.ts`), nor while Pi has a turn, a dialog or queued work.
   */
  async function canStopRuntime(sessionId: string, open: OpenSession): Promise<boolean> {
    const source = views.isConnected(sessionId) ? "live" : "reported";
    if (stopGate.hold(sessionId, owedNow(sessionId), source)) return false;
    return open.session.canStopRuntime();
  }

  /** What the session owes: from its views while connected, else what its agent last reported. */
  function owedNow(sessionId: string) {
    if (views.isConnected(sessionId)) return owedIn(views.list({ sessionId })[0]?.views ?? []);
    const agentId = agentOf.get(sessionId);
    return agentId ? attention.owed(agentId) : owedIn([]);
  }

  function requireSession(sessionId: string): OpenSession {
    const open = sessions.get(sessionId);
    if (!open) throw new Error(`Unknown session: ${sessionId}`);
    return open;
  }

  /** Pi's saved sessions, newest first, as Paseo lists them to import. */
  async function listSessions(
    request: Extract<ProviderInput, { type: "sessions" }>,
  ): Promise<ProviderSessionSummary[]> {
    const query = request.query?.trim().toLowerCase();
    const found = await listPiImportableSessions({
      ...(request.cwd ? { cwd: request.cwd } : {}),
      ...(sessionDir ? { sessionDir } : {}),
      // A query filters after the listing, so it reads every candidate.
      limit: query ? Number.MAX_SAFE_INTEGER : (request.limit ?? 20),
    });
    return found
      .filter((session) =>
        query
          ? [session.title, session.firstPromptPreview, session.lastPromptPreview, session.cwd]
              .join("\n")
              .toLowerCase()
              .includes(query)
          : true,
      )
      .slice(0, request.limit ?? 20)
      .map((session) => ({
        persistence: {
          version: PERSISTENCE_VERSION,
          data: toJson({
            sessionId: session.sessionId,
            sessionFile: session.providerHandleId,
            cwd: session.cwd,
          } satisfies PiPersistenceData),
        },
        cwd: session.cwd,
        ...(session.title ? { title: session.title } : {}),
        ...(session.lastPromptPreview ? { description: session.lastPromptPreview } : {}),
        updatedAt: session.lastActivityAt.toISOString(),
      }));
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
      case "sessions":
        emit({
          type: "sessions",
          requestId: request.requestId,
          sessions: await listSessions(request),
        });
        return;
      case "session.open":
        opening.add(request.sessionId);
        try {
          await openSession(request);
        } finally {
          opening.delete(request.sessionId);
          // An open that failed, before or after Pi started, leaves no channel behind.
          if (!sessions.has(request.sessionId)) closeChannel(request.sessionId);
        }
        return;
      case "session.prompt":
        await prompt(request);
        return;
      case "session.interrupt":
        await requireSession(request.sessionId).session.interrupt();
        emit({ type: "request.completed", requestId: request.requestId });
        return;
      case "session.configure":
        await configure(request);
        emit({ type: "request.completed", requestId: request.requestId });
        return;
      case "session.permission": {
        const open = requireSession(request.sessionId);
        if (open.questionnaires?.respond(request.permissionId, request.response)) return;
        await open.session.respondToPermission(request.permissionId, request.response);
        return;
      }
      case "session.can_stop_runtime": {
        const open = sessions.get(request.sessionId);
        emit({
          type: "session.can_stop_runtime",
          requestId: request.requestId,
          sessionId: request.sessionId,
          canStop: open ? await canStopRuntime(request.sessionId, open) : true,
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
      // Every channel goes too, a still-starting session's included; its open's own clean-up
      // finds it gone.
      for (const sessionId of [...channels.keys()]) closeChannel(sessionId);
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

function launchContext(config: ProviderSessionConfig, channelEnv: Record<string, string> = {}) {
  return { env: { ...config.env, ...channelEnv }, ...(config.wrap ? { wrap: config.wrap } : {}) };
}

/** The internal extension's path, or null (with a warning) when it cannot be found. */
function findExtension(logger: Logger): string | null {
  const found = locatePiExtension();
  if (found.ok) return found.path;
  logger.warn(
    { reason: found.reason },
    "Personal Pi starts Pi without its internal extension: the plugin directory is unknown",
  );
  return null;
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
    models: catalog.models.map(toProviderModel),
    modes: catalog.modes,
    ...(defaultModel ? { defaultModel } : {}),
  };
}
