/**
 * Personal Pi's plugin subscription for what one agent owes the user, live or saved, shared by
 * the server, which serves it (`server/attention.ts`), and the Attention panel that reads it:
 *
 * - `attention.agent`: one agent's entry. A subscriber first hears an `agent` event if the
 *   agent runs or owes something, then another each time what it shows changes, and `removed`
 *   when it neither runs nor owes anything any more.
 *
 * Work (the `work` plugin) lists what every agent owes from the `pi.attention` agent metadata
 * (`shared/pi-attention-metadata.ts`); this is how the panel, which can reply and dismiss, reads
 * the same items in full.
 *
 * The agent comes with the views that say what it owes: its `attention` views, and while it
 * runs, its `form` (open questionnaires) and `session` (a dialog waiting) views too. They are
 * the extension's `ChannelView`s, so pi-surface's `attentionRows({ views })` turns them into rows,
 * and `shared/attention.ts`'s `owedIn` counts them.
 *
 * - `state: "live"`: from the agent's running session, as its Pi sends them now.
 * - `state: "saved"`: what the agent's Pi last reported, saved on disk (`savedAt`): the agent has
 *   stopped (`running: false`), or its session is starting or reloading and its Pi has not
 *   connected yet (`running: true`). Only attention views are saved: questions and dialogs end
 *   with the process. An item's actions (`reply`, `dismiss`, …) still work through `actions.run`
 *   with the agent's id: Personal Pi reopens a stopped agent first, then runs them.
 */
import { defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

import { viewSchema } from "./views-rpc.js";

export const agentAttentionSchema = z.object({
  agentId: z.string(),
  state: z.enum(["live", "saved"]),
  /** Whether a Personal Pi session runs for the agent now. */
  running: z.boolean(),
  /** The agent's latest session, while one runs. */
  sessionId: z.string().nullable(),
  /** When the saved views last changed, epoch milliseconds; `saved` only. */
  savedAt: z.number().optional(),
  views: z.array(viewSchema),
});
export type AgentAttention = z.infer<typeof agentAttentionSchema>;

export const attentionEventSchema = z.discriminatedUnion("type", [
  agentAttentionSchema.extend({ type: z.literal("agent") }),
  z.object({ type: z.literal("removed"), agentId: z.string() }),
]);
export type AttentionEvent = z.infer<typeof attentionEventSchema>;

export const attentionAgent = defineSubscription({
  name: "attention.agent",
  input: z.object({ agentId: z.string().min(1) }),
  event: attentionEventSchema,
});
