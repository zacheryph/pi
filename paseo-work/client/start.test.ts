import { describe, expect, it } from "vitest";

import type { JiraTicket } from "../shared/jira.ts";
import type { PromptResult, StartResult } from "../shared/start.ts";
import {
  branchPreview,
  canClose,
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
const other: JiraTicket = { ...ticket, key: "WRK-4", summary: "Another" };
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
  const started: { agentId: string; workspaceId: string }[] = [];
  const orphans: StartResult[] = [];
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
    prompt: options.prompt ?? (async (key) => ({ ok: true, prompt: `Work on ${key}` })),
    newKey: options.newKey ?? (() => `key-${++keys}-padding`),
    onStarted: (agent) => void started.push(agent),
    onOrphan: (result) => void orphans.push(result),
    ...(options.timers ? { timers: options.timers } : {}),
    ...(options.slowMs ? { slowMs: options.slowMs } : {}),
  };
  return { sheet: createStartSheet(deps), requests, directories, started, orphans };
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

  it("retries a failed read without losing your text or workspace", async () => {
    let attempts = 0;
    const { sheet } = setup({
      providers: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("timed out");
        return providers;
      },
    });
    sheet.open(ticket);
    await settle();
    sheet.setExtra("keep me");
    expect(sheet.get().loadError).toBe("timed out");
    sheet.reload();
    expect(sheet.get().loading).toBe(true);
    await settle();
    expect(sheet.get()).toMatchObject({
      loadError: null,
      providerId: "pi",
      extra: "keep me",
      workspaceId: "a",
    });
  });

  it("starts in the current workspace with your text and the chosen model, then opens the agent", async () => {
    const { sheet, requests, started } = setup();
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
    expect(started).toEqual([{ agentId: "agent-1", workspaceId: "a" }]);
    expect(sheet.get().ticket).toBeNull();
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

  it("stays open to say so when the agent got another branch than asked", async () => {
    const { sheet, started } = setup({
      results: [
        {
          ok: true,
          agentId: "g",
          workspaceId: "wt-1",
          branch: "wrk-3-fix",
          requestedBranch: "WRK-3-fix",
        },
      ],
    });
    sheet.open(ticket);
    await settle();
    sheet.setPlacement("worktree");
    await sheet.submit();
    expect(started).toEqual([]);
    expect(sheet.get().started).toEqual({
      agentId: "g",
      workspaceId: "wt-1",
      branch: "wrk-3-fix",
      requestedBranch: "WRK-3-fix",
    });
    expect(startBlocker(sheet.get())).toBe("Started");
    sheet.openStarted();
    expect(started).toEqual([{ agentId: "g", workspaceId: "wt-1" }]);
    expect(sheet.get().ticket).toBeNull();
  });

  it("joins a press while a start is running, so a double tap makes one agent", async () => {
    let release!: (result: StartResult) => void;
    let calls = 0;
    const { sheet, started } = setup({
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
    expect(started).toHaveLength(1);
  });

  it("takes a new key for each press that follows a success", async () => {
    const { sheet, requests } = setup();
    sheet.open(ticket);
    await settle();
    await sheet.submit();
    sheet.open(ticket);
    await settle();
    await sheet.submit();
    expect(requests.map((request) => request.idempotencyKey)).toEqual([
      "key-1-padding",
      "key-2-padding",
    ]);
  });

  it("keeps the key for the same choices after a failure and renews it after a change", async () => {
    const failure: StartResult = { ok: false, reason: "jira", message: "Timed out." };
    const { sheet, requests } = setup({
      results: [failure, failure, { ok: true, agentId: "g", workspaceId: "a" }],
    });
    sheet.open(ticket);
    await settle();
    await sheet.submit();
    expect(sheet.get().error).toEqual({ message: "Timed out." });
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

  it("takes a new key after a failure that says the old one must not be reused", async () => {
    const stuck: StartResult = {
      ok: false,
      reason: "agent",
      message: "Could not start the agent: conflict. An agent may already have been started.",
      freshKey: true,
    };
    const { sheet, requests } = setup({
      results: [stuck, stuck, { ok: true, agentId: "g", workspaceId: "a" }],
    });
    sheet.open(ticket);
    await settle();
    await sheet.submit();
    expect(sheet.get().error?.message).toContain("may already have been started");
    await sheet.submit();
    await sheet.submit();
    expect(requests.map((request) => request.idempotencyKey)).toEqual([
      "key-1-padding",
      "key-2-padding",
      "key-3-padding",
    ]);
  });

  it("can be closed over a start that hangs, and handles its late result as an orphan", async () => {
    let finish!: (result: StartResult) => void;
    const pending: Array<() => void> = [];
    const { sheet, orphans, started } = setup({
      start: () => new Promise<StartResult>((resolve) => (finish = resolve)),
      slowMs: 5000,
      timers: {
        setTimeout: (callback) => pending.push(callback),
        clearTimeout: () => undefined,
      },
    });
    sheet.open(ticket);
    await settle();
    const running = sheet.submit();
    expect(sheet.get()).toMatchObject({ starting: true, slow: false });
    expect(canClose(sheet.get())).toBe(false);
    pending[0]!();
    expect(sheet.get()).toMatchObject({ starting: true, slow: true });
    expect(canClose(sheet.get())).toBe(true);
    sheet.close();
    expect(sheet.get().ticket).toBeNull();
    finish({ ok: true, agentId: "late", workspaceId: "a" });
    await running;
    expect(started).toEqual([]);
    expect(orphans).toEqual([{ ok: true, agentId: "late", workspaceId: "a" }]);
    // A start that finishes in time is never slow, and a closed sheet cannot be closed over.
    expect(canClose(sheet.get())).toBe(true);
  });

  it("keeps the worktree a failed start pointed at when the workspaces are read again", async () => {
    const failure: StartResult = {
      ok: false,
      reason: "agent",
      message: "The worktree WRK-3 was created, but the agent could not be started.",
      workspaceId: "wt-1",
      branch: "WRK-3",
    };
    const { sheet } = setup({ results: [failure] });
    sheet.open(ticket);
    await settle();
    sheet.setPlacement("worktree");
    await sheet.submit();
    expect(sheet.get().workspaceId).toBe("wt-1");
    // The daemon's recent list does not have the new worktree: it stays selected.
    sheet.reload();
    await settle();
    expect(sheet.get()).toMatchObject({ workspaceId: "wt-1", loadError: null });
    expect(sheet.get().workspaces.map((each) => each.id)).toEqual(["wt-1", "a", "b"]);
  });

  it("points at a worktree made before the agent failed, so a retry makes no second one", async () => {
    const failure: StartResult = {
      ok: false,
      reason: "agent",
      message: "The worktree WRK-3 was created, but the agent could not be started.",
      workspaceId: "wt-1",
      branch: "WRK-3",
    };
    const { sheet, requests } = setup({
      results: [failure, { ok: true, agentId: "g", workspaceId: "wt-1" }],
    });
    sheet.open(ticket);
    await settle();
    sheet.setPlacement("worktree");
    await sheet.submit();
    expect(sheet.get()).toMatchObject({
      placement: "current",
      workspaceId: "wt-1",
      error: { message: failure.message, workspaceId: "wt-1" },
    });
    expect(sheet.get().workspaces[0]).toMatchObject({ id: "wt-1", name: "WRK-3" });
    // A different model, still no second worktree.
    sheet.setProvider("other");
    await sheet.submit();
    expect(requests.map((request) => request.placement)).toEqual([
      { kind: "worktree", projectId: "p-a" },
      { kind: "current", workspaceId: "wt-1" },
    ]);
    expect(requests[1]?.model).toBe("only");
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

  it("a result after close does not touch a new sheet, and is reported when it made something", async () => {
    let release!: (result: StartResult) => void;
    const { sheet, started, orphans } = setup({
      start: () => new Promise<StartResult>((resolve) => (release = resolve)),
    });
    sheet.open(ticket);
    await settle();
    sheet.setExtra("text");
    const pending = sheet.submit();
    sheet.close();
    sheet.open(other);
    await settle();
    sheet.setExtra("new sheet");
    const failure: StartResult = {
      ok: false,
      reason: "agent",
      message: "late",
      workspaceId: "wt-9",
    };
    release(failure);
    await pending;
    expect(sheet.get()).toMatchObject({ ticket: other, extra: "new sheet", error: null });
    expect(sheet.get().workspaceId).toBe("a");
    expect(started).toEqual([]);
    expect(orphans).toEqual([failure]);
  });

  it("a success after close neither navigates nor closes the new sheet", async () => {
    let release!: (result: StartResult) => void;
    const { sheet, started, orphans } = setup({
      start: () => new Promise<StartResult>((resolve) => (release = resolve)),
    });
    sheet.open(ticket);
    await settle();
    const pending = sheet.submit();
    sheet.close();
    sheet.open(other);
    await settle();
    release({ ok: true, agentId: "late", workspaceId: "a" });
    await pending;
    expect(sheet.get().ticket).toBe(other);
    expect(started).toEqual([]);
    expect(orphans).toHaveLength(1);
  });

  it("a failure with nothing made after close is not an orphan", async () => {
    let release!: (result: StartResult) => void;
    const { sheet, orphans } = setup({
      start: () => new Promise<StartResult>((resolve) => (release = resolve)),
    });
    sheet.open(ticket);
    await settle();
    const pending = sheet.submit();
    sheet.close();
    release({ ok: false, reason: "jira", message: "x" });
    await pending;
    expect(orphans).toEqual([]);
  });

  it("reads the default prompt once, when first shown", async () => {
    const asked: string[] = [];
    const { sheet } = setup({
      prompt: async (key): Promise<PromptResult> => {
        asked.push(key);
        return { ok: true, prompt: `Prompt for ${key}` };
      },
    });
    sheet.open(ticket);
    await settle();
    expect(asked).toEqual([]);
    sheet.togglePrompt();
    expect(sheet.get()).toMatchObject({ promptOpen: true, promptPhase: "loading" });
    await settle();
    expect(sheet.get()).toMatchObject({ promptPhase: "ready", promptText: "Prompt for WRK-3" });
    sheet.togglePrompt();
    sheet.togglePrompt();
    expect(asked).toEqual(["WRK-3"]);
  });

  it("shows why the prompt could not be read, and tries again when shown again", async () => {
    let fail = true;
    const { sheet } = setup({
      prompt: async (): Promise<PromptResult> =>
        fail
          ? { ok: false, reason: "signed-out", message: "Sign in to Jira." }
          : { ok: true, prompt: "ok" },
    });
    sheet.open(ticket);
    await settle();
    sheet.togglePrompt();
    await settle();
    expect(sheet.get()).toMatchObject({ promptPhase: "error", promptError: "Sign in to Jira." });
    sheet.togglePrompt();
    fail = false;
    sheet.togglePrompt();
    await settle();
    expect(sheet.get().promptPhase).toBe("ready");
  });
});
