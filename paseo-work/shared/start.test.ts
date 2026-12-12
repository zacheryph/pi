import { describe, expect, it } from "vitest";

import { branchName, freeBranchName, MAX_SLUG_CHARS, slugify, workTicketStart } from "./start.ts";

describe("slugify", () => {
  it("lowercases and joins words with dashes", () => {
    expect(slugify("Fix the Login Redirect")).toBe("fix-the-login-redirect");
  });
  it("makes text ASCII-safe", () => {
    expect(slugify("Überprüfe café / naïve: 日本語 \u{1F680}")).toBe("uberprufe-cafe-naive");
  });
  it("collapses runs and trims dashes", () => {
    expect(slugify("  --[API]:: rate   limits!! ")).toBe("api-rate-limits");
  });
  it("is empty when nothing usable remains", () => {
    expect(slugify("日本語 !!!")).toBe("");
    expect(slugify("")).toBe("");
  });
  it("bounds its length without a trailing dash", () => {
    const slug = slugify("word ".repeat(40));
    expect(slug.length).toBeLessThanOrEqual(MAX_SLUG_CHARS);
    expect(slug.endsWith("-")).toBe(false);
    expect(slugify(`${"a".repeat(39)} b`)).toBe("a".repeat(39));
  });
});

describe("branchName", () => {
  it("keeps the key's case and lowercases the slug", () => {
    expect(branchName("WRK-3", "Fix Login")).toBe("WRK-3-fix-login");
  });
  it("is just the key with no summary", () => {
    expect(branchName("WRK-3", "")).toBe("WRK-3");
    expect(branchName("WRK-3", "***")).toBe("WRK-3");
  });
});

describe("freeBranchName", () => {
  it("keeps a free name", () => {
    expect(freeBranchName("WRK-3-x", ["main"])).toBe("WRK-3-x");
  });
  it("adds -2, then -3, comparing without case", () => {
    expect(freeBranchName("WRK-3-x", ["wrk-3-x"])).toBe("WRK-3-x-2");
    expect(freeBranchName("WRK-3-x", ["WRK-3-x", "wrk-3-X-2"])).toBe("WRK-3-x-3");
  });
});

describe("work.ticket.start input", () => {
  const base = {
    key: "WRK-3",
    placement: { kind: "current", workspaceId: "w1" },
    provider: "pi",
    model: "scripted",
    idempotencyKey: "0123456789",
  };
  const parse = (extra: object) => workTicketStart.input.safeParse({ ...base, ...extra });
  it("accepts both placements and defaults the extra text", () => {
    const result = parse({});
    expect(result.success && result.data.extra).toBe("");
    expect(parse({ placement: { kind: "worktree", projectId: "p1" } }).success).toBe(true);
  });
  it("refuses a bad key, branch, or an empty provider", () => {
    expect(parse({ key: "wrk" }).success).toBe(false);
    expect(
      parse({ placement: { kind: "worktree", projectId: "p", branch: "-x; rm" } }).success,
    ).toBe(false);
    expect(parse({ provider: "" }).success).toBe(false);
    expect(parse({ idempotencyKey: "x" }).success).toBe(false);
  });
});
