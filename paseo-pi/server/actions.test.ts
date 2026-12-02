import { describe, expect, it } from "vitest";

import { manualTimers } from "../pi/test-utils/bus.js";
import { actionsRun, formsAnswer } from "../shared/actions-rpc.js";
import type { ProviderMessage } from "../shared/channel-protocol.js";
import { createActionRouter, serveActions, type ActionsRpcServer } from "./actions.js";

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
    call: (name: string, input: unknown) =>
      handlers.get(name)!(contracts.get(name)!.input.parse(input)),
  };
}

describe("the actions RPC", () => {
  it("serves actions.run and forms.answer through the router", async () => {
    const router = createActionRouter();
    const one = channel();
    router.open("s1", "agent-1", one.send);
    const { server, call } = rpcServer();
    serveActions(server, router);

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
