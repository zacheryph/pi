/**
 * What a Paseo client does to a Personal Pi session reaches Pi through the provider's channel
 * and the internal extension (`paseo-pi/server/actions.ts`, `paseo-pi/pi/actions.ts`), and
 * changes the session's state as pi-bb's actions do for bb: dismissing a review request
 * (pi-git's `git.attention`) removes the item, replying to a task waiting on the user
 * (pi-todo's `todo.attention`) wakes the agent with the reply, and every pi-ask questionnaire
 * is raised as one Paseo `question` permission request, whether or not a client watches forms
 * (`forms.watch`), and answered through the permission path. Only once the provider's channel
 * is down does pi-ask ask through Pi's own dialogs.
 */
import { resolve } from "node:path";
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { createActionRouter } from "../../paseo-pi/server/actions.ts";
import { PiChannel } from "../../paseo-pi/server/channel.ts";
import { silentLogger } from "../../paseo-pi/server/logger.ts";
import {
  questionnaireAnswer,
  questionnairePermission,
} from "../../paseo-pi/server/questionnaire.ts";
import { channelViews, createViewStore } from "../../paseo-pi/server/views.ts";
import type { JsonValue } from "../../paseo-pi/shared/channel-protocol.ts";
import {
  readQuestionnaireClosed,
  readQuestionnaireDialog,
  type QuestionnaireRequest,
} from "../../paseo-pi/shared/questionnaire.ts";
import { listFormConsumers, type AttentionModel } from "#surface";
import {
  customMessages,
  defineScenario,
  runsOf,
  session,
  tool,
  untilMessages,
} from "#test/support/session";
import { fakeGh } from "#test/support/gh";

const EXTENSION = resolve(import.meta.dirname, "../../paseo-pi/pi/index.ts");
const AGENT = { agentId: "agent-1" };

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/**
 * The provider's half for one session, wired as `paseo-pi/server/provider.ts` wires it: the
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
 * An RPC host's dialogs, as Paseo shows them. A questionnaire (the marked `input` dialog) is a
 * question request: `requests` records each, and `answerWith` picks what the user answers, as
 * `updatedInput` of the permission response, or "hold" to leave it open until it is withdrawn.
 * Any other dialog is a plain permission request: a choice picks "8", a text box gets "Log each
 * retry", and `dialog` records its title.
 */
