import { describe, expect, it } from "vitest";

import { createReveal } from "./reveal.ts";

function setup() {
  const scrolled: number[] = [];
  return { reveal: createReveal((y) => scrolled.push(y)), scrolled };
}

describe("revealing a ticket", () => {
  it("scrolls once the section and the row are both known, in either order", () => {
    const { reveal, scrolled } = setup();
    reveal.focus({ id: "1", key: "WRK-3" });
    reveal.row("WRK-3", 40);
    expect(scrolled).toEqual([]);
    reveal.section(100);
    expect(scrolled).toEqual([140]);
    // Layouts that report again do not scroll again.
    reveal.row("WRK-3", 40);
    reveal.section(100);
    expect(scrolled).toEqual([140]);
  });

  it("scrolls at once when a tap names a row that is already laid out", () => {
    const { reveal, scrolled } = setup();
    reveal.section(100);
    reveal.row("WRK-3", 40);
    reveal.row("WRK-4", 200);
    reveal.focus({ id: "1", key: "WRK-3" });
    expect(scrolled).toEqual([140]);
    // The last offset is not reused: the next ticket scrolls to its own.
    reveal.focus({ id: "2", key: "WRK-4" });
    expect(scrolled).toEqual([140, 300]);
  });

  it("scrolls again for the same ticket when a new request names it", () => {
    const { reveal, scrolled } = setup();
    reveal.section(10);
    reveal.row("WRK-3", 5);
    reveal.focus({ id: "1", key: "WRK-3" });
    reveal.focus({ id: "1", key: "WRK-3" });
    reveal.focus({ id: "2", key: "WRK-3" });
    expect(scrolled).toEqual([15, 15, 15]);
  });

  it("scrolls after the rows moved even if the row reports nothing, and again if it moves", () => {
    const { reveal, scrolled } = setup();
    reveal.section(100);
    reveal.row("WRK-3", 400);
    reveal.focus({ id: "1", key: "WRK-3" });
    reveal.moved();
    expect(scrolled).toEqual([500, 500]);
    reveal.row("WRK-3", 20);
    expect(scrolled).toEqual([500, 500, 120]);
    reveal.row("WRK-3", 20);
    expect(scrolled).toHaveLength(3);
  });

  it("does nothing without a focus", () => {
    const { reveal, scrolled } = setup();
    reveal.section(1);
    reveal.row("WRK-3", 1);
    reveal.focus(null);
    expect(scrolled).toEqual([]);
  });
});
