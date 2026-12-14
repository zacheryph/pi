import { describe, expect, it } from "vitest";

import { DEFAULT_PROMPT_TEMPLATE, type JiraTicketDetail } from "../shared/jira.ts";
import { TICKET_METADATA_KEY } from "../shared/start.ts";
import { JiraError } from "./jira/types.ts";
import {
  agentTitle,
  CHOSEN_BRANCHES_KEPT,
  previewPrompt,
  startTicketAgent,
  type StartDeps,
  type StartInput,
  type StartPaseo,
} from "./start.ts";

const detail: JiraTicketDetail = {
  key: "WRK-3",
  summary: "Fix login redirect",
  url: "https://example.atlassian.net/browse/WRK-3",
  status: { name: "To Do", category: "new" },
  description: "Users land on a blank page.",
  comments: [],
};

interface AgentCall {
  workspaceId: string;
  options: Record<string, any>;
}

/**
 * A fake daemon that records every call; each part fails when told to. `descriptorBranch` is the
 * branch the daemon says a new workspace has (the real one lowercases what it was asked for).
 */
function fake(
  options: {
    missing?: boolean;
    worktree?: Error;
    agent?: Error;
    /** Model the daemon's idempotency: a key reused for a different request is refused. */
    idempotent?: boolean;
    descriptorBranch?: (requested: string) => string;
  } = {},
) {
  const calls: { workspaceCreate: any[]; agentCreate: AgentCall[] } = {
    workspaceCreate: [],
    agentCreate: [],
  };
  let made = 0;
  /** What each idempotency key first asked for, as the daemon fingerprints it. */
  const seen = new Map<string, string>();
  const fingerprint = (kind: string, request: Record<string, any>) => {
    if (!options.idempotent) return;
    const key = String(request.idempotencyKey);
    const now = JSON.stringify(request);
    const before = seen.get(`${kind}:${key}`);
    if (before !== undefined && before !== now) throw new Error(`${kind}_request_key_conflict`);
    seen.set(`${kind}:${key}`, now);
  };
  const handle = (id: string, found: boolean, branch: string | null) => ({
    id,
    refresh: async () => (found ? { branch } : null),
    agents: {
      async create(request: Record<string, any>) {
        calls.agentCreate.push({ workspaceId: id, options: request });
        fingerprint("agent", request);
        if (options.agent) throw options.agent;
        return { id: `agent-${calls.agentCreate.length}` };
      },
    },
  });
  const paseo: StartPaseo = {
    workspaces: {
      ref: (id) => handle(id, !options.missing, "main"),
      async create(request) {
        calls.workspaceCreate.push(request);
        if (options.worktree) throw options.worktree;
        made += 1;
        const requested = (request.source as { branchName: string }).branchName;
        return handle(
          `wt-${made}`,
          true,
          (options.descriptorBranch ?? ((name) => name))(requested),
        );
      },
    },
  };
  return { paseo, calls };
}

const input = (extra: Partial<StartInput> = {}): StartInput => ({
  key: "WRK-3",
  extra: "Use the v2 API.",
  placement: { kind: "current", workspaceId: "w1" },
  provider: "pi",
  model: "scripted",
  idempotencyKey: "press-0001",
  ...extra,
});
const jira = (ticket: JiraTicketDetail | Error = detail) => ({
  ticket: async () => {
    if (ticket instanceof Error) throw ticket;
    return ticket;
  },
});
const settings = (
  extra: Partial<StartDeps["settings"]["settings"]> = {},
  error: string | null = null,
): StartDeps["settings"] => ({
  settings: { enabled: true, promptTemplate: DEFAULT_PROMPT_TEMPLATE, ...extra },
  error,
});
const run = (f: ReturnType<typeof fake>, i: StartInput, extra: Partial<StartDeps> = {}) =>
  startTicketAgent(
    {
      paseo: f.paseo,
      jira: jira(),
      settings: settings(),
      branches: async () => [],
      ...extra,
    },
    i,
  );
const worktree = { kind: "worktree", projectId: "p1" } as const;

