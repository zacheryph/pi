import { describe, expect, it } from "vitest";

import { listProviderOptions, listWorkspaceOptions, type StartPaseo } from "./start-paseo.ts";

const entry = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: `ws ${id}`,
  projectId: `p-${id}`,
  projectDisplayName: "Repo",
  workspaceDirectory: `/src/${id}`,
  projectRootPath: "/src/root",
  archivingAt: null,
  ...extra,
});

describe("listWorkspaceOptions", () => {
  it("asks for the most recently active first and drops archiving ones and ones with no directory", async () => {
    let asked: unknown;
    const paseo = {
      workspaces: {
        async list(options: unknown) {
          asked = options;
          return {
            entries: [
              entry("a"),
              entry("b", { archivingAt: "2026-12-12T00:00:00Z" }),
              entry("c", { workspaceDirectory: null, projectRootPath: null }),
              entry("d", { workspaceDirectory: null }),
            ],
          };
        },
      },
    } as unknown as StartPaseo;
    const options = await listWorkspaceOptions(paseo);
    expect(asked).toMatchObject({ sort: [{ key: "activity_at", direction: "desc" }] });
    expect(options.map((option) => [option.id, option.directory])).toEqual([
      ["a", "/src/a"],
      ["d", "/src/root"],
    ]);
    expect(options[0]).toMatchObject({ projectId: "p-a", projectName: "Repo" });
  });
});

describe("listProviderOptions", () => {
  const paseo = (failing: string[] = []) =>
    ({
      providers: {
        async waitForReady() {
          return {
            entries: [
              { provider: "pi", label: "Pi", enabled: true, status: "ready" },
              { provider: "off", enabled: false, status: "ready" },
              { provider: "booting", enabled: true, status: "loading" },
              { provider: "empty", enabled: true, status: "ready" },
              { provider: "broken", enabled: true, status: "ready" },
            ],
          };
        },
        async listModels(provider: string) {
          if (failing.includes(provider)) throw new Error("no");
          if (provider === "empty")
            return { models: [{ id: "x", label: "X", isSelectable: false }] };
          return {
            models: [
              { id: "m1", label: "Model 1", isDefault: true },
              { id: "m2", label: "Model 2" },
            ],
          };
        },
      },
    }) as unknown as StartPaseo;

  it("keeps ready, enabled providers that have selectable models", async () => {
    const options = await listProviderOptions(paseo(["broken"]), "/src/a");
    expect(options).toEqual([
      {
        id: "pi",
        label: "Pi",
        models: [
          { id: "m1", label: "Model 1", isDefault: true },
          { id: "m2", label: "Model 2", isDefault: false },
        ],
      },
    ]);
  });
});
