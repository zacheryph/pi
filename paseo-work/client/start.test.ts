import { describe, expect, it } from "vitest";

import type { JiraTicket } from "../shared/jira.ts";
import type { StartResult } from "../shared/start.ts";
import {
  branchPreview,
  createStartSheet,
  NO_PROVIDERS,
  NO_WORKSPACES,
  startBlocker,
  type ProviderOption,
  type StartDeps,
  type StartRequest,
  type WorkspaceOption,
} from "./start.ts";

const ticket: JiraTicket = {
  key: "WRK-3",
  summary: "Fix login redirect",
  url: "https://example.atlassian.net/browse/WRK-3",
  status: { name: "To Do", category: "new" },
};
const workspace = (id: string, projectId = `p-${id}`): WorkspaceOption => ({
  id,
  name: `Workspace ${id}`,
  projectId,
  projectName: `Project ${projectId}`,
  directory: `/src/${id}`,
});
const providers: ProviderOption[] = [
  {
    id: "pi",
    label: "Pi",
    models: [
      { id: "small", label: "Small", isDefault: false },
      { id: "big", label: "Big", isDefault: true },
    ],
  },
  { id: "other", label: "Other", models: [{ id: "only", label: "Only", isDefault: false }] },
];

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(options: Partial<StartDeps> & { results?: StartResult[] } = {}) {
  const requests: StartRequest[] = [];
  const directories: string[] = [];
  let keys = 0;
  const results = options.results ?? [];
  const deps: StartDeps = {
    workspaces: options.workspaces ?? (async () => [workspace("a"), workspace("b")]),
    providers:
      options.providers ??
      (async (directory) => {
        directories.push(directory);
        return providers;
      }),
    start:
      options.start ??
      (async (request) => {
        requests.push(request);
        return (
          results.shift() ?? {
            ok: true,
            agentId: `agent-${requests.length}`,
            workspaceId: "a",
          }
        );
      }),
    newKey: options.newKey ?? (() => `key-${++keys}-padding`),
  };
  return { sheet: createStartSheet(deps), requests, directories };
}

