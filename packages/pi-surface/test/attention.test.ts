import { describe, expect, it } from "vitest";
import {
  ATTENTION_VIEW_SUFFIX,
  isAttentionModel,
  isAttentionUrl,
  isViewModel,
  MAX_ATTENTION_DETAIL,
  MAX_ATTENTION_ID,
  MAX_ATTENTION_ITEMS,
  MAX_ATTENTION_REASON,
  MAX_ATTENTION_TITLE,
  MAX_ATTENTION_URL,
  VIEW_ID,
  type AttentionItem,
  type AttentionModel,
} from "#src/index";

const SINCE = 1_700_000_000_000;

const review = (id: string, extra: Partial<AttentionItem> = {}): AttentionItem => ({
  id,
  rev: "a13c90e",
  category: "review",
  title: [{ text: "Review ", bold: true }, id],
  reason: "Checkout cleanup · draft at a13c90e",
  state: "ready",
  since: SINCE,
  observedAt: SINCE + 1_000,
  link: { url: "https://github.com/acme/web/pull/42", label: "acme/web#42" },
  open: { action: "git.attention-open", args: { id } },
  dismiss: { action: "git.attention-dismiss", args: { id, rev: "a13c90e" } },
  reply: { action: "git.attention-reply", args: { id, rev: "a13c90e" } },
  ...extra,
});

const attention: AttentionModel = {
  items: [
    review("pr:github.com/acme/web#42"),
    // Raised by a running process, such as a subagent waiting to report.
    review("live:1", { link: undefined, live: true }),
    review("pr:github.com/acme/web#40", { state: "stale", rev: undefined }),
  ],
  total: 5,
};

/** A deep copy with one path changed: `set(model, ["a", 0, "b"], value)`. */
function set(value: unknown, path: readonly (string | number)[], next: unknown): unknown {
  const copy = structuredClone(value) as Record<string | number, unknown>;
  let at = copy;
  for (const key of path.slice(0, -1)) at = at[key] as Record<string | number, unknown>;
  at[path.at(-1)!] = next;
  return copy;
}

