/**
 * What a Paseo client does to a Personal Pi session reaches Pi through the provider's channel
 * and the internal extension (`paseo/pi-provider/server/actions.ts`, `paseo/pi-provider/pi/actions.ts`), and
 * changes the session's state as the terminal's actions do: dismissing a review request
 * (pi-git's `git.attention`) removes the item, replying to a task waiting on the user
 * (pi-todo's `todo.attention`) wakes the agent with the reply, and a pi-ask questionnaire goes
 * to Paseo, as the form consumer `paseo`, and is answered from there, but only while a client
 * that answers forms watches the session (`forms.watch`): otherwise, and once that client
 * leaves, pi-ask asks through Pi's dialogs, which Paseo shows as permission requests.
 */
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { createActionRouter } from "../../paseo/pi-provider/server/actions.ts";
import { PiChannel } from "../../paseo/pi-provider/server/channel.ts";
import { silentLogger } from "../../paseo/pi-provider/server/logger.ts";
import { channelViews, createViewStore } from "../../paseo/pi-provider/server/views.ts";
import type { JsonValue } from "../../paseo/pi-provider/shared/channel-protocol.ts";
import { listFormConsumers, type AttentionModel, type FormModel } from "#surface";
import {
  bundlePath,
  customMessages,
  defineScenario,
  runsOf,
  session,
  tool,
  untilMessages,
} from "#test/support/session";
import { fakeGh } from "#test/support/gh";

const EXTENSION = bundlePath("paseo/pi-provider/pi/index.ts");
const AGENT = { agentId: "agent-1" };

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/**
 * The provider's half for one session, wired as `paseo/pi-provider/server/provider.ts` wires it: the
 * channel's views go to the store, and the router sends requests through the channel.
 */
function provider() {
  const store = createViewStore();
  const router = createActionRouter();
  const views = channelViews({ store, sessionId: "session-1", logger: silentLogger });
  const channel = new PiChannel({
    onHello: () => router.connected("session-1"),
    onMessage: (message) => {
      views.message(message);
      router.message("session-1", message);
    },
    onClose: () => {
      views.ended();
      router.ended("session-1");
    },
  });
  cleanups.push(() => channel.close());
  store.open("session-1", AGENT.agentId);
  router.open("session-1", AGENT.agentId, (message) => channel.send(message));
  /** A view's model as the provider holds it now. */
  const model = <T>(id: string) => store.get("session-1", id)?.model as T | null | undefined;
  return { channel, router, model, store };
}

/** A scenario that also puts the channel in the environment, as the provider starts Pi. */
function withChannel(channel: PiChannel, scenario: ReturnType<typeof defineScenario>) {
  return (api: Parameters<ReturnType<typeof defineScenario>>[0]) => {
    for (const [name, value] of Object.entries(channel.env)) {
      cleanups.push(() => delete process.env[name]);
      process.env[name] = value;
    }
    return scenario(api);
  };
}

/**
 * An RPC host's dialogs, as Paseo shows them (permission requests): a choice picks "8", a
 * text box gets "Log each retry". `dialog` records every one shown.
 */
function rpcUi() {
  const dialog = vi.fn((_title: string, _options?: unknown) => undefined);
  const ui = {
    notify: vi.fn(),
    select: vi.fn(async (title: string, options: string[]) => {
      dialog(title, options);
      return "8";
    }),
    input: vi.fn(async (title: string) => {
      dialog(title);
      return "Log each retry";
    }),
    confirm: vi.fn(async () => true),
    custom: vi.fn(async () => undefined),
    setStatus: vi.fn(),
    setWidget: vi.fn(),
    setTitle: vi.fn(),
    setWorkingMessage: vi.fn(),
    setFooter: vi.fn(),
    setHeader: vi.fn(),
    onTerminalInput: vi.fn(() => () => {}),
  };
  return { ui: ui as unknown as ExtensionUIContext, dialog };
}

const PR = "https://github.com/acme/api/pull/12";
const HEAD = "a13c90e".padEnd(40, "0");

