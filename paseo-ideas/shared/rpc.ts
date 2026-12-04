import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import {
  captureDraftInputSchema,
  captureDraftSchema,
  captureKeySchema,
  ideaTextSchema,
  idSchema,
  jsonObjectSchema,
  launchDraftInputSchema,
  launchDraftSchema,
  launchStatusSchema,
  placementSchema,
} from "./models.ts";

export const operationErrorSchema = z
  .object({
    code: z.enum([
      "not_found",
      "conflict",
      "invalid_transition",
      "invalid_input",
      "storage",
      "closed",
      "host",
      "unsupported",
    ]),
    message: z.string().max(4_000),
    currentRevision: z.number().int().nonnegative().optional(),
  })
  .strict();
export type OperationError = z.infer<typeof operationErrorSchema>;
export type OperationResult<T> = { ok: true; value: T } | { ok: false; error: OperationError };
export const resultSchema = <Schema extends z.ZodType>(schema: Schema) =>
  z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), value: schema }).strict(),
    z.object({ ok: z.literal(false), error: operationErrorSchema }).strict(),
  ]);
export const ideaIdInputSchema = z.object({ id: z.uuid() }).strict();
export const ideaSummarySchema = z
  .object({
    id: z.uuid(),
    text: ideaTextSchema,
    placement: placementSchema,
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    archivedAt: z.number().int().nonnegative().nullable(),
    draftRevision: z.number().int().nonnegative(),
    launch: z
      .object({
        agentId: z.uuid(),
        workspaceId: idSchema,
        status: launchStatusSchema,
        error: z.string().max(4_000).nullable(),
      })
      .nullable(),
  })
  .strict();
export type IdeaSummary = z.infer<typeof ideaSummarySchema>;
export const ideaDetailSchema = ideaSummarySchema.extend({ draft: launchDraftSchema });
export type IdeaDetail = z.infer<typeof ideaDetailSchema>;
export const countsSchema = z.object({
  notStarted: z.number().int().nonnegative(),
  started: z.number().int().nonnegative(),
  archived: z.number().int().nonnegative(),
});
export const listInputSchema = z
  .object({
    state: z.enum(["not-started", "started", "archived"]).default("not-started"),
    cursor: z.uuid().nullable().optional(),
    limit: z.number().int().min(1).max(30).default(10),
  })
  .strict();
export type ListInput = z.infer<typeof listInputSchema>;
export const listValueSchema = z.object({
  revision: z.number().int().nonnegative(),
  counts: countsSchema,
  ideas: z.array(ideaSummarySchema).max(30),
  nextCursor: z.uuid().nullable(),
});
export type ListValue = z.infer<typeof listValueSchema>;
export const ideasList = defineRpc({
  name: "ideas.list",
  input: listInputSchema,
  output: resultSchema(listValueSchema),
});
export const ideasGet = defineRpc({
  name: "ideas.get",
  input: ideaIdInputSchema,
  output: resultSchema(ideaDetailSchema),
});
export const ideasCreate = defineRpc({
  name: "ideas.create",
  input: z
    .object({
      text: ideaTextSchema,
      placement: placementSchema.optional(),
      captureKey: captureKeySchema.optional(),
      captureRevision: z.number().int().nonnegative().optional(),
    })
    .strict(),
  output: resultSchema(ideaDetailSchema),
});
export const ideasArchive = defineRpc({
  name: "ideas.archive",
  input: ideaIdInputSchema,
  output: resultSchema(ideaDetailSchema),
});
export const ideasRestore = defineRpc({
  name: "ideas.restore",
  input: ideaIdInputSchema,
  output: resultSchema(ideaDetailSchema),
});
export const captureGet = defineRpc({
  name: "capture.get",
  input: z.object({ key: captureKeySchema }).strict(),
  output: resultSchema(captureDraftSchema),
});
export const captureSave = defineRpc({
  name: "capture.save",
  input: z
    .object({
      key: captureKeySchema,
      expectedRevision: z.number().int().nonnegative(),
      draft: captureDraftInputSchema,
    })
    .strict(),
  output: resultSchema(captureDraftSchema),
});
export const launchDraftGet = defineRpc({
  name: "launch-draft.get",
  input: ideaIdInputSchema,
  output: resultSchema(launchDraftSchema),
});
export const launchDraftSave = defineRpc({
  name: "launch-draft.save",
  input: z
    .object({
      id: z.uuid(),
      expectedRevision: z.number().int().nonnegative(),
      draft: launchDraftInputSchema,
    })
    .strict(),
  output: resultSchema(launchDraftSchema),
});
const errorEvent = z.object({ type: z.literal("error"), error: operationErrorSchema });
export const ideasWatch = defineSubscription({
  name: "ideas.watch",
  input: listInputSchema,
  event: z.discriminatedUnion("type", [
    listValueSchema.extend({ type: z.literal("snapshot") }),
    errorEvent,
  ]),
});
export const captureWatch = defineSubscription({
  name: "capture.watch",
  input: captureGet.input,
  event: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("snapshot"),
      revision: z.number().int().nonnegative(),
      draft: captureDraftSchema,
    }),
    errorEvent,
  ]),
});
export const launchDraftWatch = defineSubscription({
  name: "launch-draft.watch",
  input: ideaIdInputSchema,
  event: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("snapshot"),
      revision: z.number().int().nonnegative(),
      draft: launchDraftSchema,
    }),
    errorEvent,
  ]),
});

