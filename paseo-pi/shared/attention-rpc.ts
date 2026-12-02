/**
 * Personal Pi's plugin RPC for what every agent owes the user, live or saved, shared by the
 * server, which serves it (`server/attention.ts`), and any client surface that reads it, such as
 * an Attention screen:
 *
 * - `attention.list`: every Personal Pi agent that runs or owes something, or one agent.
 * - `attention.watch`: the same, live. A subscriber first hears an `agent` event for each agent
 *   the filter selects, then another each time what one shows changes, and `removed` when an
 *   agent neither runs nor owes anything any more.
 *
 * Each agent comes with the views that say what it owes: its `attention` views, and while it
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
import { defineRpc, defineSubscription } from "@getpaseo/plugin";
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

export const attentionFilterSchema = z.object({ agentId: z.string().min(1).optional() });

export const attentionEventSchema = z.discriminatedUnion("type", [
  agentAttentionSchema.extend({ type: z.literal("agent") }),
  z.object({ type: z.literal("removed"), agentId: z.string() }),
]);
export type AttentionEvent = z.infer<typeof attentionEventSchema>;

export const attentionList = defineRpc({
  name: "attention.list",
  input: attentionFilterSchema,
  output: z.object({ agents: z.array(agentAttentionSchema) }),
});

export const attentionWatch = defineSubscription({
  name: "attention.watch",
  input: attentionFilterSchema,
  event: attentionEventSchema,
});
