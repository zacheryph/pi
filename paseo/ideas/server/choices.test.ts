import type { PaseoApi } from "@getpaseo/client";
import { describe, expect, it, vi } from "vitest";
import { getProviderChoices, listWorkspaces, resolveWorkspace } from "./choices.ts";

function host() {
  const workspace = {
    id: "wks_one",
    projectId: "prj_one",
    name: "Feature",
    projectDisplayName: "Example",
    workspaceKind: "worktree",
    workspaceDirectory: "/host/worktrees/feature",
    projectRootPath: "/host/main",
    archivingAt: null,
  };
  const ref = {
    refresh: vi.fn().mockResolvedValue(workspace),
    directory: workspace.workspaceDirectory,
  };
  const workspaces = {
    ref: vi.fn(() => ref),
    list: vi.fn().mockResolvedValue({ entries: [workspace], pageInfo: { nextCursor: null } }),
  };
  const providers = {
    waitForReady: vi.fn().mockResolvedValue({
      entries: [
        {
          provider: "other",
          label: "Other provider",
          status: "ready",
          enabled: true,
          defaultModeId: "safe",
        },
        { provider: "disabled", status: "ready", enabled: false },
      ],
    }),
    listModels: vi.fn().mockResolvedValue({
      error: null,
      models: [
        {
          id: "vendor/model",
          label: "Model label",
          isDefault: true,
          thinkingOptions: [{ id: "deep", label: "Deep", metadata: { ignored: true } }],
          defaultThinkingOptionId: "deep",
        },
        { id: "hidden", label: "Hidden", isSelectable: false },
      ],
    }),
    listModes: vi
      .fn()
      .mockResolvedValue({ error: null, modes: [{ id: "safe", label: "Ask first" }] }),
    listControls: vi.fn().mockResolvedValue({
      error: null,
      controls: [
        { type: "toggle", key: "fast", label: "Fast", defaultValue: false, icon: "ignored" },
        {
          type: "select",
          key: "tier",
          label: "Tier",
          choices: [{ value: "standard", label: "Standard" }],
        },
      ],
      options: { fast: true, tier: "standard", nested: { value: 1 } },
    }),
  };
  const paseo = { workspaces, providers } as unknown as PaseoApi;
  return { paseo, workspace, ref, workspaces, providers };
}

describe("host supplied launch choices", () => {
  it("uses concrete workspace directory and host labels/options for an arbitrary provider", async () => {
    const { paseo, providers, workspaces } = host();
    const choices = await getProviderChoices(paseo, {
      workspaceId: "wks_one",
      provider: "other",
      model: "vendor/model",
      modeId: "safe",
      thinkingOptionId: "deep",
      options: { fast: true },
    });
    expect(workspaces.ref).toHaveBeenCalledWith("wks_one");
    expect(providers.waitForReady).toHaveBeenCalledWith({
      cwd: "/host/worktrees/feature",
      timeoutMs: 5_000,
    });
    expect(providers.listControls).toHaveBeenCalledWith({
      provider: "other/vendor/model",
      cwd: "/host/worktrees/feature",
      modeId: "safe",
      thinkingOptionId: "deep",
      providerOptions: { fast: true },
    });
    expect(choices.providers).toEqual([
      { id: "other", label: "Other provider", status: "ready", error: null },
    ]);
    expect(choices.models.map(({ id }) => id)).toEqual(["vendor/model"]);
    expect(choices.models[0]?.thinkingOptions).toEqual([{ id: "deep", label: "Deep" }]);
    expect(choices.controls[0]).not.toHaveProperty("icon");
    expect(choices.options).toEqual({ fast: true, tier: "standard", nested: { value: 1 } });
    expect(choices.defaultModeId).toBe("safe");
  });

  it("returns enabled providers before a provider/model is selected", async () => {
    const { paseo, providers } = host();
    const choices = await getProviderChoices(paseo, { workspaceId: "wks_one" });
    expect(choices.models).toEqual([]);
    expect(providers.listModels).not.toHaveBeenCalled();
    expect(providers.listControls).not.toHaveBeenCalled();
  });

  it("rejects deleted/archiving workspaces and never substitutes a worktree's project root", async () => {
    const { paseo, workspace, ref } = host();
    ref.refresh.mockResolvedValueOnce(null);
    await expect(resolveWorkspace(paseo, "wks_missing")).rejects.toMatchObject({
      code: "not_found",
    });
    ref.refresh.mockResolvedValueOnce({ ...workspace, archivingAt: new Date().toISOString() });
    await expect(resolveWorkspace(paseo, "wks_one")).rejects.toMatchObject({
      code: "invalid_input",
    });
    ref.refresh.mockResolvedValueOnce({ ...workspace, workspaceDirectory: undefined });
    await expect(resolveWorkspace(paseo, "wks_one")).rejects.toMatchObject({
      code: "invalid_input",
    });
  });

  it("rejects disabled providers and unavailable model/mode/thinking values", async () => {
    const { paseo } = host();
    await expect(
      getProviderChoices(paseo, { workspaceId: "wks_one", provider: "disabled" }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      getProviderChoices(paseo, { workspaceId: "wks_one", provider: "other", model: "removed" }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      getProviderChoices(paseo, {
        workspaceId: "wks_one",
        provider: "other",
        model: "vendor/model",
        modeId: "removed",
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      getProviderChoices(paseo, {
        workspaceId: "wks_one",
        provider: "other",
        model: "vendor/model",
        thinkingOptionId: "removed",
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("surfaces provider discovery/model/control errors", async () => {
    const { paseo, providers } = host();
    providers.waitForReady.mockResolvedValueOnce({
      entries: [
        { provider: "other", enabled: true, status: "error", error: "Provider unavailable" },
      ],
    });
    await expect(
      getProviderChoices(paseo, { workspaceId: "wks_one", provider: "other" }),
    ).rejects.toMatchObject({ code: "host", message: "Provider unavailable" });
    providers.listModels.mockResolvedValueOnce({ error: "Cannot list models" });
    await expect(
      getProviderChoices(paseo, { workspaceId: "wks_one", provider: "other" }),
    ).rejects.toMatchObject({ code: "host" });
    providers.listControls.mockResolvedValueOnce({ error: "Bad provider options" });
    await expect(
      getProviderChoices(paseo, {
        workspaceId: "wks_one",
        provider: "other",
        model: "vendor/model",
      }),
    ).rejects.toMatchObject({ code: "host" });
  });

  it("uses bounded host workspace pages, filtering by explicit query/project", async () => {
    const { paseo, workspaces, workspace } = host();
    workspaces.list.mockResolvedValueOnce({
      entries: [
        workspace,
        { ...workspace, id: "wks_archiving", archivingAt: new Date().toISOString() },
      ],
      pageInfo: { nextCursor: "next-host-page" },
    });
    const page = await listWorkspaces(paseo, {
      limit: 10,
      cursor: "host-cursor",
      query: "feature",
      projectId: "prj_one",
    });
    expect(workspaces.list).toHaveBeenCalledWith({
      page: { limit: 10, cursor: "host-cursor" },
      filter: { query: "feature", projectId: "prj_one" },
    });
    expect(page.workspaces.map(({ id }) => id)).toEqual(["wks_one"]);
    expect(page.nextCursor).toBe("next-host-page");
  });
});
