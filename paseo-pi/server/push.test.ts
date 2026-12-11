import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type {
  PluginNotificationSendInput,
  PluginNotificationSendResult,
} from "@getpaseo/plugin/server";

import type { ChannelView } from "../shared/channel-protocol.js";
import { blockingItems, createBlockingPush, KEEP_MS, notifiedFile, RETRY_MS } from "./push.js";
import { createViewStore } from "./views.js";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
async function file() {
  const made = await mkdtemp(path.join(tmpdir(), "personal-pi-push-"));
  directories.push(made);
  return path.join(made, "data", "notified.json");
}

const questionnaire = (id: string, questions = ["Which attempt limit?"], title?: string) => ({
  id,
  ...(title ? { title } : {}),
  questions: questions.map((question) => ({ question, options: [] })),
  submit: { action: "ask.submit", args: { id } },
  cancel: { action: "ask.cancel", args: { id } },
});
const form = (...questionnaires: unknown[]): ChannelView => ({
  id: "ask.questions",
  kind: "form",
  title: "Questions",
  model: { questionnaires } as never,
});
const task: ChannelView = {
  id: "todo.attention",
  kind: "attention",
  title: "Tasks",
  model: { items: [{ id: "t", category: "task", title: "T", state: "ready", since: 1 }], total: 1 },
};
const waiting: ChannelView = {
  id: "system.session",
  kind: "session",
  title: "Session",
  model: { status: { kind: "waiting", since: 1 } },
};

function sender(results: PluginNotificationSendResult["status"][] = []) {
  const sent: PluginNotificationSendInput[] = [];
  return {
    sent,
    send: async (input: PluginNotificationSendInput): Promise<PluginNotificationSendResult> => {
      sent.push(input);
      const status = results.shift() ?? "sent";
      return status === "sent" ? { status, notificationId: `n${sent.length}` } : { status };
    },
  };
}

