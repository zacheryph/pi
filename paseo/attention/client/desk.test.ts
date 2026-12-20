import { describe, expect, it, vi } from "vitest";

import { answerText, messageOf, outgoing, sendLabel, type Drafts } from "./compose.ts";
import { createDesk, type AgentActions } from "./desk.ts";
import { attentionList, entryOf, type AgentFacts, type Question } from "./model.ts";

const OPTIONS = [{ label: "5" }, { label: "8 (Recommended)" }];
const ask = (id: string, extra: object = {}) => ({
  id,
  title: `Pick the [${id}]`,
  detail: `${id}?`,
  ask: { ref: `todo:${id}@1`, options: OPTIONS },
  ...extra,
});
const review = (n: number) => ({
  id: `pr${n}`,
  title: `#${n} Retry`,
  category: "review",
  link: { url: `https://example.com/${n}`, label: `#${n}` },
});
const REQUEST = {
  id: "q1",
  kind: "question",
  name: "Pi ask",
  input: {
    questions: [
      { header: "Backoff", question: "Back off how?", options: OPTIONS, allowOther: true },
      { header: "Alerts", question: "Alert whom?", options: OPTIONS, multiSelect: true },
    ],
  },
};
const listOf = (extra: Partial<AgentFacts>) =>
  attentionList([
    entryOf({
      id: "a1",
      title: "Queue",
      status: "running",
      metadata: {
        "attention.todo": { version: 1, items: [ask("limit"), ask("days")] },
        "attention.git": { version: 1, items: [review(412), review(415)] },
      },
      ...extra,
    })!,
  ]);

function setup(extra: Partial<AgentFacts> = {}, actions: Partial<AgentActions> = {}) {
  const calls: unknown[][] = [];
  const desk = createDesk({
    respond: async (...args) => void calls.push(["respond", ...args]),
    send: async (...args) => void calls.push(["send", ...args]),
    ...actions,
  });
  const list = listOf(extra);
  const session = list.sessions[0]!;
  return { calls, desk, list, session, work: () => desk.get("a1") };
}

describe("an answer", () => {
  const question = (multiSelect: boolean): Question => ({
    key: "q",
    header: "Q",
    text: "Q?",
    options: OPTIONS,
    multiSelect,
    ownWords: true,
  });

  it("is one choice or the user's words, whichever came last", () => {
    const { desk, session, work } = setup();
    const { question: one } = session.asks[0]!;
    const answer = () => answerText(one, work().answers.get(one.key)!);
    desk.pick(session, one, 0);
    desk.pick(session, one, 1);
    expect(answer()).toBe("8 (Recommended)");
    desk.type(session, one, " six ");
    expect(answer()).toBe("six");
    desk.pick(session, one, 0);
    expect(answer()).toBe("5");
    desk.pick(session, one, 0);
    expect(answer()).toBe("");
  });

  it("adds words to several choices, in the order they are listed", () => {
    const draft = { picked: [0, 1], text: "or 12" };
    expect(answerText(question(true), draft)).toBe("5, 8 (Recommended), or 12");
  });
});

describe("messageOf", () => {
  it("is empty with nothing to say, and leaves out ticks without a note", () => {
    const { session } = setup();
    const drafts: Drafts = { answers: new Map(), ticked: new Set(["a1/git/pr412"]), note: " " };
    expect(messageOf(session, drafts)).toBe("");
  });

  it("holds every answer by its ref, then the note and what it is about", () => {
    const { desk, session, work } = setup();
    desk.pick(session, session.asks[0]!.question, 1);
    desk.type(session, session.asks[1]!.question, "30 days\n\nnot payments");
    for (const { key } of session.owed) desk.tick(session, key);
    desk.note(session, "Merge both once CI is green");
    expect(work().note).toBe("Merge both once CI is green");
    expect(messageOf(session, work()).split("\n")).toEqual([
      "- Pick the limit [todo:limit@1]: 8 (Recommended)",
      "- Pick the days [todo:days@1]: 30 days",
      "  ",
      "  not payments",
      "",
      "About #412 Retry (https://example.com/412), #415 Retry (https://example.com/415):",
      "",
      "Merge both once CI is green",
    ]);
    expect(sendLabel(outgoing(session, work()), work().note)).toBe("Send 2 answers + message");
  });
});

