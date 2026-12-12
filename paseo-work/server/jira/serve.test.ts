import { describe, expect, it, vi } from "vitest";

import { DEFAULT_JIRA_SETTINGS, jiraStateSchema, type JiraState } from "../../shared/jira.ts";
import { createAgentFeed } from "../agents.ts";
import { createWorkHub } from "../hub.ts";
import { serveWork, type WorkRpcServer } from "../serve.ts";
import { adfToText } from "./adf.ts";
import { fakeTwg } from "./fake-twg.ts";
import { createJiraService } from "./service.ts";
import { createTwgClient } from "./twg.ts";

type Handler = (input: unknown, context: unknown) => unknown;

function setup() {
  const twg = fakeTwg();
  const jira = createJiraService({
    client: createTwgClient({ run: twg.run, config: () => DEFAULT_JIRA_SETTINGS }),
    settings: {
      read: async () => ({ status: "ready", values: DEFAULT_JIRA_SETTINGS }),
      subscribe: () => () => undefined,
    },
  });
  const hub = createWorkHub({ feed: createAgentFeed(), sources: [] });
  const handlers = new Map<string, Handler>();
  const server = {
    handle: (contract: { name: string }, handler: Handler) =>
      void handlers.set(contract.name, handler),
  } as unknown as WorkRpcServer;
  serveWork(server, hub, jira);
  return { twg, jira, handlers };
}

describe("serving tickets", () => {
  it("registers work.tickets and work.jira.refresh with valid names", () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual([
      "work.answer",
      "work.jira.refresh",
      "work.run",
      "work.tickets",
      "work.watch",
    ]);
    for (const name of handlers.keys()) expect(name).toMatch(/^[a-z][a-z0-9._-]*$/);
  });

  it("pushes the state to a subscriber, then each change, and releases on abort", async () => {
    const { handlers, jira } = setup();
    const pushed: JiraState[] = [];
    const controller = new AbortController();
    const done = handlers.get("work.tickets")!(
      {},
      { signal: controller.signal, push: async (state: JiraState) => void pushed.push(state) },
    ) as Promise<void>;
    expect(pushed[0]!.status.state).toBe("loading");
    await vi.waitFor(() => expect(pushed.at(-1)!.status.state).toBe("ok"));
    for (const state of pushed) expect(jiraStateSchema.safeParse(state).success).toBe(true);
    expect(jira.holders()).toBe(1);
    controller.abort();
    await done;
    expect(jira.holders()).toBe(0);
  });

  it("work.jira.refresh answers with the state after the read", async () => {
    const { handlers } = setup();
    const state = (await handlers.get("work.jira.refresh")!({}, {})) as JiraState;
    expect(jiraStateSchema.parse(state).status.state).toBe("ok");
    expect(state.tickets.length).toBeGreaterThan(0);
  });
});

describe("adfToText", () => {
  const text = (value: string, marks?: unknown[]) => ({ type: "text", text: value, marks });
  it("turns blocks into lines, lists into dashes and numbers, and keeps link addresses", () => {
    expect(
      adfToText({
        type: "doc",
        content: [
          { type: "heading", content: [text("Plan")] },
          {
            type: "paragraph",
            content: [
              text("See "),
              text("the docs", [{ type: "link", attrs: { href: "https://x.test/d" } }]),
              { type: "hardBreak" },
              { type: "mention", attrs: { text: "@ada" } },
            ],
          },
          {
            type: "orderedList",
            content: [
              { type: "listItem", content: [{ type: "paragraph", content: [text("a")] }] },
              { type: "listItem", content: [{ type: "paragraph", content: [text("b")] }] },
            ],
          },
          { type: "codeBlock", content: [text("x = 1")] },
        ],
      }),
    ).toBe("Plan\nSee the docs (https://x.test/d)\n@ada\n1. a\n2. b\nx = 1");
  });

  it("passes plain strings through and treats anything else as empty", () => {
    expect(adfToText(" hello ")).toBe("hello");
    expect(adfToText(null)).toBe("");
    expect(adfToText({ nonsense: true })).toBe("");
  });
});
