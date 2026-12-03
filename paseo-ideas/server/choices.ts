import type { PaseoApi, PaseoWorkspace } from "@getpaseo/client";
import type { z } from "zod";
import { jsonObjectSchema } from "../shared/models.ts";
import {
  providerChoicesSchema,
  workspaceChoiceSchema,
  type ChoicesInput,
  type ProviderChoices,
  type WorkspaceChoice,
  type workspacesList,
} from "../shared/rpc.ts";

export class ChoicesError extends Error {
  constructor(
    public readonly code: "host" | "not_found" | "invalid_input" | "unsupported",
    message: string,
  ) {
    super(message);
    this.name = "ChoicesError";
  }
}
function workspaceChoice(workspace: PaseoWorkspace, directory?: string | null): WorkspaceChoice {
  if (workspace.archivingAt)
    throw new ChoicesError(
      "invalid_input",
      "This workspace is being archived. Choose another workspace.",
    );
  const cwd =
    workspace.workspaceDirectory ?? (workspace.workspaceKind === "worktree" ? null : directory);
  if (!cwd)
    throw new ChoicesError(
      "invalid_input",
      "This workspace has no working directory. Choose another workspace.",
    );
  return workspaceChoiceSchema.parse({
    id: workspace.id,
    projectId: workspace.projectId,
    label: workspace.name,
    projectLabel: workspace.projectDisplayName,
    directory: cwd,
  });
}
/** Resolve an explicit host workspace, never a client-supplied filesystem path. */
export async function resolveWorkspace(
  paseo: PaseoApi,
  workspaceId: string,
): Promise<WorkspaceChoice> {
  const handle = paseo.workspaces.ref(workspaceId);
  const workspace = await handle.refresh();
  if (!workspace)
    throw new ChoicesError(
      "not_found",
      "This workspace no longer exists. Choose another workspace.",
    );
  return workspaceChoice(workspace, handle.directory);
}
export async function listWorkspaces(
  paseo: PaseoApi,
  input: z.output<typeof workspacesList.input>,
): Promise<{ workspaces: WorkspaceChoice[]; nextCursor: string | null }> {
  const page = await paseo.workspaces.list({
    page: { limit: input.limit, ...(input.cursor ? { cursor: input.cursor } : {}) },
    filter: {
      ...(input.query === undefined ? {} : { query: input.query }),
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
    },
  });
  return {
    workspaces: page.entries
      .filter((workspace) => !workspace.archivingAt)
      .map((workspace) => workspaceChoice(workspace, workspace.projectRootPath)),
    nextCursor: page.pageInfo.nextCursor,
  };
}

/** Host-resolved provider/model settings for one concrete working directory. */
export async function getProviderChoices(
  paseo: PaseoApi,
  input: ChoicesInput,
): Promise<ProviderChoices> {
  const workspace = await resolveWorkspace(paseo, input.workspaceId);
  const snapshot = await paseo.providers.waitForReady({
    cwd: workspace.directory,
    timeoutMs: 5_000,
  });
  const enabled = snapshot.entries.filter((entry) => entry.enabled);
  const value: ProviderChoices = {
    workspace,
    providers: enabled.map((entry) => ({
      id: entry.provider,
      label: entry.label ?? entry.provider,
      status: entry.status,
      error: entry.error ?? null,
    })),
    models: [],
    modes: [],
    defaultModeId: null,
    controls: [],
    options: {},
  };
  if (!input.provider) return providerChoicesSchema.parse(value);
  const selected = enabled.find((entry) => entry.provider === input.provider);
  if (!selected)
    throw new ChoicesError(
      "invalid_input",
      "This provider is not enabled for the selected workspace.",
    );
  if (selected.status !== "ready")
    throw new ChoicesError(
      "host",
      selected.error ?? "This provider is not ready yet. Try refreshing its choices.",
    );
  const [models, modes] = await Promise.all([
    paseo.providers.listModels(input.provider, { cwd: workspace.directory }),
    paseo.providers.listModes(input.provider, { cwd: workspace.directory }),
  ]);
  if (models.error || modes.error)
    throw new ChoicesError(
      "host",
      models.error || modes.error || "Could not load provider choices.",
    );
  value.models = (models.models ?? [])
    .filter((model) => model.isSelectable !== false)
    .map((model) => ({
      id: model.id,
      label: model.label,
      isDefault: model.isDefault ?? false,
      thinkingOptions: (model.thinkingOptions ?? []).map(({ id, label, description }) => ({
        id,
        label,
        ...(description === undefined ? {} : { description }),
      })),
      defaultThinkingOptionId: model.defaultThinkingOptionId ?? null,
    }));
  value.modes = (modes.modes ?? []).map(({ id, label, description }) => ({
    id,
    label,
    ...(description === undefined ? {} : { description }),
  }));
  value.defaultModeId = selected.defaultModeId ?? null;
  if (input.model) {
    const model = value.models.find(({ id }) => id === input.model);
    if (!model)
      throw new ChoicesError(
        "invalid_input",
        "This model is no longer available. Choose another model.",
      );
    if (input.modeId && !value.modes.some(({ id }) => id === input.modeId))
      throw new ChoicesError("invalid_input", "This mode is no longer available.");
    if (
      input.thinkingOptionId &&
      !model.thinkingOptions.some(({ id }) => id === input.thinkingOptionId)
    )
      throw new ChoicesError("invalid_input", "This thinking option is no longer available.");
    const controls = await paseo.providers.listControls({
      provider: `${input.provider}/${input.model}`,
      cwd: workspace.directory,
      ...(input.modeId ? { modeId: input.modeId } : {}),
      ...(input.thinkingOptionId ? { thinkingOptionId: input.thinkingOptionId } : {}),
      ...(input.options ? { providerOptions: input.options } : {}),
    });
    if (controls.error) throw new ChoicesError("host", controls.error);
    value.controls = (controls.controls ?? []).map((control) => ({
      type: control.type,
      key: control.key,
      label: control.label,
      ...(control.description === undefined ? {} : { description: control.description }),
      ...(control.defaultValue === undefined ? {} : { defaultValue: control.defaultValue }),
      ...(control.type === "select"
        ? {
            choices: control.choices.map(({ value: choice, label, description }) => ({
              value: choice,
              label,
              ...(description === undefined ? {} : { description }),
            })),
          }
        : {}),
    })) as ProviderChoices["controls"];
    value.options = jsonObjectSchema.parse(controls.options ?? {});
  }
  return providerChoicesSchema.parse(value);
}
