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
 */
import { randomUUID } from "node:crypto";

import type { PluginServerContext } from "@getpaseo/plugin/server";

import {
  actionsRun,
  formsAnswer,
  type ActionFailureCode,
  type ActionOutcome,
} from "../shared/actions-rpc.js";
import type {
  ActionResultMessage,
  ExtensionMessage,
  JsonValue,
  ProviderMessage,
} from "../shared/channel-protocol.js";
import type { Logger } from "./logger.js";

/** How long a request waits for Pi's answer by default. */
export const ACTION_TIMEOUT_MS = 30_000;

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
}

const failure = (code: ActionFailureCode, error: string): ActionOutcome => ({
  ok: false,
  code,
  error,
});

const named = (target: ActionTarget) =>
  target.agentId !== undefined ? `Agent ${target.agentId}` : `Session ${target.sessionId}`;

export function createActionRouter(
  options: { timeoutMs?: number; timers?: ActionTimers; logger?: Logger } = {},
): ActionRouter {
  const timeoutMs = options.timeoutMs ?? ACTION_TIMEOUT_MS;
  const timers = options.timers ?? globalTimers;
  const { logger } = options;
  const sessions = new Map<
    string,
    { agentId: string | null; send: (message: ProviderMessage) => boolean }
  >();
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
    if (sessionId === undefined || !session)
      return Promise.resolve(
        failure("not-running", `${named(target)} has no running Personal Pi session.`),
      );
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
    },
    message(sessionId, message) {
      if (message.type === "action.result") settle(sessionId, message);
    },
    ended(sessionId) {
      loseAll(sessionId, "The connection to Pi ended before it answered; the action may have run.");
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
  };
}

/** The part of the plugin's server context that serves RPC. */
export type ActionsRpcServer = Pick<PluginServerContext, "handle">;

/** Serve `actions.run` and `forms.answer` through the router. */
export function serveActions(server: ActionsRpcServer, router: ActionRouter): void {
  server.handle(actionsRun, ({ agentId, sessionId, action, args }) =>
    router.run({ agentId, sessionId }, action, args as JsonValue | undefined),
  );
  server.handle(formsAnswer, (input) =>
    router.answer(
      { agentId: input.agentId, sessionId: input.sessionId },
      input.questionnaireId,
      "answer" in input ? (input.answer as unknown as JsonValue) : null,
    ),
  );
}