it("dismisses a review request from Paseo, and the item leaves the session's attention", async () => {
  fakeGh({
    number: 12,
    url: PR,
    title: "Add login",
    state: "OPEN",
    isDraft: true,
    reviewDecision: "REVIEW_REQUIRED",
    mergeable: "MERGEABLE",
    headRefName: "feat/login",
    headRefOid: HEAD,
    statusCheckRollup: [],
    comments: [],
    reviews: [],
  });
  const { channel, router, model } = provider();
  const pi = await session({
    mode: "rpc",
    settings: { extensions: [EXTENSION] },
    scenario: withChannel(
      channel,
      defineScenario({
        replies: [
          [
            [tool("git_pr_request_review", { pr: PR, head: HEAD, reason: "Look at the form" })],
            "Handed off.",
          ],
        ],
      }),
    ),
  });
  await pi.prompt("Hand it off");
  await vi.waitFor(() => expect(model<AttentionModel>("git.attention")?.items).toHaveLength(1));
  const item = model<AttentionModel>("git.attention")!.items[0]!;
  expect(item.dismiss).toMatchObject({ action: "git.attention.dismiss" });

  // A dismissal that names another head is refused by pi-git, and nothing changes.
  expect(
    await router.run(AGENT, item.dismiss!.action, {
      ...(item.dismiss!.args as object),
      rev: "b".repeat(40),
    }),
  ).toEqual({
    ok: false,
    code: "failed",
    error: `The review request "${item.id}" changed since it was shown.`,
  });
  expect(await router.run(AGENT, item.dismiss!.action, item.dismiss!.args as JsonValue)).toEqual({
    ok: true,
    result: { dismissed: true },
  });
  await vi.waitFor(() => expect(model<AttentionModel>("git.attention")?.items ?? []).toEqual([]));
  expect(pi.entries("git:attention").length).toBeGreaterThan(1);
  await pi.dispose();
  expect(pi.extensionErrors).toEqual([]);
});

it("replies to a task waiting on the user from Paseo, and the reply wakes the agent", async () => {
  const { channel, router, model } = provider();
  const pi = await session({
    mode: "rpc",
    settings: { extensions: [EXTENSION] },
    scenario: withChannel(
      channel,
      defineScenario({
        replies: [
          [
            [
              tool("todo_upsert", {
                tasks: [
                  {
                    key: "limit",
                    subject: "Pick the attempt limit",
                    status: "waiting",
                    message: "5 or 8?",
                  },
                ],
              }),
            ],
            "The attempt limit is yours to pick.",
          ],
          // The reply starts this turn.
          ["Using 8 attempts."],
        ],
      }),
    ),
  });
  await pi.prompt("Plan the dead-letter queue");
  await vi.waitFor(() => expect(model<AttentionModel>("todo.attention")?.items).toHaveLength(1));
  const reply = model<AttentionModel>("todo.attention")!.items[0]!.reply!;

  expect(
    await router.run(AGENT, reply.action, { ...(reply.args as object), text: "8, like payments" }),
  ).toEqual({ ok: true, result: { unblocked: "limit" } });
  await untilMessages(pi, "todo:reply");
  expect(customMessages(pi, "todo:reply")).toEqual([
    "Task limit (Pick the attempt limit) was waiting on you: 5 or 8?\nThe user replied: 8, like payments",
  ]);
  await vi.waitFor(() => expect(model<AttentionModel>("todo.attention")?.items ?? []).toEqual([]));
  // A second reply finds nothing waiting.
  expect(await router.run(AGENT, reply.action, { ...(reply.args as object), text: "5" })).toEqual({
    ok: false,
    code: "failed",
    error: "Task limit is no longer waiting on you.",
  });
  await pi.dispose();
  expect(pi.extensionErrors).toEqual([]);
});

const ASK = tool("ask", {
  questions: [
    { question: "Which attempt limit?", options: [{ label: "5" }, { label: "8" }] },
    { question: "Anything else?" },
  ],
});
const ANSWERED =
  'The user answered:\n- Which attempt limit? → "8"\n- Anything else? → "Log each retry" (own words)';