describe("sending", () => {
  it("answers what the agent is stopped for first, then sends one message", async () => {
    const { calls, desk, session, work } = setup({ pendingPermissions: [REQUEST] });
    const [backoff, alerts] = session.requests[0]!.questions;
    desk.pick(session, session.asks[0]!.question, 0);
    desk.pick(session, backoff!, 1);
    // One of its questions is still open: nothing may go out, or Paseo would decline it.
    expect(outgoing(session, work()).locked).toBe("Answer what the agent stopped for first");
    await desk.send(session);
    expect(calls).toEqual([]);

    desk.pick(session, alerts!, 0);
    desk.pick(session, alerts!, 1);
    await desk.send(session);
    const answers = {
      Backoff: "8 (Recommended)",
      "Back off how?": "8 (Recommended)",
      Alerts: "5, 8 (Recommended)",
      "Alert whom?": "5, 8 (Recommended)",
    };
    expect(calls).toEqual([
      ["respond", "a1", "q1", { behavior: "allow", updatedInput: { ...REQUEST.input, answers } }],
      ["send", "a1", "- Pick the limit [todo:limit@1]: 5"],
    ]);
    expect(work()).toMatchObject({ sending: false, error: null, answers: new Map() });
    expect(work().sent).toEqual(
      new Set([backoff!.key, alerts!.key, session.asks[0]!.question.key]),
    );
  });

  it("sends again, once, when the turn it was to join ended first", async () => {
    const ended = () =>
      Promise.reject(new Error("Active turn changed before steering could be delivered"));
    const send = vi.fn<AgentActions["send"]>().mockImplementationOnce(ended).mockResolvedValue();
    const { desk, session, work } = setup({}, { send });
    desk.note(session, "Merge both");
    await desk.send(session);
    expect(send.mock.calls).toEqual([
      ["a1", "Merge both"],
      ["a1", "Merge both"],
    ]);
    expect(work()).toMatchObject({ note: "", error: null });

    send.mockReset().mockImplementation(ended);
    desk.note(session, "Then tell me");
    await desk.send(session);
    expect(send).toHaveBeenCalledTimes(2);
    expect(work()).toMatchObject({ note: "Then tell me", error: expect.stringMatching(/turn/) });
  });

  it("waits for the agent when a request can only be answered there", () => {
    const plan = { id: "p", kind: "plan", name: "Plan" };
    const { session, work } = setup({ pendingPermissions: [plan] });
    expect(outgoing(session, work()).locked).toBe("Answer in the agent first");
  });

  it("keeps what did not go out, with the reason", async () => {
    const send = vi.fn<AgentActions["send"]>().mockRejectedValueOnce(new Error("offline"));
    const { desk, session, work } = setup({}, { send });
    desk.pick(session, session.asks[0]!.question, 0);
    desk.note(session, "Go");
    await desk.send(session);
    expect(work()).toMatchObject({ error: "offline", note: "Go", sending: false });
    expect(work().answers.size).toBe(1);
    await desk.send(session);
    expect(send).toHaveBeenCalledTimes(2);
    expect(work()).toMatchObject({ error: null, note: "", answers: new Map() });
  });

  it("sends once however often it is pressed, and keeps words typed meanwhile", async () => {
    let done = () => {};
    const send = vi.fn<AgentActions["send"]>(() => new Promise((resolve) => (done = resolve)));
    const { desk, session, work } = setup({}, { send });
    desk.note(session, "Go");
    const first = desk.send(session);
    await desk.send(session);
    desk.note(session, "Go. And then");
    done();
    await first;
    expect(send).toHaveBeenCalledTimes(1);
    expect(work().note).toBe("Go. And then");
  });

  it("declines a request without touching the rest", async () => {
    const { calls, desk, session, work } = setup({ pendingPermissions: [REQUEST] });
    desk.pick(session, session.asks[0]!.question, 0);
    await desk.decline(session, session.requests[0]!);
    expect(calls).toMatchObject([["respond", "a1", "q1", { behavior: "deny" }]]);
    expect(work().answers.size).toBe(1);
  });
});

describe("keep", () => {
  it("forgets answers to questions that are gone or have changed, and no others", () => {
    const { desk, session, work } = setup();
    const [limit, days] = session.asks;
    desk.pick(session, limit!.question, 0);
    desk.pick(session, days!.question, 0);
    const same = work();
    desk.keep(listOf({}));
    expect(work()).toBe(same);
    // `limit` asks something new under the same task; `days` is as it was.
    const items = [ask("limit", { ask: { ref: "todo:limit@9", options: OPTIONS } }), ask("days")];
    desk.keep(listOf({ metadata: { "attention.todo": { version: 1, items } } }));
    expect([...work().answers.keys()]).toEqual([days!.question.key]);
    desk.keep(attentionList([]));
    expect(work().answers.size).toBe(0);
  });
});
