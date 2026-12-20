import { describe, expect, it } from "vitest";

import type { JsonValue } from "../shared/channel-protocol.js";
import { silentLogger } from "./logger.js";
import {
  CLAIM_MS,
  createWorkspaceTitles,
  TITLE_KEY,
  type OpeningAgent,
  type Workspaces,
} from "./workspace-title.js";

const PROMPT = "Move retries into the queue worker";

/** One workspace, titled `title`, and the titles it was given. */
function setup(title: string | null) {
  const workspace = { title, metadata: {} as Record<string, unknown> };
  const given: string[] = [];
  let reads = 0;
  let time = 1_000;
  let refuse = false;
  const api: Workspaces = {
    read: async (id) => {
      reads += 1;
      return id === "w1" ? { title: workspace.title, metadata: workspace.metadata } : undefined;
    },
    async setTitle(_id, next) {
      if (refuse) {
        refuse = false;
        throw new Error("Paseo is busy");
      }
      given.push(next);
      workspace.title = next;
    },
    async setMetadata(_id, patch: Record<string, JsonValue>) {
      Object.assign(workspace.metadata, patch);
    },
  };
  const start = () => createWorkspaceTitles({ logger: silentLogger, now: () => time });
  let titles = start();
  return {
    workspace,
    given,
    pass: (ms: number) => void (time += ms),
    refuseNext: () => void (refuse = true),
    /** A plugin reload: what the titles held in memory is gone. */
    restart: () => void (titles = start()),
    open: (agent: Partial<OpeningAgent> = {}) =>
      titles.opening(
        {
          agentId: "a1",
          workspaceId: "w1",
          reason: "create",
          title: PROMPT,
          background: false,
          labels: {},
          ...agent,
        },
        api,
      ),
    name: (name: string, agentId = "a1") => titles.named(agentId, name),
    reads: () => reads,
  };
}

describe("createWorkspaceTitles", () => {
  it("replaces the title Paseo made from the prompt, and remembers what it gave", async () => {
    const paseo = setup(PROMPT);
    await paseo.open();
    await paseo.name("retry-queue-worker");
    expect(paseo.workspace.title).toBe("retry-queue-worker");
    expect(paseo.workspace.metadata[TITLE_KEY]).toEqual({
      agentId: "a1",
      title: "retry-queue-worker",
    });
  });

  it("titles a workspace that has none", async () => {
    const paseo = setup(null);
    await paseo.open({ title: null });
    await paseo.name("retry-queue-worker");
    expect(paseo.workspace.title).toBe("retry-queue-worker");
  });

  it("replaces the title Paseo generated before the first name came", async () => {
    const paseo = setup(PROMPT);
    await paseo.open();
    paseo.workspace.title = "Move queue retries";
    await paseo.name("retry-queue-worker");
    expect(paseo.workspace.title).toBe("retry-queue-worker");
  });

  it("keeps a title that came long before the first name", async () => {
    const paseo = setup(PROMPT);
    await paseo.open();
    paseo.workspace.title = "Mine";
    paseo.pass(CLAIM_MS);
    await paseo.name("retry-queue-worker");
    expect(paseo.given).toEqual([]);
  });

  it("follows a new name until the workspace is renamed", async () => {
    const paseo = setup(PROMPT);
    await paseo.open();
    await paseo.name("first");
    await paseo.name("second");
    expect(paseo.workspace.title).toBe("second");
    paseo.workspace.title = "Mine";
    await paseo.name("third");
    expect(paseo.workspace.title).toBe("Mine");
  });

  it("still knows its own title after the plugin restarts", async () => {
    const paseo = setup(PROMPT);
    await paseo.open();
    await paseo.name("first");
    paseo.restart();
    await paseo.open({ reason: "resume" });
    await paseo.name("second");
    expect(paseo.workspace.title).toBe("second");
  });

  it("keeps the title a workspace had before the agent", async () => {
    const paseo = setup("Mine");
    await paseo.open();
    await paseo.name("retry-queue-worker");
    expect(paseo.given).toEqual([]);
  });

  it("leaves the title to the first agent when a second one joins", async () => {
    const paseo = setup(PROMPT);
    await paseo.open();
    await paseo.name("first");
    await paseo.open({ agentId: "a2", title: "Review it" });
    await paseo.name("second", "a2");
    expect(paseo.workspace.title).toBe("first");
  });

  it("ignores agents another agent started, helpers and agents without a workspace", async () => {
    const paseo = setup(PROMPT);
    await paseo.open({ labels: { "paseo.parent-agent-id": "a0" } });
    await paseo.name("child");
    await paseo.open({ background: true });
    await paseo.name("helper");
    await paseo.name("unknown", "a9");
    expect(paseo.reads()).toBe(0);
    expect(paseo.given).toEqual([]);
  });

  it("goes on after Paseo refused a title", async () => {
    const paseo = setup(PROMPT);
    await paseo.open();
    paseo.refuseNext();
    await paseo.name("first");
    expect(paseo.workspace.title).toBe(PROMPT);
    await paseo.name("second");
    expect(paseo.workspace.title).toBe("second");
  });
});
