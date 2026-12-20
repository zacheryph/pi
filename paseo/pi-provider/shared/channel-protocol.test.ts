import { describe, expect, it } from "vitest";

import {
  CHANNEL_PROTOCOL_VERSION,
  encodeMessage,
  lineReader,
  parseExtensionMessage,
  parseProviderMessage,
  type ExtensionHello,
} from "./channel-protocol.js";

const bytes = (text: string) => new TextEncoder().encode(text);

function read(chunks: string[] | Uint8Array[], maxBytes?: number) {
  const lines: string[] = [];
  let overflows = 0;
  const reader = lineReader({
    onLine: (line) => lines.push(line),
    onOverflow: () => (overflows += 1),
    ...(maxBytes ? { maxBytes } : {}),
  });
  for (const chunk of chunks) reader.push(typeof chunk === "string" ? bytes(chunk) : chunk);
  return { lines, overflows };
}

describe("lineReader", () => {
  it("splits on newlines only, across chunks, and drops a trailing CR", () => {
    expect(read(["a\nb", "c\r\n", "d e\n", "unfinished"]).lines).toEqual(["a", "bc", "d e"]);
  });

  it("decodes a character split between chunks", () => {
    const all = bytes("é€\n");
    expect(read([all.subarray(0, 1), all.subarray(1, 3), all.subarray(3)]).lines).toEqual(["é€"]);
  });

  it("drops a line longer than the limit and resumes after it", () => {
    expect(read(["12345", "678\nok\n", "abcdefghij\n"], 7)).toEqual({
      lines: ["ok"],
      overflows: 2,
    });
  });
});

const hello: ExtensionHello = {
  type: "hello",
  version: CHANNEL_PROTOCOL_VERSION,
  token: "t",
  pid: 42,
  reason: "startup",
  session: { id: "s", cwd: "/w" },
};
const line = (value: unknown) => encodeMessage(value as ExtensionHello).trimEnd();

describe("parsing", () => {
  it("reads every message the extension sends", () => {
    const view = { id: "todo.widget", kind: "widget", title: "Todos", model: null };
    for (const message of [
      hello,
      { ...hello, session: { id: "s", cwd: "/w", file: "/w/s.jsonl" } },
      { type: "view", id: "todo.widget", view },
      { type: "view", id: "todo.widget", view: null },
      { type: "views", views: [view] },
      { type: "views", views: [{ ...view, error: "Too large to send" }] },
      { type: "action.result", requestId: "r", ok: true, result: 1 },
      { type: "action.result", requestId: "r", ok: false, error: "no" },
      { type: "close", reason: "quit" },
      { type: "close", reason: "reload", handover: false },
    ]) {
      expect(parseExtensionMessage(line(message))).toEqual(message);
    }
  });

  it("refuses what is not an extension message", () => {
    for (const bad of [
      "not json",
      "[]",
      line({ ...hello, token: "" }),
      line({ ...hello, reason: "later" }),
      line({ ...hello, session: { id: "s" } }),
      line({ type: "close", reason: "bored" }),
      line({ type: "close", reason: "new", handover: "yes" }),
      line({ type: "action", requestId: "r", action: "a.b" }),
      // Forms travel as views of kind `form`: there is no `form` message.
      line({ type: "form", form: null }),
      line({ type: "action.result", requestId: "r", ok: false, error: "" }),
      line({ type: "view", id: "x", view: { id: "x" } }),
      line({ type: "view", id: "x", view: { id: "y", kind: "widget", title: "", model: null } }),
      line({
        type: "views",
        views: [{ id: "x", kind: "widget", title: "", model: null, error: 1 }],
      }),
    ]) {
      expect(parseExtensionMessage(bad)).toBeUndefined();
    }
  });

  it("reads every message the provider sends, and only those", () => {
    for (const message of [
      { type: "hello", version: 1, next: "n" },
      { type: "action", requestId: "r", action: "todo.unblock", args: { id: "a" } },
      { type: "form.answer", requestId: "r", questionnaireId: "q", answer: { answers: [] } },
      { type: "form.answer", requestId: "r", questionnaireId: "q", answer: null },
      { type: "forms", answer: true },
      { type: "forms", answer: false },
    ]) {
      expect(parseProviderMessage(line(message))).toEqual(message);
    }
    expect(parseProviderMessage(line({ type: "forms" }))).toBeUndefined();
    expect(parseProviderMessage(line({ type: "forms", answer: "yes" }))).toBeUndefined();
    expect(parseProviderMessage(line(hello))).toBeUndefined();
    expect(parseProviderMessage(line({ type: "close", reason: "quit" }))).toBeUndefined();
  });
});
