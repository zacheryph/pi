import { STOP_SUBAGENT, stopResult, type DetailOutcome, type StopResult } from "./model.js";

type RunAction = (input: {
  agentId: string;
  action: string;
  args: Record<string, unknown>;
}) => Promise<DetailOutcome>;

export interface StopTarget {
  agentId: string;
  id: string;
  runAction: RunAction | undefined;
}

export interface StopState {
  stopping: boolean;
  result: StopResult | null;
}

/** A row can survive a stopped subagent's next run. Its requests belong to one live interval. */
export function createStopControl(initial: StopTarget) {
  let target = initial;
  let generation = 0;
  let state: StopState = { stopping: false, result: null };
  const listeners = new Set<() => void>();
  const update = (next: StopState) => {
    state = next;
    for (const listener of listeners) listener();
  };

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setTarget(next: StopTarget) {
      const changed =
        target.agentId !== next.agentId ||
        target.id !== next.id ||
        !!target.runAction !== !!next.runAction;
      target = next;
      if (!changed) return;
      generation += 1;
      update({ stopping: false, result: null });
    },
    press() {
      const { agentId, id, runAction } = target;
      if (!runAction || state.stopping || state.result?.kind === "stopped") return;
      const request = generation;
      update({ stopping: true, result: null });
      // Catch synchronous runners too: a rejected request must release the button for retry.
      void Promise.resolve()
        .then(() => runAction({ agentId, action: STOP_SUBAGENT, args: { id } }))
        .catch((error: unknown): DetailOutcome => ({
          ok: false,
          code: "failed",
          error: error instanceof Error ? error.message : String(error),
        }))
        .then((outcome) => {
          if (request === generation) update({ stopping: false, result: stopResult(outcome) });
        });
    },
  };
}
