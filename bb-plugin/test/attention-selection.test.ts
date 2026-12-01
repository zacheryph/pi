import { describe, expect, it } from "vitest";
import { nextSelection } from "../ui/attention.tsx";

describe("nextSelection", () => {
  const before = ["a", "b", "c", "d"];

  it("keeps the selected row while it is listed", () => {
    expect(nextSelection("b", before, ["a", "b", "d"])).toBe("b");
  });

  it("moves to the next row still listed once the selected one goes", () => {
    expect(nextSelection("b", before, ["a", "c", "d"])).toBe("c");
    expect(nextSelection("b", before, ["a", "d"])).toBe("d");
  });

  it("falls back to the row before, then the first, then nothing", () => {
    expect(nextSelection("d", before, ["a", "b"])).toBe("b");
    expect(nextSelection("x", before, ["c", "d"])).toBe("c");
    expect(nextSelection(undefined, [], ["c", "d"])).toBe("c");
    expect(nextSelection("a", before, [])).toBeUndefined();
  });
});
