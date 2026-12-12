import { describe, expect, it } from "vitest";

import { DEFAULT_PROMPT_TEMPLATE, type JiraTicketDetail } from "../shared/jira.ts";
import { TICKET_METADATA_KEY } from "../shared/start.ts";
import { JiraError } from "./jira/types.ts";
import { agentTitle, startTicketAgent, type StartInput, type StartPaseo } from "./start.ts";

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

/** A fake daemon that records every call; each part fails when told to. */
function fake(options: { missing?: boolean; worktree?: Error; agent?: Error } = {}) {
  const calls: { workspaceCreate: any[]; agentCreate: AgentCall[] } = {
    workspaceCreate: [],
    agentCreate: [],
  };
  let made = 0;
  const handle = (id: string, found: boolean) => ({
    id,
    refresh: async () => (found ? {} : null),
    agents: {
      async create(request: Record<string, any>) {
        calls.agentCreate.push({ workspaceId: id, options: request });
        if (options.agent) throw options.agent;
        return { id: `agent-${calls.agentCreate.length}` };
      },
    },
  });
  const paseo: StartPaseo = {
    workspaces: {
      ref: (id) => handle(id, !options.missing),
      async create(request) {
        calls.workspaceCreate.push(request);
        if (options.worktree) throw options.worktree;
        made += 1;
        return handle(`wt-${made}`, true);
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
const settings = () => ({ promptTemplate: DEFAULT_PROMPT_TEMPLATE });
const run = (f: ReturnType<typeof fake>, i: StartInput, j = jira()) =>
  startTicketAgent({ paseo: f.paseo, jira: j, settings }, i);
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

  it("uses the branch you gave", async () => {
    const f = fake();
    const result = await run(f, input({ placement: { ...worktree, branch: "mine" } }));
    expect(result).toMatchObject({ ok: true, branch: "mine" });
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
      const result = await run(f, input({ placement: worktree }), jira(error));
      expect(result).toMatchObject({ ok: false, reason });
      expect(f.calls.workspaceCreate).toEqual([]);
      expect(f.calls.agentCreate).toEqual([]);
    }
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

  it("names the worktree when only the agent failed, and a retry reuses its key", async () => {
    const f = fake({ agent: new Error("provider down") });
    const result = await run(f, input({ placement: worktree }));
    expect(result).toMatchObject({ ok: false, reason: "agent", workspaceId: "wt-1" });
    expect(result.ok === false && result.message).toContain(
      "worktree WRK-3-fix-login-redirect was created",
    );
    await run(f, input({ placement: worktree }));
    expect(f.calls.workspaceCreate.map((call) => call.idempotencyKey)).toEqual([
      "press-0001:workspace",
      "press-0001:workspace",
    ]);
  });

  it("falls back to the bare key with no summary", async () => {
    const f = fake();
    const result = await run(f, input({ placement: worktree }), jira({ ...detail, summary: "" }));
    expect(result).toMatchObject({ ok: true, branch: "WRK-3" });
    expect(f.calls.agentCreate[0]!.options.title).toBe("WRK-3");
  });
});

describe("agentTitle", () => {
  it("is bounded", () => {
    expect(agentTitle("WRK-3", "x".repeat(300)).length).toBe(120);
  });
});
