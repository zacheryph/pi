import { describe, expect, it, vi } from "vitest";

import type { DetailOutcome } from "./model.js";
import { createStopControl } from "./stop.js";

const stopped: DetailOutcome = { ok: true, result: { id: "a1", stopped: true } };

describe("a subagent row's Stop control", () => {
  it("stops once, then enables Stop when the same row starts another run", async () => {
    const runAction = vi.fn(async () => stopped);
    const target = { agentId: "parent", id: "a1", runAction };
    const control = createStopControl(target);
    const changed = vi.fn();
    const unsubscribe = control.subscribe(changed);
    control.press();
    control.press();
    await vi.waitFor(() => expect(control.getSnapshot().result).toEqual({ kind: "stopped" }));
    expect(runAction).toHaveBeenCalledExactlyOnceWith({
      agentId: "parent",
      action: "subagent.stop",
      args: { id: "a1" },
    });
    // An unchanged view update keeps the acknowledgement until the row stops being live.
    control.setTarget(target);
    control.press();
    expect(runAction).toHaveBeenCalledTimes(1);
    control.setTarget({ ...target, runAction: undefined });
    expect(control.getSnapshot()).toEqual({ stopping: false, result: null });
    control.setTarget(target);
    control.press();
    await vi.waitFor(() => expect(runAction).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(control.getSnapshot().result).toEqual({ kind: "stopped" }));
    expect(changed).toHaveBeenCalled();
    unsubscribe();
    changed.mockClear();
    control.setTarget({ ...target, runAction: undefined });
    expect(changed).not.toHaveBeenCalled();
  });

  it.each(["run", "agent", "subagent"])(
    "ignores an earlier response after the row changes its %s",
    async (change) => {
      let finish!: (result: DetailOutcome) => void;
      const runAction = vi.fn(() => new Promise<DetailOutcome>((resolve) => (finish = resolve)));
      const target = { agentId: "parent", id: "a1", runAction };
      const control = createStopControl(target);
      control.press();
      await vi.waitFor(() => expect(runAction).toHaveBeenCalledTimes(1));
      if (change === "run") {
        control.setTarget({ ...target, runAction: undefined });
        control.setTarget(target);
      } else {
        control.setTarget({
          ...target,
          ...(change === "agent" ? { agentId: "another-parent" } : { id: "a2" }),
        });
      }
      finish(stopped);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(control.getSnapshot()).toEqual({ stopping: false, result: null });
      control.press();
      await vi.waitFor(() => expect(runAction).toHaveBeenCalledTimes(2));
      expect(control.getSnapshot().stopping).toBe(true);
      finish(stopped);
      await vi.waitFor(() => expect(control.getSnapshot().result).toEqual({ kind: "stopped" }));
    },
  );

  it("releases a failed request for retry and uses the newest action runner", async () => {
    const runAction = vi.fn(() => {
      throw new Error("Connection failed");
    });
    const target = { agentId: "parent", id: "a1", runAction };
    const control = createStopControl(target);
    control.press();
    await vi.waitFor(() =>
      expect(control.getSnapshot()).toEqual({
        stopping: false,
        result: { kind: "error", text: "Pi couldn't stop the subagent: Connection failed" },
      }),
    );
    const retry = vi.fn(async () => stopped);
    control.setTarget({ ...target, runAction: retry });
    control.press();
    await vi.waitFor(() => expect(control.getSnapshot().result).toEqual({ kind: "stopped" }));
    expect(retry).toHaveBeenCalledOnce();
    expect(runAction).toHaveBeenCalledOnce();
  });
});
