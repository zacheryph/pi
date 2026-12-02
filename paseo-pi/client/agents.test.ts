import { describe, expect, it } from "vitest";

import { trackPersonalPiAgents, type AgentFacts, type AgentSource } from "./agents.js";

function fakeSource(listed: AgentFacts[]) {
  let handler: Parameters<AgentSource["agents"]["subscribe"]>[0] | undefined;
  let release: (() => void) | undefined;
  const source: AgentSource = {
    agents: {
      list: () =>
        new Promise((resolve) => {
          release = () => resolve({ entries: listed.map((agent) => ({ agent })) });
        }),
      subscribe(next) {
        handler = next;
        return () => {
          handler = undefined;
        };
      },
    },
  };
  return {
    source,
    list: async () => {
      release?.();
      await Promise.resolve();
      await Promise.resolve();
    },
    update: (update: Parameters<NonNullable<typeof handler>>[0]) => handler?.(update),
    subscribed: () => handler !== undefined,
  };
}

function recorder() {
  const live = new Map<string, string>();
  const log: string[] = [];
  return {
    live,
    log,
    add(agent: { id: string; workspaceId: string }) {
      live.set(agent.id, agent.workspaceId);
      log.push(`+${agent.id}@${agent.workspaceId}`);
      return {
        remove() {
          live.delete(agent.id);
          log.push(`-${agent.id}`);
        },
      };
    },
  };
}

describe("trackPersonalPiAgents", () => {
  it("adds each Personal Pi agent the host lists, and no other", async () => {
    const fake = fakeSource([
      { id: "a1", provider: "personal-pi", workspaceId: "w1" },
      { id: "a2", provider: "pi", workspaceId: "w1" },
      { id: "a3", provider: "personal-pi" },
    ]);
    const seen = recorder();
    trackPersonalPiAgents(fake.source, (agent) => seen.add(agent));
    await fake.list();
    expect(seen.log).toEqual(["+a1@w1"]);
  });

  it("follows agents that appear, move or go, once each", async () => {
    const fake = fakeSource([{ id: "a1", provider: "personal-pi", workspaceId: "w1" }]);
    const seen = recorder();
    trackPersonalPiAgents(fake.source, (agent) => seen.add(agent));
    fake.update({
      kind: "upsert",
      agent: { id: "a1", provider: "personal-pi", workspaceId: "w1" },
    });
    fake.update({
      kind: "upsert",
      agent: { id: "a4", provider: "personal-pi", workspaceId: "w2" },
    });
    await fake.list();
    fake.update({
      kind: "upsert",
      agent: { id: "a4", provider: "personal-pi", workspaceId: "w3" },
    });
    fake.update({ kind: "remove", agentId: "a1" });
    fake.update({ kind: "remove", agentId: "nobody" });
    expect(seen.log).toEqual(["+a1@w1", "+a4@w2", "-a4", "+a4@w3", "-a1"]);
    expect([...seen.live]).toEqual([["a4", "w3"]]);
  });

  it("removes everything it added when stopped, and adds nothing after", async () => {
    const fake = fakeSource([{ id: "a1", provider: "personal-pi", workspaceId: "w1" }]);
    const seen = recorder();
    const stop = trackPersonalPiAgents(fake.source, (agent) => seen.add(agent));
    fake.update({
      kind: "upsert",
      agent: { id: "a2", provider: "personal-pi", workspaceId: "w1" },
    });
    stop();
    await fake.list();
    expect(seen.live.size).toBe(0);
    expect(fake.subscribed()).toBe(false);
    expect(seen.log).toEqual(["+a2@w1", "-a2"]);
  });

  it("skips an agent whose registration Paseo refuses", async () => {
    const fake = fakeSource([
      { id: "bad", provider: "personal-pi", workspaceId: "gone" },
      { id: "ok", provider: "personal-pi", workspaceId: "w1" },
    ]);
    const seen = recorder();
    trackPersonalPiAgents(fake.source, (agent) => {
      if (agent.workspaceId === "gone") throw new Error("Plugin button needs a workspace");
      return seen.add(agent);
    });
    await fake.list();
    expect(seen.log).toEqual(["+ok@w1"]);
  });
});