describe("the launch sheet", () => {
  it("opens on the most recent workspace, first provider and its default model", async () => {
    const { sheet, directories } = setup();
    sheet.open(ticket);
    expect(sheet.get().loading).toBe(true);
    await settle();
    const state = sheet.get();
    expect(state).toMatchObject({
      ticket,
      loading: false,
      workspaceId: "a",
      placement: "current",
      providerId: "pi",
      modelId: "big",
      loadError: null,
    });
    expect(directories).toEqual(["/src/a"]);
    expect(startBlocker(state)).toBeNull();
  });

  it("reloads providers for another workspace, and picks defaults when the provider changes", async () => {
    const { sheet, directories } = setup();
    sheet.open(ticket);
    await settle();
    sheet.setWorkspace("b");
    await settle();
    expect(directories).toEqual(["/src/a", "/src/b"]);
    sheet.setProvider("other");
    expect(sheet.get()).toMatchObject({ providerId: "other", modelId: "only" });
    sheet.setModel("only");
    expect(sheet.get().modelId).toBe("only");
  });

  it("says when there is no workspace, no provider, or reading fails", async () => {
    const none = setup({ workspaces: async () => [] });
    none.sheet.open(ticket);
    await settle();
    expect(startBlocker(none.sheet.get())).toBe(NO_WORKSPACES);

    const noProviders = setup({ providers: async () => [] });
    noProviders.sheet.open(ticket);
    await settle();
    expect(startBlocker(noProviders.sheet.get())).toBe(NO_PROVIDERS);

    const broken = setup({
      providers: async () => {
        throw new Error("daemon unreachable");
      },
    });
    broken.sheet.open(ticket);
    await settle();
    expect(broken.sheet.get().loadError).toBe("daemon unreachable");
    expect(await broken.sheet.submit()).toBeNull();
  });

  it("starts in the current workspace with your text and the chosen model", async () => {
    const { sheet, requests } = setup();
    sheet.open(ticket);
    await settle();
    sheet.setExtra("Use the v2 API.");
    sheet.setProvider("other");
    const result = await sheet.submit();
    expect(result).toMatchObject({ ok: true, agentId: "agent-1" });
    expect(requests).toEqual([
      {
        key: "WRK-3",
        extra: "Use the v2 API.",
        placement: { kind: "current", workspaceId: "a" },
        provider: "other",
        model: "only",
        idempotencyKey: "key-1-padding",
      },
    ]);
  });

  it("starts in a new worktree of the picked workspace's project", async () => {
    const { sheet, requests } = setup({
      workspaces: async () => [workspace("a", "proj-1"), workspace("b", "proj-2")],
    });
    sheet.open(ticket);
    await settle();
    sheet.setWorkspace("b");
    await settle();
    sheet.setPlacement("worktree");
    expect(branchPreview(ticket)).toBe("WRK-3-fix-login-redirect");
    await sheet.submit();
    expect(requests[0]?.placement).toEqual({ kind: "worktree", projectId: "proj-2" });
  });

  it("joins a press while a start is running, so a double tap makes one agent", async () => {
    let release!: (result: StartResult) => void;
    let calls = 0;
    const { sheet } = setup({
      start: () => {
        calls += 1;
        return new Promise<StartResult>((resolve) => (release = resolve));
      },
    });
    sheet.open(ticket);
    await settle();
    const first = sheet.submit();
    const second = sheet.submit();
    expect(sheet.get().starting).toBe(true);
    expect(startBlocker(sheet.get())).toBe("Starting…");
    release({ ok: true, agentId: "x", workspaceId: "a" });
    expect(await first).toBe(await second);
    expect(calls).toBe(1);
    expect(sheet.get().starting).toBe(false);
  });

  it("takes a new key for each press that follows a success", async () => {
    const { sheet, requests } = setup();
    sheet.open(ticket);
    await settle();
    await sheet.submit();
    await sheet.submit();
    expect(requests.map((request) => request.idempotencyKey)).toEqual([
      "key-1-padding",
      "key-2-padding",
    ]);
  });

  it("shows a failure, keeps the key for the same choices and renews it after a change", async () => {
    const failure: StartResult = {
      ok: false,
      reason: "agent",
      message: "The worktree WRK-3 was created, but the agent could not be started.",
      workspaceId: "wt-1",
    };
    const { sheet, requests } = setup({
      results: [failure, failure, { ok: true, agentId: "g", workspaceId: "wt-1" }],
    });
    sheet.open(ticket);
    await settle();
    sheet.setPlacement("worktree");
    await sheet.submit();
    expect(sheet.get().error).toEqual({ message: failure.message, workspaceId: "wt-1" });
    expect(sheet.get().starting).toBe(false);
    await sheet.submit();
    sheet.setExtra("changed");
    expect(sheet.get().error).toBeNull();
    await sheet.submit();
    expect(requests.map((request) => request.idempotencyKey)).toEqual([
      "key-1-padding",
      "key-1-padding",
      "key-2-padding",
    ]);
  });

  it("turns a rejected call into a message", async () => {
    const { sheet } = setup({
      start: async () => {
        throw new Error("connection lost");
      },
    });
    sheet.open(ticket);
    await settle();
    const result = await sheet.submit();
    expect(result).toMatchObject({ ok: false });
    expect(sheet.get().error?.message).toContain("connection lost");
  });

  it("forgets everything when closed, and ignores a start that ends afterwards", async () => {
    let release!: (result: StartResult) => void;
    const { sheet } = setup({
      start: () => new Promise<StartResult>((resolve) => (release = resolve)),
    });
    sheet.open(ticket);
    await settle();
    sheet.setExtra("text");
    const pending = sheet.submit();
    sheet.close();
    expect(sheet.get().ticket).toBeNull();
    release({ ok: false, reason: "agent", message: "late" });
    await pending;
    expect(sheet.get().error).toBeNull();
    sheet.open(ticket);
    expect(sheet.get().extra).toBe("");
  });
});