export const workspaceChoiceSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  label: z.string().max(1_000),
  projectLabel: z.string().max(1_000),
  directory: z.string().max(8_000),
});
export type WorkspaceChoice = z.infer<typeof workspaceChoiceSchema>;
export const workspacesList = defineRpc({
  name: "choices.workspaces",
  input: z
    .object({
      cursor: z.string().min(1).max(8_000).optional(),
      limit: z.number().int().min(1).max(50).default(30),
      query: z.string().max(200).optional(),
      projectId: idSchema.optional(),
    })
    .strict(),
  output: resultSchema(
    z.object({
      workspaces: z.array(workspaceChoiceSchema).max(50),
      nextCursor: z.string().nullable(),
    }),
  ),
});
const selectOptionSchema = z.object({
  id: z.string().max(512),
  label: z.string().max(1_000),
  description: z.string().max(4_000).optional(),
});
const controlBase = z.object({
  key: z.string().min(1).max(200),
  label: z.string().max(1_000),
  description: z.string().max(4_000).optional(),
});
export const providerControlSchema = z.discriminatedUnion("type", [
  controlBase.extend({ type: z.literal("toggle"), defaultValue: z.boolean().optional() }),
  controlBase.extend({
    type: z.literal("select"),
    defaultValue: z.string().optional(),
    choices: z
      .array(
        z.object({
          value: z.string().max(512),
          label: z.string().max(1_000),
          description: z.string().max(4_000).optional(),
        }),
      )
      .max(100),
  }),
]);
export const choicesInputSchema = z
  .object({
    workspaceId: idSchema,
    provider: z.string().min(1).max(128).nullable().optional(),
    model: z.string().min(1).max(512).nullable().optional(),
    modeId: z.string().max(128).nullable().optional(),
    thinkingOptionId: z.string().max(128).nullable().optional(),
    options: jsonObjectSchema.optional(),
  })
  .strict();
export type ChoicesInput = z.infer<typeof choicesInputSchema>;
export const providerChoicesSchema = z.object({
  workspace: workspaceChoiceSchema,
  providers: z
    .array(
      z.object({
        id: z.string().max(128),
        label: z.string().max(1_000),
        status: z.string().max(128),
        error: z.string().max(4_000).nullable(),
      }),
    )
    .max(64),
  models: z
    .array(
      z.object({
        id: z.string().max(512),
        label: z.string().max(1_000),
        isDefault: z.boolean(),
        thinkingOptions: z.array(selectOptionSchema).max(100),
        defaultThinkingOptionId: z.string().nullable(),
      }),
    )
    .max(1_000),
  modes: z.array(selectOptionSchema).max(100),
  defaultModeId: z.string().nullable(),
  controls: z.array(providerControlSchema).max(100),
  options: jsonObjectSchema,
});
export type ProviderChoices = z.infer<typeof providerChoicesSchema>;
export const providerChoices = defineRpc({
  name: "choices.provider",
  input: choicesInputSchema,
  output: resultSchema(providerChoicesSchema),
});

/** Launch only the acknowledged server draft at this exact revision. */
export const ideasLaunch = defineRpc({
  name: "ideas.launch",
  input: z.object({ id: z.uuid(), expectedRevision: z.number().int().nonnegative() }).strict(),
  output: resultSchema(ideaDetailSchema),
});
/** Retry the already frozen request/identity; never allocate another on uncertainty. */
export const ideasRecover = defineRpc({
  name: "ideas.recover",
  input: ideaIdInputSchema,
  output: resultSchema(ideaDetailSchema),
});
/** Refresh one known linked id, including archive/deletion that has no hook. */
export const ideasRefresh = defineRpc({
  name: "ideas.refresh",
  input: ideaIdInputSchema,
  output: resultSchema(ideaDetailSchema),
});

/** Resolve a remembered selection independently of the current workspace page/search. */
export const workspaceGet = defineRpc({
  name: "choices.workspace",
  input: z.object({ workspaceId: idSchema }).strict(),
  output: resultSchema(workspaceChoiceSchema),
});
