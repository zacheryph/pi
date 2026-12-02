import { describe, expect, it, vi } from "vitest";

import {
  AGENT_PAGE,
  trackPersonalPiAgents,
  type AgentFacts,
  type AgentPage,
  type AgentSource,
} from "./agents.js";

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
  it("never brings back an agent removed before the list arrived", async () => {
    const fake = fakeSource([
      { id: "a1", provider: "personal-pi", workspaceId: "w1" },
      { id: "a2", provider: "personal-pi", workspaceId: "w1" },
    ]);
    const seen = recorder();
    trackPersonalPiAgents(fake.source, (agent) => seen.add(agent));
    fake.update({ kind: "remove", agentId: "a1" });
    // An update newer than the list moved a2: the list's older snapshot does not undo it.
    fake.update({
      kind: "upsert",
      agent: { id: "a2", provider: "personal-pi", workspaceId: "w9" },
    });
    await fake.list();
    expect(seen.log).toEqual(["+a2@w9"]);
    expect([...seen.live]).toEqual([["a2", "w9"]]);
  });

  it("reads every page of the list", async () => {
    const pages: Record<string, AgentPage> = {
      first: {
        entries: [{ agent: { id: "a1", provider: "personal-pi", workspaceId: "w1" } }],
        pageInfo: { nextCursor: "c2", hasMore: true },
      },
      c2: {
        entries: [{ agent: { id: "a2", provider: "personal-pi", workspaceId: "w1" } }],
        pageInfo: { nextCursor: "c3", hasMore: true },
      },
      c3: {
        entries: [{ agent: { id: "a3", provider: "personal-pi", workspaceId: "w2" } }],
        pageInfo: { nextCursor: null, hasMore: false },
      },
    };
    const asked: unknown[] = [];
    const source: AgentSource = {
      agents: {
        list: async (options) => {
          asked.push(options);
          return pages[options?.page?.cursor ?? "first"]!;
        },
        subscribe: () => () => undefined,
      },
    };
    const seen = recorder();
    trackPersonalPiAgents(source, (agent) => seen.add(agent));
    await vi.waitFor(() => expect(seen.log).toEqual(["+a1@w1", "+a2@w1", "+a3@w2"]));
    expect(asked).toEqual([
      { page: { limit: AGENT_PAGE } },
      { page: { limit: AGENT_PAGE, cursor: "c2" } },
      { page: { limit: AGENT_PAGE, cursor: "c3" } },
    ]);
  });
});
