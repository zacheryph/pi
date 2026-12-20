/**
 * Agent models bootstrap a profile; Paseo's separate Profile control owns it afterwards.
 * The public API exposes the actual route on assistant messages, not before dispatch.
 * Wait for final idle (including retries, tools and queued work), never change mid-run.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export type HandoffPiApi = Pick<
  ExtensionAPI,
  "on" | "setModel" | "getThinkingLevel" | "setThinkingLevel"
>;

export function handoffAgentModel(
  pi: HandoffPiApi,
  ownsSession: () => boolean,
  warn: (message: string) => void,
): void {
  let selected: { provider: string; id: string } | undefined;
  let answer: { provider: string; model: string } | undefined;

  pi.on("before_agent_start", (_event, ctx) => {
    selected =
      ownsSession() && ctx.model?.provider === "agent" && ctx.model.api === "pi-virtual"
        ? { provider: ctx.model.provider, id: ctx.model.id }
        : undefined;
    answer = undefined;
  });
  pi.on("message_end", (event) => {
    if (!selected || event.message.role !== "assistant") return;
    // An error/abort after an earlier tool response must not hand off using that old response.
    answer =
      event.message.stopReason === "stop" || event.message.stopReason === "toolUse"
        ? event.message
        : undefined;
  });
  pi.on("agent_settled", async (event, ctx) => {
    const start = selected;
    const dispatched = answer;
    selected = undefined;
    answer = undefined;
    if (
      !ownsSession() ||
      event.aborted ||
      !ctx.isIdle() ||
      !start ||
      !dispatched ||
      ctx.model?.provider !== start.provider ||
      ctx.model.id !== start.id ||
      ctx.model.api !== "pi-virtual"
    )
      return;
    try {
      const physical = ctx.modelRegistry.find(dispatched.provider, dispatched.model);
      if (!physical || physical.api === "pi-virtual") return;
      // setModel chooses model-specific defaults. Preserve the user's current choice,
      // including a thinking change made during the run, not the old response's level.
      // Pi clamps it to the physical model's supported levels.
      const thinking = pi.getThinkingLevel();
      if (await pi.setModel(physical)) pi.setThinkingLevel(thinking);
    } catch (error) {
      warn(
        `Personal Pi: could not hand the agent model off to its physical model: ${String(error)}`,
      );
    }
  });
}