it("asks pi-ask's questions in Paseo only while a client that answers them watches", async () => {
  const { channel, router, model, store } = provider();
  const { ui, dialog } = rpcUi();
  let bus: Parameters<typeof listFormConsumers>[0] | undefined;
  const script = withChannel(
    channel,
    defineScenario({
      replies: [],
      prompts: {
        "Ask in Pi": [[ASK], "Using what you picked."],
        "Ask in Paseo": [[ASK], "Using what you picked."],
        "Ask one in Paseo": [
          [
            tool("ask", {
              questions: [
                { question: "Which attempt limit?", options: [{ label: "5" }, { label: "8" }] },
              ],
            }),
          ],
          "Using what you picked.",
        ],
        "Ask, then leave": [[ASK], "Using what you picked."],
      },
    }),
  );
  const pi = await session({
    mode: "rpc",
    ui,
    settings: { extensions: [EXTENSION] },
    scenario: (api) => {
      bus = api.events;
      return script(api);
    },
  });
  /** Every questionnaire id the provider's form view has held. */
  const published = new Set<string>();
  const off = store.watch({}, (event) => {
    const views = event.type === "views" ? event.views : event.type === "view" ? [event.view] : [];
    for (const view of views)
      if (view?.id === "ask.questions")
        for (const q of (view.model as FormModel | null)?.questionnaires ?? []) published.add(q.id);
  });
  cleanups.push(off);

  // Nobody in Paseo answers forms: the questions go to Pi's dialogs, which Paseo shows as
  // permission requests, and nothing reaches the form view.
  await pi.prompt("Ask in Pi");
  expect(listFormConsumers(bus!)).toEqual([]);
  expect(runsOf(pi, "ask").at(-1)!.text).toBe(ANSWERED);
  expect(dialog.mock.calls.map(([title]) => title)).toEqual([
    "(1/2) Which attempt limit?",
    "(2/2) Anything else?",
  ]);
  expect(published).toEqual(new Set());

  // A client that answers forms watches the agent: the questionnaire comes to Paseo instead.
  const stop = router.answerForms(AGENT);
  await vi.waitFor(() => expect(listFormConsumers(bus!)).toEqual([{ name: "paseo" }]));
  const turn = pi.prompt("Ask in Paseo");
  await vi.waitFor(() => expect(model<FormModel>("ask.questions")?.questionnaires).toHaveLength(1));
  const questionnaire = model<FormModel>("ask.questions")!.questionnaires[0]!;
  expect(questionnaire.questions.map((question) => question.question)).toEqual([
    "Which attempt limit?",
    "Anything else?",
  ]);
  // An answer that does not fit the questionnaire is refused by pi-ask; it stays open.
  expect(
    await router.answer(AGENT, questionnaire.id, {
      answers: [{ questionIndex: 0, optionIndexes: [7] }],
    }),
  ).toMatchObject({ ok: false, code: "failed", error: expect.stringMatching(/^Not accepted/) });
  const answer: JsonValue = {
    answers: [
      { questionIndex: 0, optionIndexes: [1] },
      { questionIndex: 1, text: "Log each retry" },
    ],
  };
  expect(await router.answer(AGENT, questionnaire.id, answer)).toEqual({
    ok: true,
    result: { id: questionnaire.id, status: "answered" },
  });
  await turn;
  expect(runsOf(pi, "ask").at(-1)!.text).toBe(ANSWERED);
  await vi.waitFor(() => expect(model("ask.questions")).toBeNull());
  // Answered from Paseo: no dialog was shown this time.
  expect(dialog).toHaveBeenCalledTimes(2);
  // Answered once: a second answer finds the questionnaire gone.
  expect(await router.answer(AGENT, questionnaire.id, null)).toEqual({
    ok: false,
    code: "failed",
    error: `Questionnaire "${questionnaire.id}" is no longer open.`,
  });

  // One question on its own comes the same way, with what its choices mean.
  const one = pi.prompt("Ask one in Paseo");
  await vi.waitFor(() => expect(model<FormModel>("ask.questions")?.questionnaires).toHaveLength(1));
  const single = model<FormModel>("ask.questions")!.questionnaires[0]!;
  expect(single.questions).toHaveLength(1);
  await router.answer(AGENT, single.id, { answers: [{ questionIndex: 0, optionIndexes: [1] }] });
  await one;
  expect(dialog).toHaveBeenCalledTimes(2);
  expect(runsOf(pi, "ask").at(-1)!.text).toContain('Which attempt limit? → "8"');
  expect(published.size).toBe(2);

  // The client leaves while a questionnaire is open: pi-ask takes it off the form and asks
  // through Pi's dialogs, as it does when Paseo's consumer goes.
  const left = pi.prompt("Ask, then leave");
  await vi.waitFor(() => expect(model<FormModel>("ask.questions")?.questionnaires).toHaveLength(1));
  const open = model<FormModel>("ask.questions")!.questionnaires[0]!;
  stop();
  await left;
  expect(listFormConsumers(bus!)).toEqual([]);
  expect(runsOf(pi, "ask").at(-1)!.text).toBe(ANSWERED);
  expect(dialog).toHaveBeenCalledTimes(4);
  await vi.waitFor(() => expect(model("ask.questions")).toBeNull());
  expect(await router.answer(AGENT, open.id, answer)).toMatchObject({ ok: false, code: "failed" });

  await pi.dispose();
  expect(pi.extensionErrors).toEqual([]);
});
