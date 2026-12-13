import { describe, expect, it, vi } from "vitest";

import { DEFAULT_JIRA_SETTINGS, type JiraSettings, type JiraState } from "../shared/jira.ts";
import { linkStateSchema, type LinkState } from "../shared/links.ts";
import { createAgentFeed } from "./agents.ts";
import { createWorkHub } from "./hub.ts";
import { createJiraService } from "./jira/service.ts";
import { fakeTwg } from "./jira/fake-twg.ts";
import { createTwgClient } from "./jira/twg.ts";
import { createLinkFeed, type LinkJira } from "./links.ts";
import { serveWork, type WorkRpcServer } from "./serve.ts";
import { agent, fakePaseo, pullRequest, workspace } from "./test-paseo.ts";
import { createWorkspaceFeed } from "./workspaces.ts";

type Handler = (input: unknown, context: unknown) => unknown;

/** A Jira that holds the given tickets and settings, and counts how often it is read. */
function fakeJira(settings: Partial<JiraSettings> = {}, keys: string[] = []) {
  const listeners = new Set<(state: JiraState) => void>();
  const values: JiraSettings = { ...DEFAULT_JIRA_SETTINGS, ...settings };
  const calls = { ready: 0, watch: 0, refresh: 0 };
  let tickets = keys;
  const state = (): JiraState => ({
    status: { state: "ok", message: "", checkedAt: 0 },
    tickets: tickets.map((key) => ({
      ticket: {
        key,
        summary: key,
        url: `https://j/${key}`,
        status: { name: "To Do", category: "new" },
      },
      scopes: ["any"],
    })),
  });
  const jira: LinkJira = {
    state,
    settings: () => values,
    ready: async () => {
      calls.ready += 1;
      return { settings: values, error: null };
    },
    listen(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return {
    jira,
    calls,
    setTickets(next: string[]) {
      tickets = next;
      for (const listener of listeners) listener(state());
    },
  };
}

function setup(jiraSettings: Partial<JiraSettings> = { projectKeys: ["WRK"] }) {
  const paseo = fakePaseo(
    [
      agent("a", {
        workspaceId: "w1",
        metadata: { "work.ticket": "WRK-3" } as never,
      }),
      agent("b", { workspaceId: "w2" }),
    ],
    [workspace("w1", pullRequest(7)), workspace("w2", pullRequest(8), { branch: "wrk-4-x" })],
  );
  const feed = createAgentFeed();
  const workspaces = createWorkspaceFeed();
  const hub = createWorkHub({ feed, workspaces, sources: [] });
  const jira = fakeJira(jiraSettings);
  const links = createLinkFeed({ feed, workspaces, jira: jira.jira });
  return { paseo, feed, workspaces, hub, jira, links };
}

describe("the link feed", () => {
  it("links agents, workspaces and pull requests once the feeds are in", async () => {
    const { paseo, hub, links } = setup();
    links.start();
    const held = hub.watch(paseo.api, () => undefined);
    await held.ready;
    const state = links.state();
    expect(linkStateSchema.safeParse(state).success).toBe(true);
    expect(state.agents.map((each) => [each.id, each.key, each.via])).toEqual([
      ["a", "WRK-3", "metadata"],
      ["b", "WRK-4", "branch"],
    ]);
    expect(state.prs.map((each) => [each.number, each.keys])).toEqual([
      [7, ["WRK-3"]],
      [8, ["WRK-4"]],
    ]);
    expect(state.workspaces.map((each) => each.id)).toEqual(["w1", "w2"]);
    held.release();
  });

  it("changes when an agent's title does, and when a pull request merges or closes", async () => {
    const { paseo, hub, links } = setup();
    links.start();
    const seen: LinkState[] = [];
    links.listen((state) => seen.push(state));
    const held = hub.watch(paseo.api, () => undefined);
    await held.ready;
    const before = seen.length;
    paseo.upsert(agent("c", { workspaceId: "w3", title: "wrk-9: look" }));
    expect(links.state().agents.some((each) => each.id === "c" && each.key === "WRK-9")).toBe(true);
    paseo.upsertWorkspace(
      workspace("w2", pullRequest(8, { state: "merged", isMerged: true }), { branch: "wrk-4-x" }),
    );
    // A merged pull request stays linked, last, and says so.
    expect(links.state().prs.map((each) => [each.number, each.state])).toEqual([
      [7, "open"],
      [8, "merged"],
    ]);
    expect(seen.length).toBeGreaterThan(before);
    paseo.upsertWorkspace(
      workspace("w2", pullRequest(8, { state: "closed" }), { branch: "wrk-4-x" }),
    );
    expect(links.state().prs.map((each) => each.number)).toEqual([7]);
    held.release();
  });

  it("does not announce a change that changes nothing", async () => {
    const { paseo, hub, links } = setup();
    links.start();
    const held = hub.watch(paseo.api, () => undefined);
    await held.ready;
    const seen: LinkState[] = [];
    links.listen((state) => seen.push(state));
    paseo.upsert(agent("zzz", { workspaceId: "w9", title: "nothing to see" }));
    expect(seen).toEqual([]);
    held.release();
  });

  it("knows projects from the tickets read, and never reads Jira", async () => {
    const { paseo, hub, jira, links } = setup({});
    links.start();
    const held = hub.watch(paseo.api, () => undefined);
    await held.ready;
    // The metadata key's own project is known, so WRK links the branch-named agent too.
    expect(links.state().agents.map((each) => each.id)).toEqual(["a", "b"]);
    // Without that, nothing names WRK until a ticket of it has been read.
    paseo.upsert(agent("a", { workspaceId: "w1", metadata: { "work.ticket": "ZED-1" } as never }));
    expect(links.state().agents.map((each) => each.id)).toEqual(["a"]);
    jira.setTickets(["WRK-1"]);
    expect(links.state().agents.map((each) => each.id)).toEqual(["b", "a"]);
    expect(jira.calls).toEqual({ ready: 1, watch: 0, refresh: 0 });
    held.release();
  });

  it("links nothing while Jira is switched off", async () => {
    const { paseo, hub, links } = setup({ enabled: false, projectKeys: ["WRK"] });
    links.start();
    const held = hub.watch(paseo.api, () => undefined);
    await held.ready;
    expect(links.state()).toEqual({ agents: [], prs: [], workspaces: [] });
    held.release();
  });

  it("links nothing until the settings are read, so Jira switched off never shows a link", async () => {
    const { paseo, hub, jira, links } = setup({ enabled: false, projectKeys: ["WRK"] });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const real = jira.jira.ready;
    jira.jira.ready = async () => {
      await gate;
      return real();
    };
    const seen: LinkState[] = [];
    links.listen((state) => seen.push(state));
    links.start();
    const held = hub.watch(paseo.api, () => undefined);
    await held.ready;
    // The defaults say Jira is on and nothing names a project: still nothing is announced.
    expect(links.state()).toEqual({ agents: [], prs: [], workspaces: [] });
    expect(seen).toEqual([]);
    release();
    await vi.waitFor(() => expect(jira.calls.ready).toBe(1));
    await Promise.resolve();
    expect(seen).toEqual([]);
    held.release();

    // With Jira on, the links arrive once the settings are in.
    const on = setup();
    let open!: () => void;
    const wait = new Promise<void>((resolve) => (open = resolve));
    const ready = on.jira.jira.ready;
    on.jira.jira.ready = async () => {
      await wait;
      return ready();
    };
    on.links.start();
    const second = on.hub.watch(on.paseo.api, () => undefined);
    await second.ready;
    expect(on.links.state().agents).toEqual([]);
    open();
    await vi.waitFor(() => expect(on.links.state().agents.length).toBe(2));
    second.release();
  });

  it("stops announcing once closed", async () => {
    const { paseo, hub, links } = setup();
    links.start();
    const held = hub.watch(paseo.api, () => undefined);
    await held.ready;
    const seen: LinkState[] = [];
    links.listen((state) => seen.push(state));
    links.close();
    paseo.upsert(agent("c", { workspaceId: "w3", title: "WRK-9" }));
    expect(seen).toEqual([]);
    held.release();
  });
});

describe("work.links", () => {
  function served() {
    const parts = setup();
    const handlers = new Map<string, Handler>();
    const server = {
      handle: (contract: { name: string }, handler: Handler) =>
        void handlers.set(contract.name, handler),
    } as unknown as WorkRpcServer;
    serveWork(server, parts.hub, undefined, parts.links);
    return { ...parts, handlers };
  }

  it("pushes the state to a subscriber, then each change, and lets go on abort", async () => {
    const { paseo, hub, handlers } = served();
    expect(handlers.has("work.links")).toBe(true);
    const pushed: LinkState[] = [];
    const controller = new AbortController();
    const done = handlers.get("work.links")!(
      {},
      {
        paseo: paseo.api,
        signal: controller.signal,
        push: async (state: LinkState) => void pushed.push(state),
      },
    ) as Promise<void>;
    await vi.waitFor(() =>
      expect(pushed.at(-1)?.agents.map((each) => each.id)).toEqual(["a", "b"]),
    );
    for (const state of pushed) expect(linkStateSchema.safeParse(state).success).toBe(true);
    expect(hub.watchers()).toBe(1);
    paseo.upsert(agent("c", { workspaceId: "w3", title: "WRK-9" }));
    await vi.waitFor(() => expect(pushed.at(-1)?.agents.map((each) => each.id)).toContain("c"));
    controller.abort();
    await done;
    expect(hub.watchers()).toBe(0);
  });

  it("is not served without a link feed", () => {
    const { hub } = setup();
    const handlers = new Map<string, Handler>();
    serveWork(
      { handle: (c: { name: string }, h: Handler) => void handlers.set(c.name, h) } as never,
      hub,
    );
    expect(handlers.has("work.links")).toBe(false);
  });
});

describe("the real Jira service", () => {
  it("listen hears the state without being a reason to read", async () => {
    const twg = fakeTwg();
    const jira = createJiraService({
      client: createTwgClient({ run: twg.run, config: () => DEFAULT_JIRA_SETTINGS }),
      settings: {
        read: async () => ({ status: "ready", values: DEFAULT_JIRA_SETTINGS }),
        subscribe: () => () => undefined,
      },
    });
    const heard: JiraState[] = [];
    const off = jira.listen((state) => heard.push(state));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(jira.holders()).toBe(0);
    expect(twg.calls).toEqual([]);
    expect(heard).toEqual([]);
    // Someone watching reads Jira once, and the passive listener hears it too.
    const release = jira.watch(() => undefined);
    await vi.waitFor(() => expect(heard.at(-1)?.status.state).toBe("ok"));
    release();
    off();
    jira.close();
  });
});
