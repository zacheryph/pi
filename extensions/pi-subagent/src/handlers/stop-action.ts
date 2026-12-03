/**
 * `subagent.stop` `{ id }`: stop one of this session's subagents, for a host with a Stop control
 * of its own (Paseo's Pi panel). It stops the agent as the manager's `abort` does: a running
 * agent is aborted, a queued one never starts and one idle on open work stops waiting; each ends
 * with the outcome `stopped`, which reaches its spawner. One that is done stays as it is.
 * Answers `{ id, stopped }`, `stopped` false when there was nothing left to stop.
 */
import type { ActionDefinition, JsonValue } from "#surface";

export const STOP_ACTION = "subagent.stop";

/** What the action needs of the manager. */
export type StopActionDeps = {
  getRecord(id: string): unknown;
  abort(id: string): boolean;
};

function readStopArgs(args: JsonValue | undefined): { id: string } {
  const { id } = (args ?? {}) as Record<string, unknown>;
  if (typeof id !== "string" || !id.trim()) throw new Error("expected { id }");
  return { id: id.trim() };
}

export function stopAction(manager: StopActionDeps): ActionDefinition<{ id: string }> {
  return {
    id: STOP_ACTION,
    title: "Stop a subagent",
    parse: readStopArgs,
    handler: ({ id }) => {
      if (!manager.getRecord(id)) throw new Error(`No subagent ${id} in this session.`);
      return { id, stopped: manager.abort(id) };
    },
  };
}
