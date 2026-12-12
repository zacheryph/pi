import { describe, expect, it } from "vitest";

import type { JiraState } from "../shared/jira.ts";
import type { LiveSubscription, LiveTimers } from "./live.ts";
import { createSignIn, type SignInPhase } from "./sign-in.ts";
import { createTerminalLauncher, NO_WORKSPACE, type TerminalPaseo } from "./terminal.ts";
import { createTicketStore } from "./tickets.ts";
import { ticketsView } from "./tickets-model.ts";

function fakeTimers() {
  const pending = new Map<number, { callback: () => void; ms: number }>();
  let next = 0;
  const timers: LiveTimers = {
    setTimeout(callback, ms) {
      pending.set(++next, { callback, ms });
      return next;
    },
    clearTimeout: (handle) => void pending.delete(handle as number),
  };
  return {
    timers,
    pending,
    /** Run the one timer that is waiting. */
    async fire() {
      const [[id, timer]] = [...pending];
      pending.delete(id);
      timer.callback();
      await settle();
      return timer.ms;
    },
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

const signedOut: JiraState = {
  status: {
    state: "signed-out",
    message: "Jira needs you to sign in.",
    signIn: { command: ["twg", "login"], label: "Sign in to Jira" },
    checkedAt: 1,
  },
  tickets: [],
};
const signedIn: JiraState = {
  status: { state: "ok", message: "", checkedAt: 2 },
  tickets: [
    {
      ticket: {
        key: "WRK-2",
        summary: "A ticket",
        url: "https://example.atlassian.net/browse/WRK-2",
        status: { name: "To Do", category: "new" },
      },
      scopes: ["current", "any"],
    },
  ],
  refreshedAt: 2,
};

function harness(options: { maxMs?: number } = {}) {
  const clock = fakeTimers();
  let open = true;
  let looks = 0;
  const launched: string[][] = [];
  const refreshed: number[] = [];
  let refreshTo: JiraState = signedOut;
  const phases: SignInPhase[] = [];
  let clockNow = 0;
  const signIn = createSignIn({
    launch: async (command) => {
      launched.push([...command]);
      return {
        isOpen: async () => {
          looks += 1;
          clockNow += 2_000;
          return open;
        },
      };
    },
    refresh: async () => {
      refreshed.push(1);
      return refreshTo;
    },
    timers: clock.timers,
    now: () => clockNow,
    ...options,
  });
  signIn.listen(() => phases.push(signIn.get()));
  return {
    signIn,
    clock,
    launched,
    refreshed,
    phases,
    looks: () => looks,
    close: () => (open = false),
    willSignIn: () => (refreshTo = signedIn),
  };
}

describe("signing in to Jira", () => {
  it("runs the command the server named, then waits for the terminal", async () => {
    const h = harness();
    await h.signIn.start(["twg", "login"]);
    expect(h.launched).toEqual([["twg", "login"]]);
    expect(h.signIn.get()).toEqual({ phase: "waiting" });
    expect(h.phases.map((phase) => phase.phase)).toEqual(["opening", "waiting"]);
  });

  it("looks at the terminal, not at Jira, while the user signs in", async () => {
    const h = harness();
    await h.signIn.start(["twg", "login"]);
    await h.clock.fire();
    await h.clock.fire();
    expect(h.looks()).toBe(2);
    expect(h.refreshed).toHaveLength(0);
    expect(h.clock.pending.size).toBe(1);
  });

  it("reads Jira once when the terminal has ended, and is done when it is signed in", async () => {
    const h = harness();
    await h.signIn.start(["twg", "login"]);
    h.willSignIn();
    h.close();
    await h.clock.fire();
    expect(h.refreshed).toHaveLength(1);
    expect(h.signIn.get()).toEqual({ phase: "idle" });
    expect(h.clock.pending.size).toBe(0);
  });

  it("says so when the terminal ended and Jira is still signed out", async () => {
    const h = harness();
    await h.signIn.start(["twg", "login"]);
    h.close();
    await h.clock.fire();
    expect(h.refreshed).toHaveLength(1);
    expect(h.signIn.get()).toEqual({ phase: "unfinished" });
    expect(h.clock.pending.size).toBe(0);
  });

  it("gives up after a while, reading Jira once, even if the terminal stays", async () => {
    const h = harness({ maxMs: 5_000 });
    await h.signIn.start(["twg", "login"]);
    await h.clock.fire();
    await h.clock.fire();
    await h.clock.fire();
    expect(h.refreshed).toHaveLength(1);
    expect(h.clock.pending.size).toBe(0);
  });

  it("reports a terminal it could not open, and lets the user try again", async () => {
    const clock = fakeTimers();
    let fail = true;
    const signIn = createSignIn({
      launch: async () => {
        if (fail) throw new Error("no workspace");
        return { isOpen: async () => true };
      },
      refresh: async () => signedOut,
      timers: clock.timers,
    });
    await signIn.start(["twg", "login"]);
    expect(signIn.get()).toEqual({
      phase: "failed",
      message: "Could not open a terminal: no workspace",
    });
    fail = false;
    await signIn.start(["twg", "login"]);
    expect(signIn.get()).toEqual({ phase: "waiting" });
  });

  it("says so when Jira cannot be read after the terminal ends", async () => {
    const clock = fakeTimers();
    const signIn = createSignIn({
      launch: async () => ({ isOpen: async () => false }),
      refresh: async () => {
        throw new Error("connection closed");
      },
      timers: clock.timers,
    });
    await signIn.start(["twg", "login"]);
    await clock.fire();
    expect(signIn.get()).toEqual({
      phase: "failed",
      message: "Could not read Jira: connection closed",
    });
  });

  it("still waits when the terminal runs but its tab could not be shown", async () => {
    const clock = fakeTimers();
    const signIn = createSignIn({
      launch: async () => ({ isOpen: async () => true, hiddenIn: "pi-personal" }),
      refresh: async () => signedOut,
      timers: clock.timers,
    });
    await signIn.start(["twg", "login"]);
    expect(signIn.get()).toEqual({ phase: "waiting", hiddenIn: "pi-personal" });
  });

  it("starts over when asked again, so an old wait never answers for the new one", async () => {
    const h = harness();
    await h.signIn.start(["twg", "login"]);
    await h.signIn.start(["twg", "login"]);
    expect(h.clock.pending.size).toBe(1);
  });

  it("stops waiting when told to", async () => {
    const h = harness();
    await h.signIn.start(["twg", "login"]);
    h.signIn.stop();
    expect(h.signIn.get()).toEqual({ phase: "idle" });
    expect(h.clock.pending.size).toBe(0);
  });

  it("brings the tickets in with no reload: signed out, then the terminal ends, then ok", async () => {
    // The tickets store and the sign-in share one server: its refresh answers every watcher.
    let send!: (event: JiraState) => void;
    const store = createTicketStore((onEvent) => {
      send = onEvent;
      const handle = (() => undefined) as LiveSubscription;
      Object.defineProperty(handle, "ready", { value: Promise.resolve() });
      return handle;
    });
    send(signedOut);
    expect(ticketsView(store.get().jira, store.get().status, "current", 0).problem?.kind).toBe(
      "signed-out",
    );

    const clock = fakeTimers();
    let open = true;
    let reads = 0;
    const signIn = createSignIn({
      launch: async () => ({ isOpen: async () => open }),
      refresh: async () => {
        reads += 1;
        send(signedIn);
        return signedIn;
      },
      timers: clock.timers,
    });
    await signIn.start(["twg", "login"]);
    await clock.fire();
    expect(reads).toBe(0);
    open = false;
    await clock.fire();

    const view = ticketsView(store.get().jira, store.get().status, "current", 0);
    expect(reads).toBe(1);
    expect(view.problem).toBeNull();
    expect(view.tickets.map((ticket) => ticket.key)).toEqual(["WRK-2"]);
    expect(signIn.get()).toEqual({ phase: "idle" });
    store.stop();
  });
});

describe("opening the sign-in terminal", () => {
  function fakePaseo(
    workspaces: { id: string; name?: string | null; archivingAt?: string | null }[],
  ) {
    const created: Array<Parameters<TerminalPaseo["terminals"]["create"]>[0]> = [];
    const live = new Set<string>();
    const paseo: TerminalPaseo = {
      workspaces: { list: async () => ({ entries: workspaces }) },
      terminals: {
        create: async (options) => {
          created.push(options);
          live.add("t1");
          return { id: "t1" };
        },
        list: async () => ({ entries: [...live].map((id) => ({ id })) }),
      },
    };
    return { paseo, created, live };
  }

  it("runs the command in the most recent workspace and shows the terminal", async () => {
    const { paseo, created, live } = fakePaseo([
      { id: "gone", archivingAt: "2026-12-12T00:00:00Z" },
      { id: "w1" },
      { id: "w2" },
    ]);
    const shown: string[][] = [];
    const launch = createTerminalLauncher(paseo, {
      openTerminal: (workspaceId, terminalId) => shown.push([workspaceId, terminalId]),
    });
    const terminal = await launch(["twg", "login"]);
    expect(created).toEqual([
      { workspaceId: "w1", name: "Sign in to Jira", command: "twg", args: ["login"] },
    ]);
    expect(shown).toEqual([["w1", "t1"]]);
    expect(await terminal.isOpen()).toBe(true);
    live.delete("t1");
    expect(await terminal.isOpen()).toBe(false);
  });

  it("keeps the running login when its tab cannot be shown, and says where it is", async () => {
    const { paseo, created } = fakePaseo([{ id: "w1", name: "pi-personal" }]);
    const launch = createTerminalLauncher(paseo, {
      openTerminal: () => {
        throw new Error("unknown panel");
      },
    });
    const terminal = await launch(["twg", "login"]);
    expect(created).toHaveLength(1);
    expect(terminal.hiddenIn).toBe("pi-personal");
    expect(await terminal.isOpen()).toBe(true);
  });

  it("says so when there is no workspace to run in", async () => {
    const { paseo } = fakePaseo([]);
    const launch = createTerminalLauncher(paseo, { openTerminal: () => undefined });
    await expect(launch(["twg", "login"])).rejects.toThrow(NO_WORKSPACE);
  });

  it("refuses an empty command", async () => {
    const { paseo } = fakePaseo([{ id: "w1" }]);
    const launch = createTerminalLauncher(paseo, { openTerminal: () => undefined });
    await expect(launch([])).rejects.toThrow(/no command/);
  });
});
