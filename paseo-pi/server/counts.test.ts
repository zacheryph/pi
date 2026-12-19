import { describe, expect, it } from "vitest";

import type { ChannelView, JsonValue } from "../shared/channel-protocol.js";
import { countsKeyOf, publicCounts, settledCounts } from "./counts.js";

const view = (id: string, kind: string, model: JsonValue): ChannelView => ({
  id,
  kind,
  title: id,
  model,
});
const entry = { version: 1, source: "test" };

describe("countsKeyOf", () => {
  it("names an extension's counts after the extension, for summaries and forms alone", () => {
    expect(countsKeyOf({ id: "todo.summary", kind: "summary" })).toBe("counts.todo");
    expect(countsKeyOf({ id: "ask.questions", kind: "form" })).toBe("counts.ask");
    expect(countsKeyOf({ id: "todo.explorer", kind: "explorer" })).toBeUndefined();
    expect(countsKeyOf({ id: "Bad id.summary", kind: "summary" })).toBeUndefined();
  });
});

describe("publicCounts", () => {
  it("keeps counts by key, live ones apart, without zeros, sizes and what is malformed", () => {
    const model: JsonValue = {
      counts: [
        { key: "total", label: "subagents", value: 3 },
        { key: "running", label: "running", value: 2, live: true },
        { key: "failed", label: "failed", value: 0 },
        { key: "bytes", label: "stored", value: 900, unit: "bytes" },
        { key: "odd", label: "odd", value: "4" },
        null,
      ],
    };
    const found = publicCounts(view("subagent.summary", "summary", model), "test");
    expect(found).toEqual({ ...entry, counts: { total: 3 }, live: { running: 2 } });
    expect(settledCounts(found!)).toEqual({ ...entry, counts: { total: 3 } });
  });

  it("counts open questionnaires, which end with Pi's process", () => {
    const found = publicCounts(
      view("ask.questions", "form", { questionnaires: [{ id: "q1" }] }),
      "test",
    );
    expect(found).toEqual({ ...entry, live: { questions: 1 } });
    expect(settledCounts(found!)).toBeUndefined();
  });

  it("is nothing for a view with nothing to count", () => {
    expect(publicCounts(view("a.summary", "summary", { counts: [] }), "test")).toBeUndefined();
    expect(publicCounts(view("a.summary", "summary", null), "test")).toBeUndefined();
    expect(publicCounts(view("a.form", "form", { questionnaires: [] }), "test")).toBeUndefined();
  });
});
