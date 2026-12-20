import { z } from "zod";

export const MAX_IDEA_LENGTH = 4_000;
export const MAX_PROMPT_LENGTH = 100_000;
export const idSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
export const captureKeySchema = z
  .string()
  .regex(/^(global|(?:workspace|project):[A-Za-z0-9][A-Za-z0-9._-]{0,127})$/);
export const jsonObjectSchema = z.record(z.string(), z.json());
export type JsonObject = z.infer<typeof jsonObjectSchema>;
export const ideaTextSchema = z.string().trim().min(1).max(MAX_IDEA_LENGTH);
export const placementSchema = z
  .object({
    projectId: idSchema.nullable().default(null),
    workspaceId: idSchema.nullable().default(null),
  })
  .strict();
export type Placement = z.infer<typeof placementSchema>;

export const captureDraftInputSchema = z
  .object({
    text: z.string().max(MAX_IDEA_LENGTH),
    placement: placementSchema,
  })
  .strict();
export const captureDraftSchema = captureDraftInputSchema.extend({
  revision: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative().nullable(),
});
export type CaptureDraftInput = z.infer<typeof captureDraftInputSchema>;
export type CaptureDraft = z.infer<typeof captureDraftSchema>;

export const launchDraftInputSchema = z
  .object({
    prompt: z.string().max(MAX_PROMPT_LENGTH),
    title: z.string().max(200),
    workspaceId: idSchema.nullable(),
    provider: z.string().min(1).max(128).nullable(),
    model: z.string().min(1).max(512).nullable(),
    modeId: z.string().min(1).max(128).nullable(),
    thinkingOptionId: z.string().min(1).max(128).nullable(),
    options: jsonObjectSchema,
  })
  .strict();
export const launchDraftSchema = launchDraftInputSchema.extend({
  revision: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type LaunchDraftInput = z.infer<typeof launchDraftInputSchema>;
export type LaunchDraft = z.infer<typeof launchDraftSchema>;

/** The exact immutable request sent through workspace.agents.create. */
export const launchRequestSchema = z
  .object({
    agentId: z.uuid(),
    idempotencyKey: z.string().min(1).max(512),
    config: z
      .object({
        provider: z.string().min(1).max(1024),
        modeId: z.string().min(1).max(128).optional(),
        thinkingOptionId: z.string().min(1).max(128).optional(),
        options: jsonObjectSchema.optional(),
      })
      .strict(),
    prompt: z
      .string()
      .min(1)
      .max(MAX_PROMPT_LENGTH)
      .refine((value) => value.trim().length > 0),
    title: z.string().max(200),
    metadata: jsonObjectSchema,
  })
  .strict();
export type LaunchRequest = z.infer<typeof launchRequestSchema>;
export const launchStatusSchema = z.enum(["pending", "uncertain", "started", "missing"]);
export type LaunchStatus = z.infer<typeof launchStatusSchema>;
export const launchIntentInputSchema = z
  .object({
    workspaceId: idSchema,
    request: launchRequestSchema,
  })
  .strict();
export const hostObservationSchema = z
  .object({
    presence: z.enum(["unknown", "present", "archived", "missing"]).default("unknown"),
    agentArchivedAt: z.string().max(200).nullable().default(null),
    workspaceArchivedAt: z.string().max(200).nullable().default(null),
  })
  .strict();
export const launchIntentSchema = launchIntentInputSchema.extend({
  revision: z.number().int().nonnegative().default(0),
  host: hostObservationSchema.default({
    presence: "unknown",
    agentArchivedAt: null,
    workspaceArchivedAt: null,
  }),
  status: launchStatusSchema,
  error: z.string().max(4_000).nullable(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type LaunchIntentInput = z.infer<typeof launchIntentInputSchema>;
export type LaunchIntent = z.infer<typeof launchIntentSchema>;
export const ideaSchema = z
  .object({
    id: z.uuid(),
    text: ideaTextSchema,
    placement: placementSchema,
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    archivedAt: z.number().int().nonnegative().nullable(),
    restoredAt: z.number().int().nonnegative().nullable().default(null),
    draft: launchDraftSchema,
    launch: launchIntentSchema.nullable(),
  })
  .strict();
export type Idea = z.infer<typeof ideaSchema>;
export type IdeaListState = "not-started" | "started" | "archived";

export const repositoryStateSchema = z
  .object({
    version: z.literal(1),
    revision: z.number().int().nonnegative(),
    ideas: z.record(z.uuid(), ideaSchema),
    captureDrafts: z.record(captureKeySchema, captureDraftSchema),
  })
  .strict()
  .superRefine((state, context) => {
    for (const [id, idea] of Object.entries(state.ideas)) {
      if (id !== idea.id)
        context.addIssue({
          code: "custom",
          path: ["ideas", id],
          message: "Idea identity does not match its key",
        });
    }
  });
export type RepositoryState = z.infer<typeof repositoryStateSchema>;
