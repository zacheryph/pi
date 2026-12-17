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
 *   session's views while it is connected, else from what its agent last reported.
 * - **An earlier report holds only for a while.** Between connections (Pi reloading, a reopen
 *   whose Pi has not connected yet) what the agent last reported stands in for the views, but
 *   only for `REPORTED_HOLD_MS` after the last connection ended, or after the open when none has
 *   begun. A Pi that never connects again would otherwise keep a reopened runtime forever.
 *   Letting it stop loses nothing: what it owes stays in the agent's metadata.
 *
 * The gate logs each change of what holds a session once, not every probe.
 */
import type { Owed } from "../shared/attention.js";
import type { Logger } from "./logger.js";

/** How long after an open a session waits for its extension's first views at most. */
export const FIRST_VIEWS_TIMEOUT_MS = 60_000;
/** How long after a connection ends, or the session opens, an earlier report still holds it. */
export const REPORTED_HOLD_MS = 60_000;

/** Where what a session owes was read from: its connected views, or its agent's last report. */
export type OwedSource = "live" | "reported";

/** Why a session may not stop now, or `null` when the gate lets it. */
export type StopHold = "first-views" | "owed" | null;

export interface StopGate {
  /** A session opened; `expectViews` when Pi starts with the extension, which sends views. */
  open(sessionId: string, expectViews: boolean): void;
  /** The session's extension sent its views: the first ends the wait. */
  views(sessionId: string): void;
  /** The session's connection ended: its last report holds it for `REPORTED_HOLD_MS` from now. */
  disconnected(sessionId: string): void;
  /** Forget the session. */
  close(sessionId: string): void;
  /** What holds the session now, given what it owes and where that was read from. */
  hold(sessionId: string, owed: Owed, source?: OwedSource): StopHold;
}

export function createStopGate(
  options: {
    timeoutMs?: number;
    reportedHoldMs?: number;
    now?: () => number;
    logger?: Logger;
  } = {},
): StopGate {
  const timeoutMs = options.timeoutMs ?? FIRST_VIEWS_TIMEOUT_MS;
  const reportedHoldMs = options.reportedHoldMs ?? REPORTED_HOLD_MS;
  const now = options.now ?? Date.now;
  const { logger } = options;
  const sessions = new Map<
    string,
    {
      openedAt: number;
      waiting: boolean;
      gaveUp: boolean;
      last: StopHold | undefined;
      /** When the last report started standing in for the views: the open, or a connection's end. */
      unheardSince: number;
      /** The last report's hold ran out, and the log said so. */
      reportExpired: boolean;
    }
  >();

  return {
    open(sessionId, expectViews) {
      const at = now();
      sessions.set(sessionId, {
        openedAt: at,
        waiting: expectViews,
        gaveUp: false,
        last: undefined,
        unheardSince: at,
        reportExpired: false,
      });
    },
    views(sessionId) {
      const session = sessions.get(sessionId);
      if (session) session.waiting = false;
    },
    disconnected(sessionId) {
      const session = sessions.get(sessionId);
      if (!session) return;
      session.unheardSince = now();
      session.reportExpired = false;
    },
    close(sessionId) {
      sessions.delete(sessionId);
    },
    hold(sessionId, owed, source = "live") {
      const session = sessions.get(sessionId);
      if (!session) return null;
      let hold: StopHold = null;
      if (session.waiting && !session.gaveUp) {
        if (now() - session.openedAt < timeoutMs) hold = "first-views";
        else {
          session.gaveUp = true;
          logger?.warn(
            { sessionId, waitedMs: timeoutMs },
            "Personal Pi heard no views from the session's Pi in time: it may stop before it says what it owes",
          );
        }
      }
      let owes = owed.blocking > 0 || owed.owed > 0;
      if (owes && source === "reported" && now() - session.unheardSince >= reportedHoldMs) {
        owes = false;
        if (!session.reportExpired) {
          session.reportExpired = true;
          logger?.warn(
            { sessionId, waitedMs: reportedHoldMs },
            "Personal Pi heard nothing from the session's Pi in time: what it last reported no longer holds it",
          );
        }
      }
      if (!hold && owes) hold = "owed";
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