describe("startTicketAgent", () => {
  it("creates a tagged agent in the current workspace", async () => {
    const f = fake();
    const result = await run(f, input());
    expect(result).toEqual({ ok: true, agentId: "agent-1", workspaceId: "w1" });
    expect(f.calls.workspaceCreate).toEqual([]);
    const { options } = f.calls.agentCreate[0]!;
    expect(options.metadata).toEqual({ [TICKET_METADATA_KEY]: "WRK-3" });
    expect(options.config).toEqual({ provider: "pi/scripted" });
    expect(options.idempotencyKey).toBe("press-0001:agent");
    expect(options.title).toBe("WRK-3: Fix login redirect");
    expect(options.prompt).toContain("Work on Jira ticket WRK-3: Fix login redirect");
    expect(options.prompt).toContain("Users land on a blank page.");
    expect(options.prompt.endsWith("Use the v2 API.")).toBe(true);
  });

  it("makes a worktree branch <KEY>-<slug> in the project, then the agent in it", async () => {
    const f = fake();
    const result = await run(f, input({ placement: worktree }));
    expect(result).toEqual({
      ok: true,
      agentId: "agent-1",
      workspaceId: "wt-1",
      branch: "WRK-3-fix-login-redirect",
    });
    expect(f.calls.workspaceCreate).toEqual([
      {
        idempotencyKey: "press-0001:workspace",
        source: {
          kind: "worktree",
          projectId: "p1",
          action: "branch-off",
          branchName: "WRK-3-fix-login-redirect",
        },
      },
    ]);
    expect(f.calls.agentCreate[0]!.workspaceId).toBe("wt-1");
    expect(f.calls.agentCreate[0]!.options.metadata).toEqual({ "work.ticket": "WRK-3" });
  });

  it("asks for -2 when the branch exists, and -3 when -2 does too", async () => {
    const f = fake();
    const asked = async (existing: string[]) => {
      await run(f, input({ placement: worktree }), { branches: async () => existing });
      return (f.calls.workspaceCreate.at(-1).source as { branchName: string }).branchName;
    };
    expect(await asked(["main", "WRK-3-fix-login-redirect"])).toBe("WRK-3-fix-login-redirect-2");
    expect(await asked(["WRK-3-fix-login-redirect", "WRK-3-fix-login-redirect-2"])).toBe(
      "WRK-3-fix-login-redirect-3",
    );
  });

  it("asks for the same branch when a lost answer is retried with the same key", async () => {
    const f = fake();
    const chosenBranches = new Map<string, string>();
    await run(f, input({ placement: worktree }), { chosenBranches, branches: async () => [] });
    // The first try made the branch; the retry's branch list now has it.
    await run(f, input({ placement: worktree }), {
      chosenBranches,
      branches: async () => ["WRK-3-fix-login-redirect"],
    });
    const asked = f.calls.workspaceCreate.map(
      (call: { source: { branchName: string } }) => call.source.branchName,
    );
    expect(asked).toEqual(["WRK-3-fix-login-redirect", "WRK-3-fix-login-redirect"]);
    // A new press is a new key, so it picks a free branch again.
    await run(f, input({ placement: worktree, idempotencyKey: "press-0002" }), {
      chosenBranches,
      branches: async () => ["WRK-3-fix-login-redirect"],
    });
    expect(f.calls.workspaceCreate.at(-1).source.branchName).toBe("WRK-3-fix-login-redirect-2");
  });

  it("remembers a bounded number of picked branches", async () => {
    const f = fake();
    const chosenBranches = new Map<string, string>();
    for (let i = 0; i < CHOSEN_BRANCHES_KEPT + 5; i++)
      await run(f, input({ placement: worktree, idempotencyKey: `press-${1000 + i}` }), {
        chosenBranches,
      });
    expect(chosenBranches.size).toBe(CHOSEN_BRANCHES_KEPT);
    expect(chosenBranches.has("press-1000:workspace")).toBe(false);
  });

  it("counts a branch that differs only in case as taken", async () => {
    const f = fake();
    await run(f, input({ placement: worktree }), {
      branches: async () => ["wrk-3-fix-login-redirect"],
    });
    expect((f.calls.workspaceCreate[0].source as { branchName: string }).branchName).toBe(
      "WRK-3-fix-login-redirect-2",
    );
  });

  it("makes a branch you named free as well", async () => {
    const f = fake();
    await run(f, input({ placement: { ...worktree, branch: "mine" } }), {
      branches: async () => ["Mine"],
    });
    expect((f.calls.workspaceCreate[0].source as { branchName: string }).branchName).toBe("mine-2");
  });

  it("reports the branch the workspace really has, and the one it asked for when they differ", async () => {
    const f = fake({ descriptorBranch: (name) => name.toLowerCase() });
    const result = await run(f, input({ placement: worktree }));
    expect(result).toEqual({
      ok: true,
      agentId: "agent-1",
      workspaceId: "wt-1",
      branch: "wrk-3-fix-login-redirect",
      requestedBranch: "WRK-3-fix-login-redirect",
    });
  });

  it("says a project's branches could not be listed, making nothing", async () => {
    const f = fake();
    const result = await run(f, input({ placement: worktree }), {
      branches: async () => {
        throw new Error("no daemon");
      },
    });
    expect(result).toMatchObject({ ok: false, reason: "worktree" });
    expect(f.calls.workspaceCreate).toEqual([]);
    expect(f.calls.agentCreate).toEqual([]);
  });

  it("starts twice from one ticket: two agents, both tagged, each under its own key", async () => {
    const f = fake();
    const first = await run(f, input({ idempotencyKey: "press-0001" }));
    const second = await run(f, input({ idempotencyKey: "press-0002", placement: worktree }));
    expect(first).toMatchObject({ ok: true, workspaceId: "w1" });
    expect(second).toMatchObject({ ok: true, workspaceId: "wt-1" });
    expect(f.calls.agentCreate.map((call) => call.options.metadata)).toEqual([
      { "work.ticket": "WRK-3" },
      { "work.ticket": "WRK-3" },
    ]);
    expect(new Set(f.calls.agentCreate.map((call) => call.options.idempotencyKey)).size).toBe(2);
  });

  it("answers a Jira failure before making anything", async () => {
    for (const [error, reason] of [
      [new JiraError("signed-out", "Sign in to Jira."), "signed-out"],
      [new JiraError("missing", "twg is not installed."), "missing"],
      [new JiraError("error", "Timed out."), "jira"],
      [new Error("boom"), "jira"],
    ] as const) {
      const f = fake();
      const result = await run(f, input({ placement: worktree }), { jira: jira(error) });
      expect(result).toMatchObject({ ok: false, reason });
      expect(f.calls.workspaceCreate).toEqual([]);
      expect(f.calls.agentCreate).toEqual([]);
    }
  });

  it("makes nothing when Jira is switched off or the settings are invalid", async () => {
    const off = fake();
    const disabled = await run(off, input(), { settings: settings({ enabled: false }) });
    expect(disabled).toMatchObject({ ok: false, reason: "disabled" });
    expect(disabled.ok === false && disabled.message).toContain("switched off");
    const bad = fake();
    const invalid = await run(bad, input(), {
      settings: settings({}, "Unknown placeholders: {{x}}"),
    });
    expect(invalid).toMatchObject({ ok: false, reason: "settings" });
    expect(invalid.ok === false && invalid.message).toContain("Unknown placeholders");
    expect(off.calls.agentCreate).toEqual([]);
    expect(bad.calls.agentCreate).toEqual([]);
  });

  it("refuses a workspace that is gone, making no agent", async () => {
    const f = fake({ missing: true });
    const result = await run(f, input());
    expect(result).toMatchObject({ ok: false, reason: "workspace" });
    expect(f.calls.agentCreate).toEqual([]);
  });

  it("says a worktree could not be made, and makes no agent", async () => {
    const f = fake({ worktree: new Error("branch exists") });
    const result = await run(f, input({ placement: worktree }));
    expect(result).toMatchObject({ ok: false, reason: "worktree" });
    expect(result.ok === false && result.message).toContain("branch exists");
    expect(f.calls.agentCreate).toEqual([]);
  });

  it("names the worktree and its branch when only the agent failed", async () => {
    const f = fake({ agent: new Error("provider down") });
    const result = await run(f, input({ placement: worktree }));
    expect(result).toMatchObject({
      ok: false,
      reason: "agent",
      workspaceId: "wt-1",
      branch: "WRK-3-fix-login-redirect",
    });
    expect(result.ok === false && result.message).toContain(
      "worktree WRK-3-fix-login-redirect was created",
    );
  });

  it("asks for a new key when the daemon refuses the old one or cannot say what became of it", async () => {
    const f = fake({ idempotent: true });
    const first = await run(f, input());
    expect(first).toMatchObject({ ok: true });
    // The ticket gained a comment: the same key now asks for something else.
    const changed = {
      ...detail,
      comments: [{ author: "Ana", body: "Also handle the 404 page." }],
    };
    const conflict = await run(f, input(), { jira: jira(changed) });
    expect(conflict).toMatchObject({ ok: false, reason: "agent", freshKey: true });
    expect(conflict.ok === false && conflict.message).toContain("may already have been started");
    // A new key goes through.
    expect(
      await run(f, input({ idempotencyKey: "press-0002" }), { jira: jira(changed) }),
    ).toMatchObject({ ok: true });

    const lost = fake({
      agent: new Error("agent_request_outcome_unknown"),
    });
    const unknown = await run(lost, input({ placement: worktree }));
    expect(unknown).toMatchObject({ ok: false, freshKey: true, workspaceId: "wt-1" });

    // An ordinary failure keeps the key: a retry is safe and wanted.
    const plain = await run(fake({ agent: new Error("provider down") }), input());
    expect(plain).toMatchObject({ ok: false });
    expect(plain.ok === false && plain.freshKey).toBeUndefined();

    const worktreeUnknown = fake({ worktree: new Error("workspace_request_outcome_unknown") });
    expect(await run(worktreeUnknown, input({ placement: worktree }))).toMatchObject({
      ok: false,
      reason: "worktree",
      freshKey: true,
    });

    const worktreeConflict = fake({
      worktree: new Error("workspace_request_key_conflict"),
    });
    expect(await run(worktreeConflict, input({ placement: worktree }))).toMatchObject({
      ok: false,
      reason: "worktree",
      freshKey: true,
    });
  });

  it("falls back to the bare key with no summary", async () => {
    const f = fake();
    const result = await run(f, input({ placement: worktree }), {
      jira: jira({ ...detail, summary: "" }),
    });
    expect(result).toMatchObject({ ok: true, branch: "WRK-3" });
    expect(f.calls.agentCreate[0]!.options.title).toBe("WRK-3");
  });
});

describe("previewPrompt", () => {
  it("is the prompt a start would send, without your text", async () => {
    const result = await previewPrompt({ jira: jira(), settings: settings() }, "WRK-3");
    expect(result.ok && result.prompt).toContain("Work on Jira ticket WRK-3: Fix login redirect");
    expect(result.ok && result.prompt).not.toContain("Additional instructions");
  });
  it("follows a custom template", async () => {
    const result = await previewPrompt(
      { jira: jira(), settings: settings({ promptTemplate: "Do {{key}} now." }) },
      "WRK-3",
    );
    expect(result).toEqual({ ok: true, prompt: "Do WRK-3 now." });
  });
  it("answers why it cannot", async () => {
    expect(
      await previewPrompt({ jira: jira(), settings: settings({ enabled: false }) }, "WRK-3"),
    ).toMatchObject({ ok: false, reason: "disabled" });
    expect(
      await previewPrompt(
        { jira: jira(new JiraError("signed-out", "Sign in.")), settings: settings() },
        "WRK-3",
      ),
    ).toMatchObject({ ok: false, reason: "signed-out" });
  });
});

describe("agentTitle", () => {
  it("is bounded", () => {
    expect(agentTitle("WRK-3", "x".repeat(300)).length).toBe(120);
  });
});
