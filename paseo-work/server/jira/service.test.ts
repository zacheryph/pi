import { describe, expect, it } from "vitest";

import {
  DEFAULT_JIRA_SETTINGS,
  jiraSettings,
  unknownPlaceholders,
  type JiraSettings,
  type JiraState,
  type JiraTicket,
  type SprintScope,
} from "../../shared/jira.ts";
import { fakeTwg, FIXTURES, ok } from "./fake-twg.ts";
import { createJiraService, MIN_GAP_MS, type SettingsSource } from "./service.ts";
import { createTwgClient } from "./twg.ts";
import { JiraError, type JiraClient } from "./types.ts";

const MINUTE = 60_000;

/** A clock and timers a test steps by hand. */
function clock() {
  let now = 1_000_000;
  const pending: Array<{ at: number; callback: () => void; id: number }> = [];
  let ids = 0;
  return {
    now: () => now,
    timers: {
      setTimeout(callback: () => void, ms: number) {
        const id = ++ids;
        pending.push({ at: now + ms, callback, id });
        return id;
      },
      clearTimeout(handle: unknown) {
        const at = pending.findIndex((each) => each.id === handle);
        if (at >= 0) pending.splice(at, 1);
      },
    },
    /** How long until the one timer that is set, or null. */
    nextIn: () => (pending.length ? pending[0]!.at - now : null),
    timersSet: () => pending.length,
    /** Move time on and run the timers that fall due. */
    async advance(ms: number) {
      now += ms;
      for (const due of pending.filter((each) => each.at <= now)) {
        pending.splice(pending.indexOf(due), 1);
        due.callback();
      }
      await settle();
    },
    tick(ms: number) {
      now += ms;
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

function settingsSource(initial: Partial<JiraSettings> = {}) {
  let values: JiraSettings = { ...DEFAULT_JIRA_SETTINGS, ...initial };
  let invalid: string | null = null;
  const listeners = new Set<() => void | Promise<void>>();
  const source: SettingsSource = {
    read: async () =>
      invalid ? { status: "invalid", error: invalid } : { status: "ready", values },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return {
    source,
    async change(next: Partial<JiraSettings>, error: string | null = null) {
      values = { ...values, ...next };
      invalid = error;
      for (const listener of listeners) await listener();
    },
  };
}

function setup(options: { client: JiraClient }) {
  const time = clock();
  const settings = settingsSource();
  const service = createJiraService({
    client: options.client,
    settings: settings.source,
    now: time.now,
    timers: time.timers,
  });
  return { time, settings, service };
}

function setupTwg(options: { settings?: Partial<JiraSettings> } = {}) {
  const twg = fakeTwg();
  const time = clock();
  const settings = settingsSource(options.settings);
  const holder: { service?: ReturnType<typeof createJiraService> } = {};
  const client = createTwgClient({
    run: twg.run,
    config: () => holder.service?.settings() ?? DEFAULT_JIRA_SETTINGS,
  });
  const service = createJiraService({
    client,
    settings: settings.source,
    now: time.now,
    timers: time.timers,
  });
  holder.service = service;
  return { twg, time, settings, service };
}

const keys = (state: JiraState) => state.tickets.map((entry) => entry.ticket.key);
const inScope = (state: JiraState, scope: SprintScope) =>
  state.tickets.filter((entry) => entry.scopes.includes(scope)).map((entry) => entry.ticket.key);

describe("the jira service", () => {
  it("serves current, next and all tickets once a client watches, each in its lists", async () => {
    const { service, twg } = setupTwg();
    const states: JiraState[] = [];
    const release = service.watch((state) => states.push(state));
    expect(states[0]!.status.state).toBe("loading");
    await settle();
    const state = states.at(-1)!;
    expect(state.status).toMatchObject({ state: "ok" });
    expect(inScope(state, "current")).toEqual(["WRK-2", "WRK-3", "WRK-4"]);
    expect(inScope(state, "next")).toEqual(["WRK-5", "WRK-6"]);
    expect(inScope(state, "any")).toContain("WRK-8");
    expect(keys(state).filter((key) => key === "WRK-2")).toHaveLength(1);
    expect(state.tickets.find((entry) => entry.ticket.key === "WRK-5")?.ticket).toMatchObject({
      status: { name: "To Do" },
      priority: "Medium",
      sprint: { name: "WRK Sprint 2" },
      url: expect.stringContaining("WRK-5"),
    });
    expect(state.refreshedAt).toBeTypeOf("number");
    expect(twg.calls.length).toBeGreaterThan(0);
    release();
  });

  it("reads nothing while nobody watches, and stops when the last watcher leaves", async () => {
    const { service, twg, time } = setupTwg();
    await settle();
    expect(twg.calls).toEqual([]);
    expect(time.timersSet()).toBe(0);
    const release = service.watch(() => undefined);
    await settle();
    const calls = twg.calls.length;
    expect(time.nextIn()).toBe(5 * MINUTE);
    release();
    expect(time.timersSet()).toBe(0);
    await time.advance(60 * MINUTE);
    expect(twg.calls.length).toBe(calls);
  });

  it("refreshes on the interval while watched", async () => {
    const { service, twg, time } = setupTwg({ settings: { refreshMinutes: 2 } });
    service.watch(() => undefined);
    await settle();
    const first = twg.calls.length;
    await time.advance(2 * MINUTE);
    // Three lists; the sprint field is already known.
    expect(twg.calls.length).toBe(first + 3);
    expect(time.nextIn()).toBe(2 * MINUTE);
  });

  it("a second watcher gets the cache without a new read", async () => {
    const { service, twg, time } = setupTwg();
    const first = service.watch(() => undefined);
    await settle();
    const calls = twg.calls.length;
    const seen: JiraState[] = [];
    service.watch((state) => seen.push(state));
    await settle();
    expect(seen[0]!.status.state).toBe("ok");
    expect(twg.calls.length).toBe(calls);
    expect(service.holders()).toBe(2);
    first();
    expect(time.timersSet()).toBe(1);
  });

  it("refreshes on demand, joins a read that is running and spares twg right after one", async () => {
    const { service, twg, time } = setupTwg();
    const first = await service.refresh();
    expect(first.status.state).toBe("ok");
    const calls = twg.calls.length;
    await service.refresh();
    expect(twg.calls.length).toBe(calls);
    time.tick(MIN_GAP_MS);
    const [a, b] = await Promise.all([service.refresh(), service.refresh()]);
    expect(a).toBe(b);
    expect(twg.calls.length).toBe(calls + calls - 1);
  });

  it("with twg missing, sends a status and does not loop", async () => {
    const { service, twg, time } = setupTwg();
    twg.override = { kind: "missing" };
    const states: JiraState[] = [];
    service.watch((state) => states.push(state));
    await settle();
    expect(states.at(-1)!.status).toMatchObject({ state: "missing" });
    expect(states.at(-1)!.tickets).toEqual([]);
    expect(twg.calls).toHaveLength(1);
    await settle();
    expect(twg.calls).toHaveLength(1);
    // The next try is the normal interval, not sooner.
    expect(time.nextIn()).toBe(5 * MINUTE);
    await time.advance(5 * MINUTE - 1);
    expect(twg.calls).toHaveLength(1);
    await time.advance(1);
    expect(twg.calls).toHaveLength(2);
  });

  it("signed out is a status too; signing in and refreshing brings the tickets in", async () => {
    const { service, twg, time } = setupTwg();
    twg.override = { kind: "exit", code: 1, stdout: FIXTURES.signedOut, stderr: "" };
    const states: JiraState[] = [];
    service.watch((state) => states.push(state));
    await settle();
    expect(states.at(-1)!.status).toMatchObject({
      state: "signed-out",
      message: expect.stringContaining("twg login"),
    });
    twg.override = null;
    // Signing in takes a moment less than MIN_GAP_MS after the read that found it signed out:
    // the refresh must still read, not answer "signed out" from the cache.
    time.tick(MIN_GAP_MS - 1000);
    const after = await service.refresh();
    expect(after.status.state).toBe("ok");
    expect(inScope(after, "current")).toHaveLength(3);
    expect(states.at(-1)!.status.state).toBe("ok");
  });

  it("a timeout and bad JSON become errors, and repeated errors back off", async () => {
    const { service, twg, time } = setupTwg();
    twg.override = { kind: "timeout" };
    service.watch(() => undefined);
    await settle();
    expect(service.state().status).toMatchObject({ state: "error" });
    expect(time.nextIn()).toBe(5 * MINUTE);
    await time.advance(5 * MINUTE);
    expect(time.nextIn()).toBe(10 * MINUTE);
    twg.override = ok("not json");
    await time.advance(10 * MINUTE);
    expect(service.state().status.message).toContain("not JSON");
    expect(time.nextIn()).toBe(20 * MINUTE);
    for (let i = 0; i < 6; i++) await time.advance(time.nextIn()!);
    expect(time.nextIn()).toBe(40 * MINUTE);
    twg.override = null;
    await time.advance(40 * MINUTE);
    expect(service.state().status.state).toBe("ok");
    expect(time.nextIn()).toBe(5 * MINUTE);
  });

  it("keeps the last tickets while a later read fails", async () => {
    const { service, twg, time } = setupTwg();
    service.watch(() => undefined);
    await settle();
    const before = keys(service.state());
    twg.override = { kind: "timeout" };
    await time.advance(5 * MINUTE);
    expect(service.state().status.state).toBe("error");
    expect(keys(service.state())).toEqual(before);
  });

  it("stops at the first failing list instead of running the rest", async () => {
    const calls: SprintScope[] = [];
    const client: JiraClient = {
      async myTickets({ sprint }) {
        calls.push(sprint);
        throw new JiraError("signed-out", "Sign in.");
      },
      ticket: async () => {
        throw new Error("unused");
      },
    };
    const { service } = setup({ client });
    await service.refresh();
    expect(calls).toEqual(["current"]);
  });

  it("a client that is not twg works the same", async () => {
    const ticket = (key: string): JiraTicket => ({
      key,
      summary: key,
      url: `https://jira/${key}`,
      status: { name: "Open", category: "new" },
    });
    const client: JiraClient = {
      myTickets: async ({ sprint }) => ({
        tickets: sprint === "next" ? [ticket("B-1")] : [ticket("A-1")],
        truncated: false,
      }),
      ticket: async () => {
        throw new Error("unused");
      },
    };
    const { service } = setup({ client });
    const state = await service.refresh();
    expect(state.tickets.map((entry) => [entry.ticket.key, entry.scopes])).toEqual([
      ["A-1", ["current", "any"]],
      ["B-1", ["next"]],
    ]);
  });

  it("only errors back off: a signed-out or missing twg waits the plain interval, however often", async () => {
    const { service, twg, time } = setupTwg();
    twg.override = { kind: "exit", code: 1, stdout: FIXTURES.signedOut, stderr: "" };
    service.watch(() => undefined);
    await settle();
    for (let i = 0; i < 3; i++) {
      expect(time.nextIn()).toBe(5 * MINUTE);
      await time.advance(5 * MINUTE);
    }
    twg.override = { kind: "missing" };
    await time.advance(5 * MINUTE);
    expect(service.state().status.state).toBe("missing");
    expect(time.nextIn()).toBe(5 * MINUTE);
  });

  it("tells the client how to sign in, only while signed out", async () => {
    const { service, twg, time } = setupTwg();
    twg.override = { kind: "exit", code: 1, stdout: FIXTURES.signedOut, stderr: "" };
    const signedOut = await service.refresh();
    expect(signedOut.status.signIn).toEqual({
      command: ["twg", "login"],
      label: "Sign in to Jira",
    });
    twg.override = null;
    time.tick(MIN_GAP_MS);
    expect((await service.refresh()).status.signIn).toBeUndefined();
  });

  it("says when a list reached the most a read brings", async () => {
    const client: JiraClient = {
      myTickets: async () => ({ tickets: [], truncated: true }),
      ticket: async () => {
        throw new Error("unused");
      },
    };
    const { service } = setup({ client });
    const state = await service.refresh();
    expect(state.truncated).toBe(true);
    expect(state.status).toMatchObject({ state: "ok", message: expect.stringContaining("100") });
  });

  it("cancels a read when the settings change, and the next one starts after it has exited", async () => {
    const { service, twg, settings } = setupTwg();
    twg.hang = true;
    service.watch(() => undefined);
    await settle();
    expect(twg.running).toBe(1);
    twg.hang = false;
    await settings.change({ refreshMinutes: 10 });
    await settle();
    expect(twg.peak).toBe(1);
    expect(twg.running).toBe(0);
    expect(service.state().status.state).toBe("ok");
  });

  it("cancels a read that is running when it closes", async () => {
    const { service, twg } = setupTwg();
    twg.hang = true;
    service.watch(() => undefined);
    await settle();
    expect(twg.running).toBe(1);
    service.close();
    await settle();
    expect(twg.running).toBe(0);
  });

  describe("settings", () => {
    it("reads nothing while disabled, and says so", async () => {
      const { service, twg } = setupTwg({ settings: { enabled: false } });
      const seen: JiraState[] = [];
      service.watch((state) => seen.push(state));
      await settle();
      expect(twg.calls).toEqual([]);
      expect(seen.map((state) => state.status.state)).toEqual(["loading", "disabled"]);
      expect(service.state().status.state).toBe("disabled");
      expect((await service.refresh()).status.state).toBe("disabled");
      expect(twg.calls).toEqual([]);
    });

    it("turning it off drops the tickets, turning it on reads them", async () => {
      const { service, twg, settings, time } = setupTwg();
      service.watch(() => undefined);
      await settle();
      expect(service.state().tickets.length).toBeGreaterThan(0);
      await settings.change({ enabled: false });
      await settle();
      expect(service.state()).toMatchObject({ tickets: [], status: { state: "disabled" } });
      expect(time.timersSet()).toBe(0);
      const calls = twg.calls.length;
      await settings.change({ enabled: true });
      await settle();
      expect(twg.calls.length).toBeGreaterThan(calls);
      expect(service.state().status.state).toBe("ok");
    });

    it("applies new project keys and a new interval at once", async () => {
      const { service, twg, settings, time } = setupTwg();
      service.watch(() => undefined);
      await settle();
      await settings.change({ projectKeys: ["WRK"], refreshMinutes: 10 });
      await settle();
      expect(twg.jql().at(-1)).toContain('project in ("WRK")');
      expect(time.nextIn()).toBe(10 * MINUTE);
    });

    it("reports invalid settings as an error status without reading", async () => {
      const { service, twg, settings } = setupTwg();
      service.watch(() => undefined);
      await settle();
      const calls = twg.calls.length;
      await settings.change({}, "refreshMinutes: too small");
      await settle();
      expect(service.state().status).toMatchObject({
        state: "error",
        message: expect.stringContaining("settings are invalid"),
      });
      expect(twg.calls.length).toBe(calls);
    });

    it("close stops everything", async () => {
      const { service, twg, time } = setupTwg();
      service.watch(() => undefined);
      await settle();
      service.close();
      expect(time.timersSet()).toBe(0);
      const calls = twg.calls.length;
      await time.advance(60 * MINUTE);
      expect(twg.calls.length).toBe(calls);
    });
  });
});

describe("the settings schema", () => {
  const parse = (value: unknown) => jiraSettings.schema.safeParse(value);

  it("fills every default", () => {
    expect(parse({})).toMatchObject({
      success: true,
      data: {
        enabled: true,
        site: "",
        projectKeys: [],
        refreshMinutes: 5,
        sprintField: "",
        promptTemplate: expect.stringContaining("{{key}}"),
      },
    });
  });

  it("holds nothing secret", () => {
    expect(Object.keys(DEFAULT_JIRA_SETTINGS).join(" ")).not.toMatch(
      /token|secret|password|key\b/i,
    );
  });

  it("accepts a good configuration", () => {
    expect(
      parse({
        site: "team.atlassian.net",
        projectKeys: ["WRK", "ab_1"],
        refreshMinutes: 15,
        sprintField: "customfield_10020",
        promptTemplate: "Do {{key}}: {{summary}} {{ url }}",
      }).success,
    ).toBe(true);
  });

  it("rejects what could not work or could break the query", () => {
    expect(parse({ refreshMinutes: 0 }).success).toBe(false);
    expect(parse({ refreshMinutes: 2.5 }).success).toBe(false);
    expect(parse({ refreshMinutes: 500 }).success).toBe(false);
    expect(parse({ projectKeys: ["WRK) OR (1=1"] }).success).toBe(false);
    expect(parse({ site: "--profile evil" }).success).toBe(false);
    expect(parse({ sprintField: "sprint" }).success).toBe(false);
    expect(parse({ promptTemplate: "" }).success).toBe(false);
    expect(parse({ promptTemplate: "Do {{ticket}}" }).success).toBe(false);
  });

  it("names the placeholders it does not know", () => {
    expect(unknownPlaceholders("{{key}} {{ nope }} {{nope}} {{url}}")).toEqual(["nope"]);
  });
});
