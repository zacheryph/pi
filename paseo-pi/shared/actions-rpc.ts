/**
 * Personal Pi's plugin RPC for acting on a session, shared by the server, which serves it
 * (`server/actions.ts`), and any client surface that calls it:
 *
 * - `actions.run`: run a pi-surface action in the session's Pi (`dispatchAction` on its bus),
 *   such as an attention item's `dismiss` or `reply` (with `{ text }` added to its arguments).
 * - `forms.answer`: answer one open questionnaire, by id, or decline it (`cancel: true`). Every
 *   pi-ask questionnaire is also a Paseo question request (`pi/questions.ts`); the first answer
 *   counts. The same questionnaires are in `views.watch`, as the `form` view `ask.questions`.
 *
 * `actions.run` and `forms.answer` name their session by Paseo's agent id (`agentId`), its
 * provider session (`sessionId`), or both. Neither throws for what can happen to a session:
 * both answer `{ ok: true, result? }` with the action's JSON result, or `{ ok: false, code,
 * error }`:
 *
 * - `not-running`: no Personal Pi session runs for that agent or session now;
 * - `unavailable`: the session runs, but its Pi is not connected to the provider now (it is
 *   starting, reloading, or runs without the internal extension);
 * - `failed`: Pi refused or the action failed: an unknown action, arguments it does not take,
 *   a questionnaire no longer open, or the action's own error;
 * - `timeout`: Pi did not answer in time; the action may still have run;
 * - `lost`: the connection to Pi ended before it answered; the action may have run.
 */
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Which session: by Paseo's agent id, its provider session id, or both (they must agree). */
export const actionTargetSchema = z
  .object({
    agentId: z.string().min(1).optional(),
    sessionId: z.string().min(1).optional(),
  })
  .refine((target) => target.agentId !== undefined || target.sessionId !== undefined, {
    message: "Name the session: agentId, sessionId or both",
  });

export const actionFailureCodes = [
  "not-running",
  "unavailable",
  "failed",
  "timeout",
  "lost",
] as const;
export type ActionFailureCode = (typeof actionFailureCodes)[number];

export const actionOutcomeSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: z.json().optional() }),
  z.object({ ok: z.literal(false), code: z.enum(actionFailureCodes), error: z.string() }),
]);
export type ActionOutcome = z.infer<typeof actionOutcomeSchema>;

/** pi-surface's `FormAnswer`: per question, chosen options by index, typed text, or both. */
export const formAnswerSchema = z.object({
  answers: z.array(
    z.object({
      questionIndex: z.number().int().nonnegative(),
      optionIndexes: z.array(z.number().int().nonnegative()).optional(),
      text: z.string().optional(),
      notes: z.string().optional(),
    }),
  ),
  globalNote: z.string().optional(),
});
export type FormAnswerInput = z.infer<typeof formAnswerSchema>;

export const actionsRun = defineRpc({
  name: "actions.run",
  input: actionTargetSchema.and(
    z.object({
      /** The action's id, e.g. `todo.unblock`: an attention item's `reply.action`. */
      action: z.string().min(1),
      /** Its arguments, e.g. `{ ...reply.args, text }`. */
      args: z.json().optional(),
    }),
  ),
  output: actionOutcomeSchema,
});

export const formsAnswer = defineRpc({
  name: "forms.answer",
  input: actionTargetSchema.and(
    z.union([
      z.object({ questionnaireId: z.string().min(1), answer: formAnswerSchema }),
      z.object({ questionnaireId: z.string().min(1), cancel: z.literal(true) }),
    ]),
  ),
  output: actionOutcomeSchema,
});
