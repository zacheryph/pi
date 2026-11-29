/**
 * Which of this session's subagents have a run under way, read from pi-subagent's events on the
 * session's bus. A worktree is busy while an agent bound to it is running: retiring it then would
 * pull the directory out from under that run.
 *
 * A run is under way from the moment it is asked for until the agent reports its outcome:
 *
 *  - in: `subagent:created` (a first run, before it has a slot), `subagent:queued` (a later run
 *    waiting for one), `subagent:started` (a first run began), `subagent:resuming` (a later run
 *    began: a `subagent_send` to an idle agent, a relaunch, a wake), and
 *    `subagent:session:created` (a run, or a restore after a reload, opened a session).
 *  - out: `subagent:completed` / `subagent:failed` (a first run reported), `subagent:resumed`
 *    (a later run reported, whatever its status), and `subagent:session:disposed` when the
 *    session that goes is the one the current run opened, or goes with the spawning session
 *    (`kept`, which tells no `onEnd` listener: the run did not end, its session shut down).
 *
 * `subagent_send` to an agent whose session is still live resumes it without a new session, so
 * `subagent:session:created` alone would miss that run: `subagent:resuming` is the one event
 * every later run emits. A run that ends with its agent idle on open work (`subagent:waiting`)
 * has not reported, so the agent stays running until that work is done and it does.
 *
 * Kept in the factory's closure, never persisted: after a reload the agents are new sessions, and
 * pi-subagent announces each one it reopens (during its own `session_start`, which runs before
 * pi-git's in the bundle, so the set is emptied at `session_shutdown`, not at the next start).
 */

/** The events that mean a run was asked for or began; each carries the agent's `id`. */
export const RUN_STARTS = [
  "subagent:created",
  "subagent:queued",
  "subagent:started",
  "subagent:resuming",
] as const;
/** The events that report a run's outcome; each carries the agent's `id`. */
export const RUN_ENDS = ["subagent:completed", "subagent:failed", "subagent:resumed"] as const;
/** A run opened a child session: carries `agentId` and `sessionId`. */
export const RUN_SESSION_CREATED = "subagent:session:created";
/** A child session went away: carries `agentId`, `sessionId` and `kept`. */
export const RUN_SESSION_DISPOSED = "subagent:session:disposed";

export interface RunningAgents {
  /** A run was asked for or began. */
  start(agentId: string): void;
  /** The current run opened this session: a first run, a cold resume, or a restore. */
  opened(agentId: string, sessionId: string): void;
  /**
   * A session went away. Ends the agent's run when it is the session that run opened. One that
   * went with the spawning session (`kept`) drops the agent without telling a listener, as
   * `reset` does: the run did not end, its session is shutting down. An older session finishing
   * its teardown while a new run reopens the transcript ends nothing.
   */
  disposed(agentId: string, sessionId: string, kept: boolean): void;
  /** The run reported its outcome. */
  end(agentId: string): void;
  /** Forget every run, telling no listener: the spawning session is going away. */
  reset(): void;
  isRunning(agentId: string): boolean;
  /** Those of `agentIds` that are running, in their order, without repeats. */
  running(agentIds: Iterable<string>): string[];
  /** Called with an agent's id each time its run ends, not when a shutdown drops it. */
  onEnd(listener: (agentId: string) => void): () => void;
}

export function runningAgents(): RunningAgents {
  /** Agent id → the session its current run opened, once it has opened one. */
  const runs = new Map<string, string | undefined>();
  const listeners = new Set<(agentId: string) => void>();

  const end = (agentId: string) => {
    if (!runs.delete(agentId)) return;
    for (const listener of listeners) listener(agentId);
  };

  return {
    start(agentId) {
      runs.set(agentId, undefined);
    },
    opened(agentId, sessionId) {
      runs.set(agentId, sessionId);
    },
    disposed(agentId, sessionId, kept) {
      if (kept) runs.delete(agentId);
      else if (runs.get(agentId) === sessionId) end(agentId);
    },
    end,
    reset() {
      runs.clear();
    },
    isRunning: (agentId) => runs.has(agentId),
    running: (agentIds) => [...new Set(agentIds)].filter((agentId) => runs.has(agentId)),
    onEnd(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The subset of `pi.events` this module reads. */
export interface RunEvents {
  on(channel: string, handler: (data: unknown) => void): unknown;
}

const field = (data: unknown, key: string): string | undefined => {
  const value = data && typeof data === "object" ? (data as Record<string, unknown>)[key] : null;
  return typeof value === "string" && value ? value : undefined;
};

/** Feed `running` from pi-subagent's events on `events`, the spawning session's bus. */
export function listenForRuns(events: RunEvents, running: RunningAgents): void {
  for (const channel of RUN_STARTS) {
    events.on(channel, (data) => {
      const agentId = field(data, "id");
      if (agentId) running.start(agentId);
    });
  }
  for (const channel of RUN_ENDS) {
    events.on(channel, (data) => {
      const agentId = field(data, "id");
      if (agentId) running.end(agentId);
    });
  }
  events.on(RUN_SESSION_CREATED, (data) => {
    const agentId = field(data, "agentId");
    const sessionId = field(data, "sessionId");
    if (agentId && sessionId) running.opened(agentId, sessionId);
  });
  events.on(RUN_SESSION_DISPOSED, (data) => {
    const agentId = field(data, "agentId");
    const sessionId = field(data, "sessionId");
    const kept = (data as { kept?: unknown } | undefined)?.kept === true;
    if (agentId && sessionId) running.disposed(agentId, sessionId, kept);
  });
}
