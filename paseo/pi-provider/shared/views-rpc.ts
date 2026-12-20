/**
 * Personal Pi's plugin RPC for pi-surface views, shared by the server, which serves it
 * (`server/views.ts`), and any client surface that reads it:
 *
 * - `views.list`: every Personal Pi session's views now, or one agent's or session's.
 * - `views.watch`: the same, live. A subscriber first hears a `views` event for each session
 *   the filter selects, then one event per change: `views` when a session's views are replaced
 *   (its channel connected, or ended and left it none), `view` when one view changed or was
 *   removed (`view: null`), and `closed` when the session closed.
 *
 * Sessions are Paseo's provider sessions (`sessionId`), with Paseo's agent id (`agentId`) when
 * Paseo gave one. A filter's `ids` narrows each session to those views: a reader of one count,
 * such as the Git pill's `git.summary`, hears nothing of the others. A view is the extension's `ChannelView`: `{ id, kind, title, model }`, or
 * `model: null` with `error` when its model could not be read or was too large to send.
 */
import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const viewSchema = z.object({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  model: z.json(),
  error: z.string().optional(),
});

export const viewFilterSchema = z.object({
  agentId: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  /** Only these views of each session; every view when absent. */
  ids: z.array(z.string().min(1)).min(1).max(32).optional(),
});

export const sessionViewsSchema = z.object({
  sessionId: z.string(),
  agentId: z.string().nullable(),
  views: z.array(viewSchema),
});

export const viewsEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("views"),
    sessionId: z.string(),
    agentId: z.string().nullable(),
    views: z.array(viewSchema),
  }),
  z.object({
    type: z.literal("view"),
    sessionId: z.string(),
    agentId: z.string().nullable(),
    id: z.string(),
    view: viewSchema.nullable(),
  }),
  z.object({ type: z.literal("closed"), sessionId: z.string(), agentId: z.string().nullable() }),
]);

export const viewsList = defineRpc({
  name: "views.list",
  input: viewFilterSchema,
  output: z.object({ sessions: z.array(sessionViewsSchema) }),
});

export const viewsWatch = defineSubscription({
  name: "views.watch",
  input: viewFilterSchema,
  event: viewsEventSchema,
});