describe("attention model", () => {
  it("accepts owed items, with or without their optional fields", () => {
    expect(isAttentionModel(attention)).toBe(true);
    expect(isViewModel("attention", attention)).toBe(true);
    expect(isAttentionModel({ items: [], total: 0 })).toBe(true);
    const minimal = { id: "x", category: "findings", title: "Read", state: "ready", since: 0 };
    expect(isAttentionModel({ items: [minimal], total: 1 })).toBe(true);
    expect(VIEW_ID.test(`git${ATTENTION_VIEW_SUFFIX}`)).toBe(true);
  });

  it("refuses malformed items", () => {
    const bad: [string, unknown][] = [
      ["no items", { total: 0 }],
      ["total under the items", set(attention, ["total"], 2)],
      ["fractional total", set(attention, ["total"], 3.5)],
      ["duplicate ids", set(attention, ["items", 1, "id"], "pr:github.com/acme/web#42")],
      ["blank id", set(attention, ["items", 0, "id"], " ")],
      ["blank rev", set(attention, ["items", 0, "rev"], "")],
      ["category case", set(attention, ["items", 0, "category"], "Review")],
      ["category spaces", set(attention, ["items", 0, "category"], "to review")],
      ["empty title", set(attention, ["items", 0, "title"], "")],
      ["bad title span", set(attention, ["items", 0, "title"], [{ text: "x", tone: "loud" }])],
      ["state", set(attention, ["items", 0, "state"], "done")],
      ["since NaN", set(attention, ["items", 0, "since"], Number.NaN)],
      ["observedAt string", set(attention, ["items", 0, "observedAt"], "now")],
      ["link without label", set(attention, ["items", 0, "link", "label"], "")],
      ["http link", set(attention, ["items", 0, "link", "url"], "http://github.com/acme")],
      ["script link", set(attention, ["items", 0, "link", "url"], "javascript:alert(1)")],
      ["bad open", set(attention, ["items", 0, "open"], { action: "Open" })],
      ["bad dismiss args", set(attention, ["items", 0, "dismiss", "args"], Number.NaN)],
      ["bad reply", set(attention, ["items", 0, "reply"], { action: "" })],
      ["live false", set(attention, ["items", 0, "live"], false)],
      ["detail not content", set(attention, ["items", 0, "detail"], 42)],
      ["detail bad block", set(attention, ["items", 0, "detail"], [{ heading: 1 }])],
      ["detail unknown block", set(attention, ["items", 0, "detail"], [{ table: [] }])],
      ["detail bad field", set(attention, ["items", 0, "detail"], [{ fields: [["a"]] }])],
      ["bad loadDetail", set(attention, ["items", 0, "loadDetail"], { action: "Load" })],
      [
        "loadDetail args",
        set(attention, ["items", 0, "loadDetail"], { action: "git.load", args: Number.NaN }),
      ],
    ];
    for (const [name, value] of bad) expect(isAttentionModel(value), name).toBe(false);
  });

  it("enforces its bounds", () => {
    const many = (count: number) => ({
      items: Array.from({ length: count }, (_, i) => review(`i${i}`)),
      total: count,
    });
    expect(isAttentionModel(many(MAX_ATTENTION_ITEMS))).toBe(true);
    expect(isAttentionModel(many(MAX_ATTENTION_ITEMS + 1))).toBe(false);

    const at = (path: (string | number)[], value: unknown) =>
      isAttentionModel(set(attention, ["items", 0, ...path], value));
    const id = "i".repeat(MAX_ATTENTION_ID);
    expect(at(["id"], id) && at(["rev"], id)).toBe(true);
    expect(at(["id"], `${id}i`) || at(["rev"], `${id}i`)).toBe(false);
    // The title's bound counts every span's text together.
    const half = "t".repeat(MAX_ATTENTION_TITLE / 2);
    expect(at(["title"], [half, { text: half, bold: true }])).toBe(true);
    expect(at(["title"], [half, { text: `${half}t`, bold: true }])).toBe(false);
    const reason = "r".repeat(MAX_ATTENTION_REASON);
    expect(at(["reason"], reason)).toBe(true);
    expect(at(["reason"], `${reason}r`)).toBe(false);
  });

  it("takes an item's full detail and its loader, as either or both", () => {
    const detail = [
      { heading: "Question" },
      { fields: [["Queue", [{ text: "SQS", bold: true }, " or Redis"]] as const] },
      { text: "Which one?", tone: "accent" as const },
      { bullets: ["cheap", "fast"] },
      { lines: ["a", "b"], numbered: true },
    ];
    const loadDetail = { action: "git.attention-detail", args: { id: "x" } };
    const at = (extra: Partial<AttentionItem>) =>
      isAttentionModel({ items: [review("x", extra)], total: 1 });
    expect(at({ detail })).toBe(true);
    expect(at({ detail: "Plain text detail" })).toBe(true);
    expect(at({ loadDetail })).toBe(true);
    expect(at({ loadDetail: { action: "git.attention-detail" } })).toBe(true);
    expect(at({ detail, loadDetail })).toBe(true);
  });

  it("bounds an item's detail by every block's text together", () => {
    const at = (detail: unknown) =>
      isAttentionModel(set(attention, ["items", 0, "detail"], detail));
    const full = "d".repeat(MAX_ATTENTION_DETAIL);
    expect(at(full)).toBe(true);
    expect(at(`${full}d`)).toBe(false);
    expect(at([{ text: full }])).toBe(true);
    expect(at([{ text: `${full}d` }])).toBe(false);
    // Ten characters of each kind of block, filled to the bound with a text block.
    const parts = [
      { heading: "h".repeat(10) },
      { fields: [["l".repeat(4), ["v".repeat(3), { text: "w".repeat(3) }]]] },
      { bullets: ["b".repeat(5), "c".repeat(5)] },
      { lines: ["x".repeat(5), "y".repeat(5)] },
    ];
    const rest = MAX_ATTENTION_DETAIL - 40;
    expect(at([...parts, { text: "t".repeat(rest) }])).toBe(true);
    expect(at([...parts, { text: "t".repeat(rest + 1) }])).toBe(false);
    for (const [index, grow] of [
      [0, { heading: "h".repeat(11) }],
      [1, { fields: [["l".repeat(5), ["v".repeat(3), { text: "w".repeat(3) }]]] }],
      [1, { fields: [["l".repeat(4), ["v".repeat(3), { text: "w".repeat(4) }]]] }],
      [2, { bullets: ["b".repeat(5), "c".repeat(6)] }],
      [3, { lines: ["x".repeat(6), "y".repeat(5)] }],
    ] as const) {
      const grown = parts.map((part, i) => (i === index ? grow : part));
      expect(at([...grown, { text: "t".repeat(rest) }]), JSON.stringify(grow)).toBe(false);
    }
  });

  it("takes only https links a browser can parse, within the bound", () => {
    expect(isAttentionUrl("https://github.com/acme/web/pull/42")).toBe(true);
    expect(isAttentionUrl("HTTPS://GITHUB.COM/acme")).toBe(true);
    const long = `https://example.com/${"p".repeat(MAX_ATTENTION_URL - 20)}`;
    expect(long.length).toBe(MAX_ATTENTION_URL);
    expect(isAttentionUrl(long)).toBe(true);
    expect(isAttentionUrl(`${long}p`)).toBe(false);
    for (const url of ["http://github.com", "file:///etc/passwd", "data:text/html,x", "https:"])
      expect(isAttentionUrl(url), url).toBe(false);
    expect(isAttentionUrl(42)).toBe(false);
  });
});
