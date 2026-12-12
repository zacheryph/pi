import { describe, expect, it } from "vitest";

import { fakeTwg, FIXTURES, ok } from "./fake-twg.ts";
import { adfToText } from "./adf.ts";
import {
  createTwgClient,
  MAX_COMMENT,
  MAX_COMMENTS,
  MAX_DESCRIPTION,
  TICKET_LIMIT,
  type TwgConfig,
} from "./twg.ts";

function setup(config: Partial<TwgConfig> = {}) {
  const twg = fakeTwg();
  let now = 0;
  const client = createTwgClient({
    run: twg.run,
    config: () => ({ site: "", projectKeys: [], sprintField: "", ...config }),
    now: () => now,
  });
  return { twg, client, advance: (ms: number) => void (now += ms) };
}

const doc = (...text: string[]) => ({
  type: "doc",
  content: text.map((value) => ({ type: "paragraph", content: [{ type: "text", text: value }] })),
});
const get = (issue: Record<string, unknown>) =>
  ok(JSON.stringify({ data: [{ key: "WRK-1", summary: "s", url: "u", ...issue }] }));

describe("the comment shape twg really sends", () => {
  it("reads a recorded `workitem get --comments` (which carries no custom fields, so no sprint)", async () => {
    const { client, twg } = setup();
    twg.override = ok(FIXTURES.getComments);
    const detail = await client.ticket("WRK-3");
    expect(detail).toMatchObject({
      key: "WRK-3",
      status: { name: "To Do", category: "new" },
      priority: "Medium",
      description: "",
    });
    expect(detail.comments).toEqual([
      {
        author: "Test User",
        created: expect.stringContaining("2026-12-12"),
        body: "Fixture comment for the Work plugin tests: bold and a link (https://example.com/docs).\n- first point\n- second point",
      },
    ]);
  });
});

describe("bounds on Jira's text", () => {
  it("survives nesting thousands deep", async () => {
    const { client, twg } = setup();
    // Written as text: on Node 24 (CI), JSON.stringify of this depth overflows the stack.
    const depth = 5000;
    const node =
      '{"type":"blockquote","content":['.repeat(depth) +
      '{"type":"text","text":"deep"}' +
      "]}".repeat(depth);
    twg.override = ok(
      `{"data":[{"key":"WRK-1","summary":"s","url":"u","description":{"type":"doc","content":[${node}]}}]}`,
    );
    const detail = await client.ticket("WRK-1");
    expect(detail.description).toBe("");
  });

  it("cuts a long description, keeps the last comments and cuts each", async () => {
    const { client, twg } = setup();
    const comments = Array.from({ length: 30 }, (_, i) => ({
      created: `c${i}`,
      body: doc(i === 29 ? "x".repeat(10_000) : `comment ${i}`),
    }));
    twg.override = get({ description: doc("d".repeat(50_000)), comments });
    const detail = await client.ticket("WRK-1");
    expect(detail.description.length).toBeLessThan(MAX_DESCRIPTION + 50);
    expect(detail.description).toContain("[cut: too long]");
    expect(detail.comments).toHaveLength(MAX_COMMENTS);
    expect(detail.comments[0]!.created).toBe("c10");
    expect(detail.comments.at(-1)!.body.length).toBeLessThan(MAX_COMMENT + 50);
  });
});

describe("lists", () => {
  it("says when a list reaches the most a read brings", async () => {
    const { client, twg } = setup({ sprintField: "customfield_10020" });
    const issues = Array.from({ length: TICKET_LIMIT }, (_, i) => ({
      key: `WRK-${i}`,
      summary: "s",
    }));
    twg.override = ok(JSON.stringify({ data: { issues } }));
    expect(await client.myTickets({ sprint: "any" })).toMatchObject({ truncated: true });
    twg.override = ok(JSON.stringify({ data: { issues: issues.slice(1) } }));
    expect(await client.myTickets({ sprint: "any" })).toMatchObject({ truncated: false });
  });

  it("does not look for the sprint field again for each list, only after a minute", async () => {
    const { client, twg, advance } = setup();
    twg.noSprintTickets = true;
    for (const sprint of ["current", "next", "any"] as const) await client.myTickets({ sprint });
    const lookups = () => twg.calls.filter((args) => args.includes("*all")).length;
    expect(lookups()).toBe(1);
    advance(61_000);
    await client.myTickets({ sprint: "current" });
    expect(lookups()).toBe(2);
  });

  it("offers a way to sign in", () => {
    expect(setup().client.signIn).toEqual({ command: ["twg", "login"], label: "Sign in to Jira" });
  });
});

describe("ADF lists", () => {
  it("indents a nested list under its item", () => {
    const text = (value: string) => ({
      type: "paragraph",
      content: [{ type: "text", text: value }],
    });
    const item = (...content: unknown[]) => ({ type: "listItem", content });
    const doc = {
      type: "doc",
      content: [
        {
          type: "bulletList",
          content: [item(text("outer"), { type: "bulletList", content: [item(text("inner"))] })],
        },
      ],
    };
    expect(adfToText(doc)).toBe("- outer\n  - inner");
  });
});
