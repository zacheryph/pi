import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { expect, it } from "vitest";
import { dispatchAction, listActions, type ActionBus } from "#surface";
import { STOP_ACTION } from "#src/handlers/stop-action";
import { delegate, gated, startParent, untilAnnounced } from "#test/characterization/harness";

it("stops a running subagent through the subagent.stop action, once", async () => {
  let bus: ActionBus | undefined;
  const h = await startParent({ extensions: [(pi) => void (bus = pi.events)] });
  expect(listActions(bus!).map((action) => action.id)).toContain(STOP_ACTION);

  const child = gated(fauxAssistantMessage("Never sent."));
  h.script({
    parent: [delegate("Work"), fauxAssistantMessage("Started."), fauxAssistantMessage("Noted.")],
    child: [child.step],
  });
  await h.session.prompt("Delegate work");
  await child.started;
  const [id] = h.agentIds();

  expect(await dispatchAction(bus!, STOP_ACTION, { id })).toEqual({ id, stopped: true });
  await untilAnnounced(h);
  await h.session.waitForIdle();
  // The spawner hears the stop, and the record keeps it.
  expect(h.savedRecord(id!)).toMatchObject({ status: "idle", outcome: "stopped" });
  // A subagent that is done has nothing left to stop.
  expect(await dispatchAction(bus!, STOP_ACTION, { id })).toEqual({ id, stopped: false });
}, 30_000);

it("refuses an id this session has no subagent for, and arguments without one", async () => {
  let bus: ActionBus | undefined;
  await startParent({ extensions: [(pi) => void (bus = pi.events)] });
  await expect(dispatchAction(bus!, STOP_ACTION, { id: "nope" })).rejects.toThrow(
    "No subagent nope in this session.",
  );
  await expect(dispatchAction(bus!, STOP_ACTION, {})).rejects.toThrow("expected { id }");
});
