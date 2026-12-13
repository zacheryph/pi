import { describe, expect, it } from "vitest";

import { DEFAULT_FILTER, ticketView } from "./ticket-view.ts";

describe("the ticket filter setting", () => {
  it("reads a good value, and defaults when the field is missing", () => {
    expect(ticketView.schema.parse({ filter: "next" })).toEqual({ filter: "next" });
    expect(ticketView.schema.parse({})).toEqual({ filter: DEFAULT_FILTER });
  });

  it("falls back to the default for a bad stored value, so the setting is never invalid", () => {
    for (const bad of [{ filter: "bogus" }, { filter: 3 }, { filter: null }, "x", null])
      expect(ticketView.schema.parse(bad)).toEqual({ filter: DEFAULT_FILTER });
  });
});
