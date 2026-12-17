import { describe, expect, it } from "vitest";

import { MAX_ITEMS, readAttention } from "./items.ts";

const list = (items: unknown[], extra: object = {}) => ({ version: 1, items, ...extra });

describe("readAttention", () => {
  it("reads every attention.<name> list, whoever wrote it, and no other key", () => {
    expect(
      readAttention({
        "attention.todo": list([{ id: "a", title: "Pick a limit", category: "task", since: 1 }]),
        "attention.linear": list([{ id: "x", title: "Triage", state: "stale" }], { total: 4 }),
        "linear.issue": list([{ id: "no", title: "Not ours" }]),
        "attention.": list([{ id: "no", title: "No name" }]),
      }),
    ).toEqual([
      { name: "linear", items: [{ id: "x", title: "Triage", state: "stale" }], total: 4 },
      {
        name: "todo",
        items: [{ id: "a", title: "Pick a limit", category: "task", since: 1, state: "ready" }],
        total: 1,
      },
    ]);
  });

  it("leaves out what it cannot read", () => {
    expect(readAttention(undefined)).toEqual([]);
    expect(readAttention("attention.todo")).toEqual([]);
    expect(
      readAttention({
        "attention.a": { version: 2, items: [{ id: "a", title: "A" }] },
        "attention.b": { version: 1, items: "none" },
        "attention.c": list([]),
        "attention.d": list([null, { id: "a" }, { title: "b" }, { id: 1, title: "c" }]),
        "attention.e": list([
          { id: "a", title: "A", reason: 4, since: "soon" },
          { id: "a", title: "Again" },
        ]),
      }),
    ).toEqual([{ name: "e", items: [{ id: "a", title: "A", state: "ready" }], total: 1 }]);
  });

  it("keeps only links that are https", () => {
    const link = (url: string) =>
      readAttention({ "attention.a": list([{ id: "a", title: "A", link: { url } }]) })[0]!.items[0]!
        .link;
    expect(link("https://example.com/1")).toEqual({
      url: "https://example.com/1",
      label: "https://example.com/1",
    });
    expect(link("javascript:alert(1)")).toBeUndefined();
    expect(link("http://example.com")).toBeUndefined();
    expect(link("nonsense")).toBeUndefined();
  });

  it("reads a bounded number of items and counts the rest", () => {
    const items = Array.from({ length: MAX_ITEMS + 5 }, (_, i) => ({ id: `i${i}`, title: "T" }));
    const [read] = readAttention({ "attention.a": list(items, { total: items.length }) });
    expect(read!.items).toHaveLength(MAX_ITEMS);
    expect(read!.total).toBe(MAX_ITEMS + 5);
  });
});