function fakeTimers() {
  const pending: Array<() => void> = [];
  return {
    pending,
    timers: {
      setTimeout: (callback: () => void, ms: number) => {
        expect(ms).toBe(RETRY_MS);
        pending.push(callback);
        return pending.length;
      },
      clearTimeout: () => undefined,
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe("blocking items", () => {
  it("are the open questionnaires, and never owed items or a dialog", () => {
    const items = blockingItems("a1", [
      task,
      waiting,
      form(
        questionnaire("q1", ["Which attempt limit?", "Anything else?"]),
        questionnaire("q2", ["Ship it?"], "Release"),
      ),
      { ...form(questionnaire("q3")), id: "other.form", error: "too large" },
    ]);
    expect(items).toEqual([
      {
        key: "a1/ask.questions/q1",
        agentId: "a1",
        questionnaireId: "q1",
        title: "Pi asks: Which attempt limit?",
        body: "2 questions: Which attempt limit? · Anything else?",
      },
      {
        key: "a1/ask.questions/q2",
        agentId: "a1",
        questionnaireId: "q2",
        title: "Pi asks: Release",
        body: "Ship it?",
      },
    ]);
    expect(blockingItems("a1", [task, waiting])).toEqual([]);
    expect(notifiedFile({ PASEO_HOME: "/srv/paseo" })).toBe(
      "/srv/paseo/plugin-data/personal-pi/notified.json",
    );
  });
});

describe("the push for blocking items", () => {
  it.each(["rate_limited", "throw"] as const)(
    "does not persist an in-flight or %s send, and retries it after a restart",
    async (failure) => {
      const remembered = await file();
      const store = createViewStore();
      const clock = fakeTimers();
      let resolve!: (result: PluginNotificationSendResult) => void;
      let reject!: (error: Error) => void;
      let calls = 0;
      const push = createBlockingPush({
        store,
        file: remembered,
        timers: clock.timers,
        send: () => {
          calls += 1;
          return new Promise((yes, no) => {
            resolve = yes;
            reject = no;
          });
        },
      });
      store.open("s1", "a1");
      // q0 is the agent's first: Paseo's own alert covers it, so only q1 sends.
      store.replace("s1", [form(questionnaire("q0"), questionnaire("q1"))]);
      // A repeated update while sending cannot send twice or persist an unconfirmed key.
      store.set("s1", "todo.attention", task);
      expect(calls).toBe(1);
      await push.flush();
      expect(await readFile(remembered, "utf8").catch(() => null)).toBeNull();
      if (failure === "throw") reject(new Error("daemon disconnected"));
      else resolve({ status: "rate_limited" });
      await flush();
      expect(clock.pending).toHaveLength(1);
      await push.flush();
      expect(await readFile(remembered, "utf8").catch(() => null)).toBeNull();
      push.stop();

      const after = sender();
      const restarted = createBlockingPush({ send: after.send, store, file: remembered });
      store.set("s1", "todo.attention", task);
      await flush();
      expect(after.sent.map(({ data }) => data?.key)).toEqual(["a1/ask.questions/q1"]);
      await restarted.flush();
      expect(JSON.parse(await readFile(remembered, "utf8")).pushed).toHaveLength(1);
      restarted.stop();
    },
  );

  it("retries a thrown send while its question remains open", async () => {
    const store = createViewStore();
    const clock = fakeTimers();
    let attempts = 0;
    const push = createBlockingPush({
      store,
      file: null,
      timers: clock.timers,
      send: () => {
        attempts += 1;
        return attempts === 1
          ? Promise.reject(new Error("temporarily unavailable"))
          : Promise.resolve({ status: "sent", notificationId: "n1" });
      },
    });
    store.open("s1", "a1");
    store.replace("s1", [form(questionnaire("q0"), questionnaire("q1"))]);
    await flush();
    expect(attempts).toBe(1);
    store.set("s1", "todo.attention", task);
    expect(attempts).toBe(1);
    clock.pending.shift()!();
    await flush();
    expect(attempts).toBe(2);
    store.set("s1", "todo.attention", task);
    expect(attempts).toBe(2);
    push.stop();
  });

  it("leaves an agent's first questionnaire to Paseo's alert and pushes the ones beside it", async () => {
    const store = createViewStore();
    const { sent, send } = sender();
    const push = createBlockingPush({ send, store, file: null });
    store.open("s1", "a1");
    store.replace("s1", [task]);
    // The agent's first questionnaire is also its first question request: Paseo alerts for it.
    store.replace("s1", [task, form(questionnaire("q1"))]);
    await flush();
    expect(sent).toEqual([]);
    // Other views change, the questionnaire is sent again: nothing new.
    store.set("s1", "todo.attention", { ...task, title: "Changed" });
    store.set("s1", "ask.questions", form(questionnaire("q1")));
    await flush();
    expect(sent).toEqual([]);
    // A second one opens while the first waits: Paseo says nothing more, so this pushes.
    store.set("s1", "ask.questions", form(questionnaire("q1"), questionnaire("q2", ["Ship it?"])));
    await flush();
    expect(sent).toEqual([
      {
        title: "Pi asks: Ship it?",
        body: "Pi is waiting for your answer.",
        key: expect.stringMatching(/^q-[0-9a-f]{40}$/),
        open: { type: "agent", agentId: "a1" },
        data: { kind: "question", agentId: "a1", key: "a1/ask.questions/q2" },
      },
    ]);
    // The first is answered while the second waits: a third still has company.
    store.set("s1", "ask.questions", form(questionnaire("q2"), questionnaire("q3")));
    await flush();
    expect(sent.map(({ data }) => data?.key)).toEqual([
      "a1/ask.questions/q2",
      "a1/ask.questions/q3",
    ]);
    // All answered: the next one is a first again, and the one beside it pushes.
    store.set("s1", "ask.questions", form());
    store.set("s1", "ask.questions", form(questionnaire("q4")));
    await flush();
    expect(sent).toHaveLength(2);
    store.set("s1", "ask.questions", form(questionnaire("q4"), questionnaire("q5")));
    await flush();
    expect(sent.map(({ data }) => data?.key)).toEqual([
      "a1/ask.questions/q2",
      "a1/ask.questions/q3",
      "a1/ask.questions/q5",
    ]);
    // Another agent's first is its own; a session with no agent never pushes; neither does
    // one before it connected.
    store.open("s3", "a2");
    store.replace("s3", [form(questionnaire("q1"))]);
    store.open("s2", null);
    store.replace("s2", [form(questionnaire("q8"), questionnaire("q9"))]);
    await flush();
    expect(sent).toHaveLength(3);
    push.stop();
  });

  it("pushes once across reconnects, a reopen and a plugin restart", async () => {
    const remembered = await file();
    let now = 1_000;
    const store = createViewStore();
    const first = sender();
    const push = createBlockingPush({ send: first.send, store, file: remembered, now: () => now });
    store.open("s1", "a1");
    store.replace("s1", [form(questionnaire("q0"), questionnaire("q1"))]);
    await flush();
    // Pi reloads: its connection ends, and the next one sends the same questionnaires.
    store.ended("s1");
    store.replace("s1", [form(questionnaire("q0"), questionnaire("q1"))]);
    // The agent's session closes and a later one of the same agent shows them again.
    store.close("s1");
    store.open("s2", "a1");
    store.replace("s2", [form(questionnaire("q0"), questionnaire("q1"))]);
    await flush();
    expect(first.sent).toHaveLength(1);
    await push.flush();
    push.stop();

    // A new plugin process remembers it, and still pushes what is new.
    const later = createViewStore();
    const second = sender();
    const again = createBlockingPush({
      send: second.send,
      store: later,
      file: remembered,
      now: () => now,
    });
    later.open("s3", "a1");
    later.replace("s3", [form(questionnaire("q0"), questionnaire("q1"), questionnaire("q2"))]);
    await flush();
    expect(second.sent.map(({ data }) => data?.key)).toEqual(["a1/ask.questions/q2"]);
    await again.flush();
    again.stop();

    // Long after, what was pushed is forgotten: a later process pushes it once more.
    now += KEEP_MS + 1;
    const third = sender();
    const last = createBlockingPush({
      send: third.send,
      store: later,
      file: remembered,
      now: () => now,
    });
    later.set("s3", "todo.attention", task);
    await flush();
    expect(third.sent.map(({ data }) => data?.key)).toEqual([
      "a1/ask.questions/q1",
      "a1/ask.questions/q2",
    ]);
    await last.flush();
    last.stop();
  });

  it("tries again after Paseo's rate limit, while the question is still open", async () => {
    const store = createViewStore();
    const { sent, send } = sender(["rate_limited", "rate_limited"]);
    const clock = fakeTimers();
    const push = createBlockingPush({ send, store, file: null, timers: clock.timers });
    store.open("s1", "a1");
    store.replace("s1", [form(questionnaire("q0"), questionnaire("q1"), questionnaire("q2"))]);
    await flush();
    expect(sent).toHaveLength(2);
    // While a retry waits, the same questionnaire heard again sends nothing.
    store.set(
      "s1",
      "ask.questions",
      form(questionnaire("q0"), questionnaire("q1"), questionnaire("q2")),
    );
    await flush();
    expect(sent).toHaveLength(2);
    // q2 was answered meanwhile: only q1 is tried again.
    store.set("s1", "ask.questions", form(questionnaire("q0"), questionnaire("q1")));
    for (const retry of clock.pending.splice(0)) retry();
    await flush();
    expect(sent.map(({ data }) => data?.key)).toEqual([
      "a1/ask.questions/q1",
      "a1/ask.questions/q2",
      "a1/ask.questions/q1",
    ]);
    push.stop();
  });
});
