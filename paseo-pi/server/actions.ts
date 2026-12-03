/**
 * Requests from Paseo's clients to a session's Pi, through the session's channel: the plugin's
 * RPC `actions.run` and `forms.answer` (contracts in `shared/actions-rpc.ts`) become `action`
 * and `form.answer` messages, which the internal extension runs on Pi's bus (`pi/actions.ts`)
 * and answers with `action.result`.
 *
 * One router serves the whole plugin process, as the view store does: the provider's sessions
 * register their channels with it, and the RPC handlers send through it. Each request gets an
 * id of its own and waits for the result with that id, at most `timeoutMs`. A request fails
 * as `lost` when the connection it went to ends, or a successor replaces it, before it is
 * answered; nothing is ever sent twice.
 *
 * The router also keeps who answers forms: each `forms.watch` subscriber is a Paseo client that
 * shows a session's questionnaires and answers them. While at least one watches a session, the
 * router tells its extension `forms { answer: true }`, so pi-ask hands questionnaires to Paseo;
 * when the last one leaves, `forms { answer: false }`, and pi-ask asks through Pi's dialogs,
 * which Paseo shows as permission requests. A new connection hears where things stand at once.
 */
import { randomUUID } from "node:crypto";

import type { PluginServerContext } from "@getpaseo/plugin/server";

import {
  actionsRun,
  formsAnswer,
  formsWatch,
  type ActionFailureCode,
  type ActionOutcome,
  type FormsEvent,
} from "../shared/actions-rpc.js";
import type {
  ActionResultMessage,
  ChannelView,
  ExtensionMessage,
  JsonValue,
  ProviderMessage,
} from "../shared/channel-protocol.js";
import type { Logger } from "./logger.js";
import type { Reopen } from "./reopen.js";
import { whenConnected, type ViewFilter, type ViewStore } from "./views.js";

/** How long a request waits for Pi's answer by default. */
export const ACTION_TIMEOUT_MS = 30_000;
/** How long a request for a stopped agent waits, once Paseo reopened it, for its Pi to connect. */
export const REOPEN_TIMEOUT_MS = 60_000;

/** Which session a request is for. */
export interface ActionTarget {
  agentId?: string;
  sessionId?: string;
}

