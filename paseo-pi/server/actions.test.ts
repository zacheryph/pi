import { describe, expect, it } from "vitest";

import { manualTimers } from "../pi/test-utils/bus.js";
import { actionsRun, formsAnswer } from "../shared/actions-rpc.js";
import type { ProviderMessage } from "../shared/channel-protocol.js";
import { createActionRouter, formsOf, serveActions, type ActionsRpcServer } from "./actions.js";
import { createViewStore } from "./views.js";

/** A session whose channel records what it is sent; `connected: false` refuses every send. */
function channel(connected = true) {
  const sent: ProviderMessage[] = [];
  return {
    sent,
    send: (message: ProviderMessage) => {
      if (!connected) return false;
      sent.push(message);
      return true;
    },
    /** The id of the last request sent. */
    last: () => (sent.at(-1) as { requestId: string }).requestId,
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe("the action router", () => {
  it("sends an action to the session's channel and answers with the result that names it", async () => {
    const router = createActionRouter();
    const one = channel();
    router.open("s1", "agent-1", one.send);
    const running = router.run({ agentId: "agent-1" }, "todo.unblock", { key: "k", text: "8" });
    expect(one.sent).toEqual([
      {
        type: "action",
        requestId: expect.any(String),
        action: "todo.unblock",
        args: { key: "k", text: "8" },
      },
    ]);
    // An answer to another request, or from another session, settles nothing.
    router.message("s1", { type: "action.result", requestId: "other", ok: true });
    router.message("s2", { type: "action.result", requestId: one.last(), ok: true });
    router.message("s1", { type: "views", views: [] });
    router.message("s1", {
      type: "action.result",
      requestId: one.last(),
      ok: true,
      result: { unblocked: "k" },
    });
    expect(await running).toEqual({ ok: true, result: { unblocked: "k" } });
    // A second answer to the same request is ignored.
    router.message("s1", { type: "action.result", requestId: one.last(), ok: false, error: "x" });
  });

  it("sends a form answer, or `null` to decline, and passes the action's failure on", async () => {
    const router = createActionRouter();
    const one = channel();
    router.open("s1", null, one.send);
    const answered = router.answer({ sessionId: "s1" }, "call-1", { answers: [] });
    expect(one.sent.at(-1)).toEqual({
      type: "form.answer",
      requestId: one.last(),
      questionnaireId: "call-1",
      answer: { answers: [] },
    });
    router.message("s1", { type: "action.result", requestId: one.last(), ok: true });
    expect(await answered).toEqual({ ok: true });

    const declined = router.answer({ sessionId: "s1" }, "call-1", null);
    expect(one.sent.at(-1)).toMatchObject({ type: "form.answer", answer: null });
    router.message("s1", {
      type: "action.result",
      requestId: one.last(),
      ok: false,
      error: 'Questionnaire "call-1" is no longer open.',
    });
    expect(await declined).toEqual({
      ok: false,
      code: "failed",
      error: 'Questionnaire "call-1" is no longer open.',
    });
  });

  it("finds no session for an unknown agent, and none that is not connected", async () => {
    const router = createActionRouter();
    expect(await router.run({ agentId: "agent-9" }, "todo.unblock")).toEqual({
      ok: false,
      code: "not-running",
      error: "Agent agent-9 has no running Personal Pi session.",
    });
    router.open("s1", "agent-1", channel(false).send);
    expect(await router.run({ agentId: "agent-1" }, "todo.unblock")).toEqual({
      ok: false,
      code: "unavailable",
      error:
        "Agent agent-1's Pi is not connected to Personal Pi now; try again once it has started.",
    });
    // Both names must agree.
    expect(await router.run({ agentId: "agent-1", sessionId: "s2" }, "a.b")).toMatchObject({
      code: "not-running",
    });
    expect(await router.run({ agentId: "agent-2", sessionId: "s1" }, "a.b")).toEqual({
      ok: false,
      code: "not-running",
      error: "Session s1 is not agent agent-2's: it is agent agent-1's.",
    });
    router.close("s1");
    expect(await router.run({ sessionId: "s1" }, "a.b")).toEqual({
      ok: false,
      code: "not-running",
      error: "Session s1 has no running Personal Pi session.",
    });
  });

  it("names an agent's latest session", async () => {
    const router = createActionRouter();
    const older = channel();
    const newer = channel();
    router.open("s1", "agent-1", older.send);
    router.open("s2", "agent-1", newer.send);
    void router.run({ agentId: "agent-1" }, "a.b");
    expect(older.sent).toEqual([]);
    expect(newer.sent).toHaveLength(1);
    // Opened again, the first is the latest.
    router.open("s1", "agent-1", older.send);
    void router.run({ agentId: "agent-1" }, "a.b");
    expect(older.sent).toHaveLength(1);
  });

  it("times out a request Pi does not answer, and ignores a late answer", async () => {
    const timers = manualTimers();
    const router = createActionRouter({ timeoutMs: 1_000, timers });
    const one = channel();
    router.open("s1", "agent-1", one.send);
    let outcome: unknown;
    void router.run({ agentId: "agent-1" }, "git.attention-dismiss").then((value) => {
      outcome = value;
    });
    timers.advance(999);
    await flush();
    expect(outcome).toBeUndefined();
    timers.advance(1);
    await flush();
    expect(outcome).toEqual({
      ok: false,
      code: "timeout",
      error: 'Pi did not answer "git.attention-dismiss" within 1 s; it may still have run.',
    });
    router.message("s1", { type: "action.result", requestId: one.last(), ok: true });
    expect(timers.pending()).toBe(0);
  });

  it("loses what waits when the connection ends, a successor connects or the session closes", async () => {
    const timers = manualTimers();
    const router = createActionRouter({ timers });
    router.open("s1", "agent-1", channel().send);
    router.open("s2", "agent-2", channel().send);
    const ended = router.run({ sessionId: "s1" }, "a.b");
    const other = router.run({ sessionId: "s2" }, "a.b");
    router.ended("s1");
    expect(await ended).toEqual({
      ok: false,
      code: "lost",
      error: "The connection to Pi ended before it answered; the action may have run.",
    });
    const replaced = router.run({ sessionId: "s1" }, "a.b");
    router.connected("s1");
    expect(await replaced).toMatchObject({
      code: "lost",
      error: expect.stringMatching(/reloaded/),
    });
    const closed = router.run({ sessionId: "s1" }, "a.b");
    router.close("s1");
    expect(await closed).toMatchObject({ code: "lost", error: expect.stringMatching(/closed/) });
    // The other session's request still waits, on its own timer only.
    expect(timers.pending()).toBe(1);
    router.close("s2");
    await other;
    expect(timers.pending()).toBe(0);
  });

  it("answers `unavailable` when the channel throws as it is written", async () => {
    const router = createActionRouter();
    router.open("s1", "agent-1", () => {
      throw new Error("EPIPE");
    });
    expect(await router.run({ agentId: "agent-1" }, "a.b")).toMatchObject({ code: "unavailable" });
  });
});

/** A plugin server that keeps each handler by its contract's name, and parses input as Paseo does. */
function rpcServer() {
  const handlers = new Map<string, (input: unknown) => unknown>();
  const contracts = new Map<string, { input: { parse(value: unknown): unknown } }>();
  const server = {
    handle(contract: { name: string; input: { parse(value: unknown): unknown } }, handler: never) {
      contracts.set(contract.name, contract);
      handlers.set(contract.name, handler);
    },
  } as unknown as ActionsRpcServer;
  return {
    server,
    call: (name: string, input: unknown, context: unknown = { paseo: {} }) =>
      (handlers.get(name) as (input: unknown, context: unknown) => unknown)(
        contracts.get(name)!.input.parse(input),
        context,
      ),
    /** Subscribe as a client would: the events it hears, and its release. */
    subscribe(name: string, input: unknown) {
      const events: unknown[] = [];
      const abort = new AbortController();
      const handler = handlers.get(name) as (input: unknown, context: unknown) => unknown;
      handler(contracts.get(name)!.input.parse(input), {
        push: async (event: unknown) => {
          if (!abort.signal.aborted) events.push(event);
        },
        signal: abort.signal,
      });
      return { events, release: () => abort.abort() };
    },
  };
}

describe("the actions RPC", () => {
  it("serves actions.run and forms.answer through the router", async () => {
    const router = createActionRouter();
    const one = channel();
    router.open("s1", "agent-1", one.send);
    const { server, call } = rpcServer();
    serveActions(server, router, createViewStore());

    const ran = call("actions.run", { agentId: "agent-1", action: "todo.unblock", args: [1] });
    expect(one.sent.at(-1)).toMatchObject({ type: "action", action: "todo.unblock", args: [1] });
    router.message("s1", { type: "action.result", requestId: one.last(), ok: true, result: 2 });
    expect(actionsRun.output.parse(await ran)).toEqual({ ok: true, result: 2 });

    const answer = { answers: [{ questionIndex: 0, text: "8", notes: "like payments" }] };
    const answered = call("forms.answer", { sessionId: "s1", questionnaireId: "q", answer });
    expect(one.sent.at(-1)).toMatchObject({ type: "form.answer", questionnaireId: "q", answer });
    router.message("s1", { type: "action.result", requestId: one.last(), ok: true });
    expect(formsAnswer.output.parse(await answered)).toEqual({ ok: true });

    void call("forms.answer", { agentId: "agent-1", questionnaireId: "q", cancel: true });
    expect(one.sent.at(-1)).toMatchObject({ type: "form.answer", answer: null });
  });

  it("refuses input that names no session, or neither answers nor declines", () => {
    expect(() => actionsRun.input.parse({ action: "a.b" })).toThrow(/Name the session/);
    expect(() => actionsRun.input.parse({ agentId: "a", action: "" })).toThrow();
    expect(() => formsAnswer.input.parse({ agentId: "a", questionnaireId: "q" })).toThrow();
    expect(() =>
      formsAnswer.input.parse({ agentId: "a", questionnaireId: "q", cancel: false }),
    ).toThrow();
    expect(() =>
      formsAnswer.input.parse({
        agentId: "a",
        questionnaireId: "q",
        answer: { answers: [{ questionIndex: -1 }] },
      }),
    ).toThrow();
    expect(formsAnswer.input.parse({ agentId: "a", questionnaireId: "q", cancel: true })).toEqual({
      agentId: "a",
      questionnaireId: "q",
      cancel: true,
    });
  });
});

describe("a request for a stopped agent", () => {
  /** A router and store served as the RPC, with a reopen that the test scripts. */
  function served(reopen: (agentId: string, paseo: unknown) => Promise<unknown>) {
    const router = createActionRouter();
    const store = createViewStore();
    const { server, call } = rpcServer();
    const reopens: Array<[string, unknown]> = [];
    serveActions(server, router, store, undefined, {
      reopen: (agentId, paseo) => {
        reopens.push([agentId, paseo]);
        return reopen(agentId, paseo) as never;
      },
      reopenTimeoutMs: 50,
    });
    return { router, store, call, reopens };
  }

  it("reopens it, waits for its Pi to connect, then runs the action once", async () => {
    const one = channel();
    let opened!: () => void;
    const { router, store, call, reopens } = served(async (agentId) => {
      // Paseo opens the agent's session; its Pi connects a little later.
      store.open("s2", agentId);
      router.open("s2", agentId, one.send);
      opened = () => store.replace("s2", []);
      return { ok: true };
    });
    const paseo = { agents: "the daemon's api" };
    const ran = call(
      "actions.run",
      { agentId: "agent-1", action: "todo.unblock", args: { text: "8" } },
      { paseo },
    ) as Promise<unknown>;
    await flush();
    expect(reopens).toEqual([["agent-1", paseo]]);
    expect(one.sent).toEqual([]);
    opened();
    await flush();
    expect(one.sent).toEqual([
      {
        type: "action",
        requestId: expect.any(String),
        action: "todo.unblock",
        args: { text: "8" },
      },
    ]);
    router.message("s2", { type: "action.result", requestId: one.last(), ok: true, result: 1 });
    expect(await ran).toEqual({ ok: true, result: 1 });
  });

  it("answers a form the same way, once its Pi is back", async () => {
    const one = channel();
    const { router, store, call } = served(async (agentId) => {
      store.open("s2", agentId);
      router.open("s2", agentId, one.send);
      store.replace("s2", []);
      return { ok: true };
    });
    const answered = call("forms.answer", {
      agentId: "agent-1",
      questionnaireId: "q",
      cancel: true,
    }) as Promise<unknown>;
    await flush();
    expect(one.sent.at(-1)).toMatchObject({ type: "form.answer", questionnaireId: "q" });
    router.message("s2", {
      type: "action.result",
      requestId: one.last(),
      ok: false,
      error: 'Questionnaire "q" is no longer open.',
    });
    expect(await answered).toEqual({
      ok: false,
      code: "failed",
      error: 'Questionnaire "q" is no longer open.',
    });
  });

  it("says why when it cannot be reopened, or its Pi does not connect in time", async () => {
    const refused = served(async () => ({ ok: false, error: "Agent agent-1 is archived." }));
    expect(await refused.call("actions.run", { agentId: "agent-1", action: "a.b" })).toEqual({
      ok: false,
      code: "not-running",
      error:
        "Agent agent-1 has no running Personal Pi session. It could not be reopened: Agent agent-1 is archived.",
    });
    const thrown = served(async () => {
      throw new Error("daemon gone");
    });
    expect(await thrown.call("actions.run", { agentId: "agent-1", action: "a.b" })).toMatchObject({
      code: "not-running",
      error: expect.stringContaining("It could not be reopened: daemon gone"),
    });
    const silent = served(async () => ({ ok: true }));
    expect(await silent.call("actions.run", { agentId: "agent-1", action: "a.b" })).toEqual({
      ok: false,
      code: "unavailable",
      error: "Agent agent-1 was reopened, but its Pi did not connect within 0 s; try again.",
    });
  });

  it("does not reopen for a session id, or a session that runs", async () => {
    const { router, call, reopens } = served(async () => ({ ok: true }));
    expect(await call("actions.run", { sessionId: "s9", action: "a.b" })).toMatchObject({
      code: "not-running",
    });
    router.open("s1", "agent-1", channel(false).send);
    expect(await call("actions.run", { agentId: "agent-1", action: "a.b" })).toMatchObject({
      code: "unavailable",
    });
    expect(reopens).toEqual([]);
  });
});

describe("who answers forms", () => {
  it("tells a session's connection when a client that answers its forms comes and goes", () => {
    const router = createActionRouter();
    const one = channel();
    const two = channel();
    router.open("s1", "agent-1", one.send);
    router.open("s2", "agent-2", two.send);
    router.connected("s1");
    router.connected("s2");
    // On connect, each hears that nobody answers yet.
    expect(one.sent).toEqual([{ type: "forms", answer: false }]);
    expect(two.sent).toEqual([{ type: "forms", answer: false }]);

    const first = router.answerForms({ agentId: "agent-1" });
    const second = router.answerForms({ agentId: "agent-1" });
    expect(one.sent.at(-1)).toEqual({ type: "forms", answer: true });
    expect(one.sent).toHaveLength(2);
    expect(two.sent).toHaveLength(1);
    expect(router.answersForms("s1")).toBe(true);
    expect(router.answersForms("s2")).toBe(false);

    // One of two leaving changes nothing; the last one leaving does.
    first();
    first();
    expect(one.sent).toHaveLength(2);
    second();
    expect(one.sent.at(-1)).toEqual({ type: "forms", answer: false });

    // A client that answers every session's forms.
    const all = router.answerForms({});
    expect(one.sent.at(-1)).toEqual({ type: "forms", answer: true });
    expect(two.sent.at(-1)).toEqual({ type: "forms", answer: true });
    all();
  });

  it("tells a connection that arrives later, and a successor, where forms go", () => {
    const router = createActionRouter();
    let connected = false;
    const sent: ProviderMessage[] = [];
    router.open("s1", "agent-1", (message) => {
      if (connected) sent.push(message);
      return connected;
    });
    router.answerForms({ sessionId: "s1" });
    expect(sent).toEqual([]);
    connected = true;
    router.connected("s1");
    expect(sent).toEqual([{ type: "forms", answer: true }]);
    // A successor (a reload in Pi) hears it again; a lost connection's successor too.
    router.connected("s1");
    router.ended("s1");
    router.connected("s1");
    expect(sent).toEqual([
      { type: "forms", answer: true },
      { type: "forms", answer: true },
      { type: "forms", answer: true },
    ]);
  });
});

describe("forms.watch", () => {
  const form = (ids: string[]) => ({
    id: "ask.questions",
    kind: "form",
    title: "Questions",
    model: ids.length ? { questionnaires: ids.map((id) => ({ id, questions: [] })) } : null,
  });

  it("lists each session's open questionnaires, makes its subscriber their answerer, and stops", async () => {
    const store = createViewStore();
    const router = createActionRouter();
    const one = channel();
    store.open("s1", "agent-1");
    router.open("s1", "agent-1", one.send);
    router.connected("s1");
    store.replace("s1", [form([])]);
    const warnings: unknown[] = [];
    const logger = {
      debug: () => undefined,
      info: () => undefined,
      error: () => undefined,
      warn: (context: object, message?: string) => void warnings.push([message, context]),
    };
    const { server, subscribe } = rpcServer();
    serveActions(server, router, store, logger);

    const watch = subscribe("forms.watch", { agentId: "agent-1" });
    expect(one.sent.at(-1)).toEqual({ type: "forms", answer: true });
    store.replace("s1", [form(["call-1"])]);
    // A view that is not a form changes nothing the subscriber hears.
    store.set("s1", "todo.widget", { id: "todo.widget", kind: "widget", title: "T", model: null });
    store.set("s1", "ask.questions", form([]));
    // A form that could not be sent: its questionnaires cannot be shown, and it is logged.
    store.set("s1", "ask.questions", { ...form([]), error: "Too large to send: 300 KB." });
    store.close("s1");
    await new Promise((resolve) => setImmediate(resolve));
    const base = { type: "forms", sessionId: "s1", agentId: "agent-1" };
    expect(watch.events).toEqual([
      { ...base, questionnaires: [] },
      { ...base, questionnaires: [{ id: "call-1", questions: [] }] },
      { ...base, questionnaires: [] },
      {
        ...base,
        questionnaires: [],
        errors: [{ id: "ask.questions", error: "Too large to send: 300 KB." }],
      },
      { type: "closed", sessionId: "s1", agentId: "agent-1" },
    ]);
    expect(warnings).toEqual([
      [
        "Pi channel: a form cannot be shown",
        { sessionId: "s1", id: "ask.questions", error: "Too large to send: 300 KB." },
      ],
    ]);

    store.open("s2", "agent-1");
    router.open("s2", "agent-1", one.send);
    expect(router.answersForms("s2")).toBe(true);
    watch.release();
    expect(router.answersForms("s2")).toBe(false);
  });

  it("reads questionnaires from every form view, and nothing from other kinds", () => {
    expect(
      formsOf([
        form(["a", "b"]),
        { id: "other.form", kind: "form", title: "O", model: { questionnaires: [{ id: "c" }] } },
        { id: "x.widget", kind: "widget", title: "W", model: { questionnaires: [{ id: "d" }] } },
        { id: "bad.form", kind: "form", title: "B", model: [1] },
      ]).questionnaires,
    ).toEqual([{ id: "a", questions: [] }, { id: "b", questions: [] }, { id: "c" }]);
  });
});