function rpcUi() {
  const dialog = vi.fn((_title: string, _options?: unknown) => undefined);
  const requests: QuestionnaireRequest[] = [];
  const closed: string[] = [];
  const answerWith: {
    next: (request: QuestionnaireRequest) => Record<string, unknown> | "hold" | undefined;
  } = { next: () => undefined };
  const ui = {
    notify: vi.fn((message: string) => {
      const id = readQuestionnaireClosed(message);
      if (id) closed.push(id);
    }),
    select: vi.fn(async (title: string, options: string[]) => {
      dialog(title, options);
      return "8";
    }),
    input: vi.fn(async (title: string, _placeholder?: string, opts?: { signal?: AbortSignal }) => {
      const request = readQuestionnaireDialog(title);
      if (!request) {
        dialog(title);
        return "Log each retry";
      }
      requests.push(request);
      const updatedInput = answerWith.next(request);
      if (updatedInput === undefined) return undefined; // dismissed
      if (updatedInput === "hold")
        return new Promise<undefined>((done) =>
          opts?.signal?.addEventListener("abort", () => done(undefined)),
        );
      const permission = questionnairePermission("request-1", request, {
        provider: "pi",
        label: "Pi",
      });
      return JSON.stringify(questionnaireAnswer(permission, updatedInput));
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
  return { ui: ui as unknown as ExtensionUIContext, dialog, requests, closed, answerWith };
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
const ASK_ONE = tool("ask", {
  questions: [{ question: "Which attempt limit?", options: [{ label: "5" }, { label: "8" }] }],
});
const ANSWERED =
  'The user answered:\n- Which attempt limit? → "8"\n- Anything else? → "Log each retry" (own words)';
/** What Paseo sends back for the questionnaire: answers by header (`Q<n>`: no question has one). */
const PICKED = { answers: { Q1: "8", Q2: "Log each retry" } };

it("raises every pi-ask questionnaire as one Paseo question request, watched or not", async () => {
  const { channel, router, model } = provider();
  const { ui, dialog, requests, closed, answerWith } = rpcUi();
  let bus: Parameters<typeof listFormConsumers>[0] | undefined;
  const script = withChannel(
    channel,
    defineScenario({
      replies: [],
      prompts: {
        "Ask unwatched": [[ASK], "Using what you picked."],
        "Ask watched": [[ASK], "Using what you picked."],
        "Ask one": [[ASK_ONE], "Using what you picked."],
        "Ask incomplete": [[ASK], "Using what you picked."],
        "Ask, then lose the channel": [[ASK], "Using what you picked."],
        "Ask without the channel": [[ASK], "Using what you picked."],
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
  const questions = (request: QuestionnaireRequest) => request.questions.map((q) => q.question);

  // No client answers forms: the questionnaire is still one question request, not two dialogs.
  answerWith.next = () => PICKED;
  await pi.prompt("Ask unwatched");
  expect(listFormConsumers(bus!)).toEqual([{ name: "paseo" }]);
  expect(requests).toHaveLength(1);
  expect(questions(requests[0]!)).toEqual(["Which attempt limit?", "Anything else?"]);
  expect(runsOf(pi, "ask").at(-1)!.text).toBe(ANSWERED);
  expect(dialog).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(model("ask.questions")).toBeNull());

  // A client that answers forms watches too: nothing changes.
  const stop = router.answerForms(AGENT);
  cleanups.push(stop);
  await pi.prompt("Ask watched");
  expect(requests).toHaveLength(2);
  expect(runsOf(pi, "ask").at(-1)!.text).toBe(ANSWERED);
  expect(dialog).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(model("ask.questions")).toBeNull());

  // One single-select question is a question request as well, not a native choice dialog.
  answerWith.next = () => ({ answers: { Q1: "8" } });
  await pi.prompt("Ask one");
  expect(requests).toHaveLength(3);
  expect(questions(requests[2]!)).toEqual(["Which attempt limit?"]);
  expect(runsOf(pi, "ask").at(-1)!.text).toContain('Which attempt limit? → "8"');
  expect(dialog).not.toHaveBeenCalled();

  // An answer leaving a question blank is refused by pi-ask; the same questionnaire is raised
  // again and the second answer completes it.
  const replies = [{ answers: { Q1: "8" } }, PICKED];
  answerWith.next = () => replies.shift();
  await pi.prompt("Ask incomplete");
  expect(requests).toHaveLength(5);
  expect(requests[4]!.questionnaireId).toBe(requests[3]!.questionnaireId);
  expect(runsOf(pi, "ask").at(-1)!.text).toBe(ANSWERED);
  expect(dialog).not.toHaveBeenCalled();

  // The channel goes down while a request is open: it is withdrawn, and pi-ask asks through
  // Pi's own dialogs.
  answerWith.next = () => "hold";
  const left = pi.prompt("Ask, then lose the channel");
  await vi.waitFor(() => expect(requests).toHaveLength(6));
  channel.close();
  await left;
  expect(closed).toEqual([requests[5]!.questionnaireId]);
  expect(listFormConsumers(bus!)).toEqual([]);
  expect(runsOf(pi, "ask").at(-1)!.text).toBe(ANSWERED);
  expect(dialog.mock.calls.map(([title]) => title)).toEqual([
    "(1/2) Which attempt limit?",
    "(2/2) Anything else?",
  ]);

  // With the channel still down, the next questionnaire is asked the same way.
  await pi.prompt("Ask without the channel");
  expect(requests).toHaveLength(6);
  expect(dialog).toHaveBeenCalledTimes(4);
  expect(runsOf(pi, "ask").at(-1)!.text).toBe(ANSWERED);

  await pi.dispose();
  expect(pi.extensionErrors).toEqual([]);
});
