import { describe, expect, it, vi } from "vitest";
import type { LaunchDraftInput } from "../shared/models.ts";
import type { ProviderChoices } from "../shared/rpc.ts";
import { loadLaunchChoices } from "./launch-choices.ts";
const draft: LaunchDraftInput = {
  prompt: "Prompt",
  title: "",
  workspaceId: "workspace",
  provider: "other",
  model: "vendor/model",
  modeId: null,
  thinkingOptionId: null,
  options: {},
};
const choices: ProviderChoices = {
  workspace: {
    id: "workspace",
    projectId: "project",
    label: "Workspace",
    projectLabel: "Project",
    directory: "/project",
  },
  providers: [{ id: "other", label: "Other provider", status: "ready", error: null }],
  models: [
    {
      id: "vendor/model",
      label: "Model",
      isDefault: true,
      thinkingOptions: [],
      defaultThinkingOptionId: null,
    },
  ],
  modes: [],
  defaultModeId: null,
  controls: [
    { type: "toggle", key: "sandbox", label: "Sandbox", defaultValue: true },
    {
      type: "select",
      key: "effort",
      label: "Effort",
      defaultValue: "medium",
      choices: [{ value: "medium", label: "Medium" }],
    },
  ],
  options: { sandbox: false, effort: "medium" },
};
describe("host launch choices", () => {
  it("selects only host-provided ready defaults and keeps slash-containing model ids intact", async () => {
    const load = vi.fn(async () => choices);
    expect(
      (await loadLaunchChoices({ ...draft, provider: null, model: null }, load))?.defaults,
    ).toEqual({ provider: "other" });
    expect((await loadLaunchChoices({ ...draft, model: null }, load))?.defaults).toEqual({
      model: "vendor/model",
    });
    const result = await loadLaunchChoices(draft, load);
    expect(result?.defaults).toEqual({ options: { sandbox: false, effort: "medium" } });
    expect(load).toHaveBeenLastCalledWith({
      workspaceId: "workspace",
      provider: "other",
      model: "vendor/model",
      modeId: null,
      thinkingOptionId: null,
    });
  });
  it("retains unavailable saved selections and still returns replacements", async () => {
    const load = vi.fn(async () => choices);
    expect(await loadLaunchChoices({ ...draft, provider: "removed" }, load)).toMatchObject({
      issue: expect.any(String),
      defaults: null,
      value: { providers: choices.providers },
    });
    expect(load).toHaveBeenCalledTimes(1);
    expect(await loadLaunchChoices({ ...draft, model: "removed" }, load)).toMatchObject({
      issue: "Choose an available model.",
      defaults: null,
      value: { models: choices.models },
    });
  });
  it("requires explicit placement, rejects unready defaults, and preserves saved option values", async () => {
    const load = vi.fn(async () => choices);
    expect(await loadLaunchChoices({ ...draft, workspaceId: null }, load)).toBeNull();
    expect(load).not.toHaveBeenCalled();
    expect(
      (await loadLaunchChoices({ ...draft, options: { sandbox: true, effort: "medium" } }, load))
        ?.defaults,
    ).toBeNull();
    const unready = async () => ({
      ...choices,
      providers: [{ ...choices.providers[0]!, status: "error" }],
    });
    expect(await loadLaunchChoices({ ...draft, provider: null }, unready)).toMatchObject({
      issue: expect.any(String),
      defaults: null,
    });
  });
});

it("keeps discrete controls available when saved provider options are rejected", async () => {
  const load = vi.fn(async (input: { options?: unknown }) => {
    if (input.options) throw Error("Saved options unavailable");
    return choices;
  });
  expect(await loadLaunchChoices({ ...draft, options: { effort: "removed" } }, load)).toMatchObject(
    { value: { controls: choices.controls }, issue: "Saved options unavailable", defaults: null },
  );
});