/** The timer functions the router uses; tests pass fakes. Defaults to the global ones, unref'd. */
export interface ActionTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const globalTimers: ActionTimers = {
  setTimeout(callback, ms) {
    const handle = setTimeout(callback, ms);
    // A waiting request never keeps the plugin running on its own.
    handle.unref();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface ActionRouter {
  /**
   * Start routing a session's requests through `send`, which writes to the session's current
   * connection and returns false when it has none. Opening an id again replaces it.
   */
  open(
    sessionId: string,
    agentId: string | null,
    send: (message: ProviderMessage) => boolean,
  ): void;
  /** A new connection took the session's channel: requests sent to an earlier one are lost. */
  connected(sessionId: string): void;
  /** A message from the session's current connection: settles the request it answers. */
  message(sessionId: string, message: ExtensionMessage): void;
  /** The session's current connection ended: its requests are lost. */
  ended(sessionId: string): void;
  /** Forget the session: its requests are lost and later ones find it not running. */
  close(sessionId: string): void;
  /** Run a pi-surface action in the session's Pi. */
  run(target: ActionTarget, action: string, args?: JsonValue): Promise<ActionOutcome>;
  /** Answer one of the session's open questionnaires, or decline it (`null`). */
  answer(target: ActionTarget, questionnaireId: string, answer: JsonValue): Promise<ActionOutcome>;
  /**
   * A client that answers the forms of the sessions `filter` selects (every one by default) is
   * watching, until the returned function is called.
   */
  answerForms(filter: ViewFilter): () => void;
  /** Whether a client that answers forms watches the session now. */
  answersForms(sessionId: string): boolean;
}

const failure = (code: ActionFailureCode, error: string): ActionOutcome => ({
  ok: false,
  code,
  error,
});

const named = (target: ActionTarget) =>
  target.agentId !== undefined ? `Agent ${target.agentId}` : `Session ${target.sessionId}`;

const matches = (filter: ViewFilter, sessionId: string, agentId: string | null) =>
  (filter.sessionId === undefined || filter.sessionId === sessionId) &&
  (filter.agentId === undefined || filter.agentId === agentId);

export function createActionRouter(
  options: { timeoutMs?: number; timers?: ActionTimers; logger?: Logger } = {},
): ActionRouter {
  const timeoutMs = options.timeoutMs ?? ACTION_TIMEOUT_MS;
  const timers = options.timers ?? globalTimers;
  const { logger } = options;
  const sessions = new Map<
    string,
    {
      agentId: string | null;
      send: (message: ProviderMessage) => boolean;
      /** What the current connection was last told about forms; undefined: nothing yet. */
      forms?: boolean;
    }
  >();
  /** The clients that answer forms, each with the sessions it watches. */
  const answerers = new Set<{ filter: ViewFilter }>();
  const answering = (sessionId: string, agentId: string | null) =>
    [...answerers].some(({ filter }) => matches(filter, sessionId, agentId));
  /** Tell the session's connection whether forms go to Paseo, when that changed. */
  const syncForms = (sessionId: string) => {
    const session = sessions.get(sessionId);
    if (!session) return;
    const answer = answering(sessionId, session.agentId);
    if (session.forms === answer) return;
    let sent = false;
    try {
      sent = session.send({ type: "forms", answer });
    } catch {
      sent = false;
    }
    // Not connected: the next connection hears it as it connects.
    session.forms = sent ? answer : undefined;
  };
  const pending = new Map<
    string,
    { sessionId: string; settle: (outcome: ActionOutcome) => void; timer: unknown }
  >();

  /** The session a target names: the latest opened that matches it. */
  const find = (target: ActionTarget): string | undefined => {
    let found: string | undefined;
    for (const [sessionId, session] of sessions) {
      if (target.sessionId !== undefined && target.sessionId !== sessionId) continue;
      if (target.agentId !== undefined && target.agentId !== session.agentId) continue;
      found = sessionId;
    }
    return found;
  };

  const loseAll = (sessionId: string, error: string) => {
    for (const [requestId, request] of [...pending]) {
      if (request.sessionId !== sessionId) continue;
      pending.delete(requestId);
      timers.clearTimeout(request.timer);
      request.settle(failure("lost", error));
    }
  };

  const request = (
    target: ActionTarget,
    what: string,
    build: (requestId: string) => ProviderMessage,
  ): Promise<ActionOutcome> => {
    const sessionId = find(target);
    const session = sessionId === undefined ? undefined : sessions.get(sessionId);
    if (sessionId === undefined || !session) {
      const other = target.sessionId === undefined ? undefined : sessions.get(target.sessionId);
      const owner = other?.agentId === null ? "no agent's" : `agent ${other?.agentId}'s`;
      return Promise.resolve(
        failure(
          "not-running",
          other && target.agentId !== undefined
            ? `Session ${target.sessionId} is not agent ${target.agentId}'s: it is ${owner}.`
            : `${named(target)} has no running Personal Pi session.`,
        ),
      );
    }
    const requestId = randomUUID();
    return new Promise<ActionOutcome>((resolve) => {
      const timer = timers.setTimeout(() => {
        if (!pending.delete(requestId)) return;
        logger?.warn({ sessionId, requestId, what }, "Pi channel: a request timed out");
        resolve(
          failure(
            "timeout",
            `Pi did not answer ${what} within ${Math.round(timeoutMs / 1000)} s; it may still have run.`,
          ),
        );
      }, timeoutMs);
      pending.set(requestId, { sessionId, settle: resolve, timer });
      let sent = false;
      try {
        sent = session.send(build(requestId));
      } catch {
        sent = false;
      }
      if (sent) return;
      pending.delete(requestId);
      timers.clearTimeout(timer);
      resolve(
        failure(
          "unavailable",
          `${named(target)}'s Pi is not connected to Personal Pi now; try again once it has started.`,
        ),
      );
    });
  };

  const settle = (sessionId: string, message: ActionResultMessage) => {
    const waiting = pending.get(message.requestId);
    // An answer to nothing, or to another session's request: a stale or confused copy.
    if (!waiting || waiting.sessionId !== sessionId) return;
    pending.delete(message.requestId);
    timers.clearTimeout(waiting.timer);
    waiting.settle(
      message.ok
        ? { ok: true, ...(message.result === undefined ? {} : { result: message.result }) }
        : failure("failed", message.error),
    );
  };

  return {
    open(sessionId, agentId, send) {
      if (sessions.has(sessionId)) loseAll(sessionId, "The session was opened again.");
      // Re-inserted, so the latest opened session of an agent is the one it names.
      sessions.delete(sessionId);
      sessions.set(sessionId, { agentId, send });
    },
    connected(sessionId) {
      loseAll(sessionId, "Pi reloaded before it answered; the action may have run.");
      const session = sessions.get(sessionId);
      if (!session) return;
      // A new copy of the extension: tell it where forms go, whatever its predecessor heard.
      session.forms = undefined;
      syncForms(sessionId);
    },
    message(sessionId, message) {
      if (message.type === "action.result") settle(sessionId, message);
    },
    ended(sessionId) {
      loseAll(sessionId, "The connection to Pi ended before it answered; the action may have run.");
      const session = sessions.get(sessionId);
      if (session) session.forms = undefined;
    },
    close(sessionId) {
      if (!sessions.delete(sessionId)) return;
      loseAll(sessionId, "The session closed before Pi answered; the action may have run.");
    },
    run: (target, action, args) =>
      request(target, `"${action}"`, (requestId) => ({
        type: "action",
        requestId,
        action,
        ...(args === undefined ? {} : { args }),
      })),
    answer: (target, questionnaireId, answer) =>
      request(target, `the answer to "${questionnaireId}"`, (requestId) => ({
        type: "form.answer",
        requestId,
        questionnaireId,
        answer,
      })),
    answerForms(filter) {
      const answerer = { filter: { ...filter } };
      answerers.add(answerer);
      for (const sessionId of sessions.keys()) syncForms(sessionId);
      return () => {
        if (!answerers.delete(answerer)) return;
        for (const sessionId of sessions.keys()) syncForms(sessionId);
      };
    },
    answersForms(sessionId) {
      const session = sessions.get(sessionId);
      return session ? answering(sessionId, session.agentId) : false;
    },
  };
}

/** The part of the plugin's server context that serves RPC. */
export type ActionsRpcServer = Pick<PluginServerContext, "handle">;

/** A session's open questionnaires, from its views of kind `form`, and the form views that failed. */
export function formsOf(views: readonly ChannelView[]): {
  questionnaires: JsonValue[];
  errors: Array<{ id: string; error: string }>;
} {
  const questionnaires: JsonValue[] = [];
  const errors: Array<{ id: string; error: string }> = [];
  for (const view of views) {
    if (view.kind !== "form") continue;
    if (view.error !== undefined) {
      errors.push({ id: view.id, error: view.error });
      continue;
    }
    const model = view.model;
    if (model === null || typeof model !== "object" || Array.isArray(model)) continue;
    if (Array.isArray(model.questionnaires)) questionnaires.push(...model.questionnaires);
  }
  return { questionnaires, errors };
}

/**
 * Serve `actions.run`, `forms.answer` and `forms.watch` through the router. `forms.watch` reads
 * the sessions' questionnaires from the view store and makes its subscriber their answerer.
 *
 * With `reopen`, a request that names a stopped agent (by `agentId` alone: a session id names
 * one open, which cannot come back) reopens it, waits for its Pi to connect, at most
 * `reopenTimeoutMs`, and is then sent once more.
 */
export function serveActions(
  server: ActionsRpcServer,
  router: ActionRouter,
  store: ViewStore,
  logger?: Logger,
  options: { reopen?: Reopen; reopenTimeoutMs?: number } = {},
): void {
  const { reopen } = options;
  const reopenTimeoutMs = options.reopenTimeoutMs ?? REOPEN_TIMEOUT_MS;
  const send = async (
    target: ActionTarget,
    paseo: Parameters<Reopen>[1],
    request: () => Promise<ActionOutcome>,
  ): Promise<ActionOutcome> => {
    const first = await request();
    const { agentId } = target;
    if (
      first.ok ||
      first.code !== "not-running" ||
      !reopen ||
      agentId === undefined ||
      target.sessionId !== undefined
    )
      return first;
    logger?.info({ agentId }, "Personal Pi reopens a stopped agent to run a request");
    const reopened = await reopen(agentId, paseo).catch((error: unknown) => ({
      ok: false as const,
      error: error instanceof Error ? error.message : String(error),
    }));
    if (!reopened.ok)
      return failure("not-running", `${first.error} It could not be reopened: ${reopened.error}`);
    if (!(await whenConnected(store, agentId, reopenTimeoutMs)))
      return failure(
        "unavailable",
        `Agent ${agentId} was reopened, but its Pi did not connect within ${Math.round(reopenTimeoutMs / 1000)} s; try again.`,
      );
    return request();
  };
  server.handle(actionsRun, ({ agentId, sessionId, action, args }, { paseo }) =>
    send({ agentId, sessionId }, paseo, () =>
      router.run({ agentId, sessionId }, action, args as JsonValue | undefined),
    ),
  );
  server.handle(formsAnswer, (input, { paseo }) => {
    const target = { agentId: input.agentId, sessionId: input.sessionId };
    return send(target, paseo, () =>
      router.answer(
        target,
        input.questionnaireId,
        "answer" in input ? (input.answer as unknown as JsonValue) : null,
      ),
    );
  });
  server.handle(formsWatch, (input, { push, signal }) => {
    if (signal.aborted) return;
    const filter: ViewFilter = {
      ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    };
    /** What this subscriber last heard of each session, so it hears only changes. */
    const heard = new Map<string, string>();
    const send = (event: FormsEvent) => {
      // An event pushed after the subscriber left is dropped; nothing to report.
      push(event).catch(() => undefined);
    };
    const report = (sessionId: string, agentId: string | null) => {
      const views = store.list({ sessionId })[0]?.views ?? [];
      const { questionnaires, errors } = formsOf(views);
      const event: FormsEvent = {
        type: "forms",
        sessionId,
        agentId,
        questionnaires,
        ...(errors.length ? { errors } : {}),
      };
      const key = JSON.stringify(event);
      if (heard.get(sessionId) === key) return;
      heard.set(sessionId, key);
      // A form the subscriber cannot see leaves its questionnaires unanswered: say so.
      for (const { id, error } of errors)
        logger?.warn({ sessionId, id, error }, "Pi channel: a form cannot be shown");
      send(event);
    };
    const offViews = store.watch(filter, (event) => {
      if (event.type === "closed") {
        heard.delete(event.sessionId);
        send({ type: "closed", sessionId: event.sessionId, agentId: event.agentId });
        return;
      }
      report(event.sessionId, event.agentId);
    });
    const offAnswers = router.answerForms(filter);
    signal.addEventListener(
      "abort",
      () => {
        offViews();
        offAnswers();
      },
      { once: true },
    );
  });
}
