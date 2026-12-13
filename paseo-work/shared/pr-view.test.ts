import { describe, expect, it } from "vitest";

import { DEFAULT_PR_STATES, prView } from "./pr-view.ts";

describe("the pull request filter setting", () => {
  it("reads a good value, and defaults when the field is missing", () => {
    expect(prView.schema.parse({ states: ["merged"] })).toEqual({ states: ["merged"] });
    expect(prView.schema.parse({})).toEqual({ states: [...DEFAULT_PR_STATES] });
  });

  it("falls back to the default for a bad stored value, so the setting is never invalid", () => {
    for (const bad of [{ states: "open" }, { states: ["bogus"] }, { states: null }, "x", null, 3])
      expect(prView.schema.parse(bad)).toEqual({ states: [...DEFAULT_PR_STATES] });
  });
});
