import type { LaunchDraftInput } from "../shared/models.ts";
import type { ChoicesInput, ProviderChoices } from "../shared/rpc.ts";

export const launchChoiceKey = (value: LaunchDraftInput) =>
  JSON.stringify([
    value.workspaceId,
    value.provider,
    value.model,
    value.modeId,
    value.thinkingOptionId,
    value.options,
  ]);
export type LoadChoices = (input: ChoicesInput) => Promise<ProviderChoices>;
export interface LaunchChoices {
  value: ProviderChoices;
  issue: string | null;
  defaults: Partial<LaunchDraftInput> | null;
}
/** Fetch in layers so a removed saved selection can still be replaced in the form. */
export async function loadLaunchChoices(
  draft: LaunchDraftInput,
  load: LoadChoices,
): Promise<LaunchChoices | null> {
  if (!draft.workspaceId) return null;
  const base = { workspaceId: draft.workspaceId };
  let value = await load(base);
  const ready = value.providers.filter((provider) => provider.status === "ready");
  if (!draft.provider) {
    return {
      value,
      issue: ready.length ? null : "No enabled provider is ready for this workspace.",
      defaults: ready[0] ? { provider: ready[0].id } : null,
    };
  }
  const provider = value.providers.find(({ id }) => id === draft.provider);
  if (!provider || provider.status !== "ready")
    return {
      value,
      issue: provider?.error ?? "Choose an enabled, ready provider for this workspace.",
      defaults: null,
    };
  value = await load({ ...base, provider: draft.provider });
  if (!draft.model) {
    const model = value.models.find(({ isDefault }) => isDefault) ?? value.models[0];
    return {
      value,
      issue: model ? null : "No models are available for this provider.",
      defaults: model ? { model: model.id } : null,
    };
  }
  const model = value.models.find(({ id }) => id === draft.model);
  if (!model) return { value, issue: "Choose an available model.", defaults: null };
  if (draft.modeId && !value.modes.some(({ id }) => id === draft.modeId))
    return { value, issue: "Choose an available mode or use its default.", defaults: null };
  if (
    draft.thinkingOptionId &&
    !model.thinkingOptions.some(({ id }) => id === draft.thinkingOptionId)
  )
    return {
      value,
      issue: "Choose an available thinking option or use its default.",
      defaults: null,
    };
  const configuration = {
    ...base,
    provider: draft.provider,
    model: draft.model,
    modeId: draft.modeId,
    thinkingOptionId: draft.thinkingOptionId,
  };
  value = await load(configuration);
  if (Object.keys(draft.options).length) {
    try {
      value = await load({ ...configuration, options: draft.options });
    } catch (error) {
      return {
        value,
        issue: error instanceof Error ? error.message : String(error),
        defaults: null,
      };
    }
  }
  const options = { ...draft.options };
  let changed = false;
  for (const control of value.controls) {
    if (options[control.key] !== undefined) continue;
    const initial = value.options[control.key] ?? control.defaultValue;
    if (initial !== undefined) {
      options[control.key] = initial;
      changed = true;
    }
  }
  let issue: string | null = null;
  for (const control of value.controls) {
    const saved = options[control.key];
    if (saved === undefined) continue;
    if (
      control.type === "toggle"
        ? typeof saved !== "boolean"
        : typeof saved !== "string" ||
          !control.choices.some(({ value: choice }) => choice === saved)
    )
      issue = `Choose an available value for ${control.label}.`;
  }
  return { value, issue, defaults: changed ? { options } : null };
}
