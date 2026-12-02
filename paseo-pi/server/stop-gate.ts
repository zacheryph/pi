/**
 * Whether Paseo may stop a session's runtime, beside what Pi itself says (a turn, a dialog,
 * queued work: `PiRpcAgentSession.canStopRuntime`).
 *
 * - **Until the first views.** A session that just opened has said nothing about what it owes:
 *   its extension sends every view, attention included, once it connects. Until that first
 *   `views` message, every stop probe is answered no. A Pi whose extension never connects (the
 *   extension cannot be found, Pi failed to load it) would then never stop, so the hold lasts
 *   at most `FIRST_VIEWS_TIMEOUT_MS` from the open, and the plugin logs when it gives up.
 * - **While something is owed.** A blocking row (an open questionnaire, a dialog) or an owed
 *   item in any attention view (`shared/attention.ts`) holds the session, read from the
 *   session's views while it is connected, else from what was saved for its agent.
 *
 * The gate logs each change of what holds a session once, not every probe.
 */
import type { Owed } from "../shared/attention.js";
import type { Logger } from "./logger.js";

/** How long after an open a session waits for its extension's first views at most. */
export const FIRST_VIEWS_TIMEOUT_MS = 60_000;

/** Why a session may not stop now, or `null` when the gate lets it. */
export type StopHold = "first-views" | "owed" | null;

export interface StopGate {
  /** A session opened; `expectViews` when Pi starts with the extension, which sends views. */
  open(sessionId: string, expectViews: boolean): void;
  /** The session's extension sent its views: the first ends the wait. */
  views(sessionId: string): void;
  /** Forget the session. */
  close(sessionId: string): void;
  /** What holds the session now, given what it owes. */
  hold(sessionId: string, owed: Owed): StopHold;
}

export function createStopGate(
  options: { timeoutMs?: number; now?: () => number; logger?: Logger } = {},
): StopGate {
  const timeoutMs = options.timeoutMs ?? FIRST_VIEWS_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const { logger } = options;
  const sessions = new Map<
    string,
    { openedAt: number; waiting: boolean; gaveUp: boolean; last: StopHold | undefined }
  >();

  return {
    open(sessionId, expectViews) {
      sessions.set(sessionId, {
        openedAt: now(),
        waiting: expectViews,
        gaveUp: false,
        last: undefined,
      });
    },
    views(sessionId) {
      const session = sessions.get(sessionId);
      if (session) session.waiting = false;
    },
    close(sessionId) {
      sessions.delete(sessionId);
    },
    hold(sessionId, owed) {
      const session = sessions.get(sessionId);
      if (!session) return null;
      let hold: StopHold = null;
      if (session.waiting && !session.gaveUp) {
        if (now() - session.openedAt < timeoutMs) hold = "first-views";
        else {
          session.gaveUp = true;
          logger?.warn(
            { sessionId, waitedMs: timeoutMs },
            "Personal Pi heard no views from the session's Pi in time: it may stop with nothing saved",
          );
        }
      }
      if (!hold && (owed.blocking > 0 || owed.owed > 0)) hold = "owed";
      if (hold !== session.last) {
        const held = session.last !== undefined && session.last !== null;
        session.last = hold;
        if (hold === "first-views")
          logger?.info({ sessionId }, "Personal Pi keeps the session until its Pi sends its views");
        else if (hold === "owed")
          logger?.info({ sessionId, ...owed }, "Personal Pi keeps the session: something is owed");
        else if (held)
          logger?.info({ sessionId }, "Personal Pi lets the session stop: nothing is owed");
      }
      return hold;
    },
  };
}
