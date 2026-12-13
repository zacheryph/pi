import { describe, expect, it } from "vitest";

import { createKeepOpen, type FeedHold } from "./keep-open.ts";

function holds() {
  const made: Array<{
    paseo: string;
    released: number;
    hold: FeedHold;
    fail(e: unknown): void;
    ok(): void;
  }> = [];
  const watch = (paseo: string): FeedHold => {
    let ok!: () => void;
    let fail!: (error: unknown) => void;
    const ready = new Promise<void>((resolve, reject) => {
      ok = resolve;
      fail = reject;
    });
    const entry = {
      paseo,
      released: 0,
      hold: {
        ready,
        release() {
          entry.released += 1;
        },
      } as FeedHold,
      fail,
      ok,
    };
    made.push(entry);
    return entry.hold;
  };
  return { made, watch };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("keeping the feed open", () => {
  it("holds the feed once when hooks fire together, and resolves with nothing", async () => {
    const { made, watch } = holds();
    const errors: unknown[] = [];
    const keep = createKeepOpen({ watch, onError: (error) => errors.push(error) });
    const results = await Promise.all([
      keep.hook({}, { paseo: "p" }),
      keep.hook({}, { paseo: "p" }),
      keep.hook({}, { paseo: "p" }),
    ]);
    expect(results).toEqual([undefined, undefined, undefined]);
    expect(made).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it("holds nothing without a paseo, and never throws", async () => {
    const { made, watch } = holds();
    const errors: unknown[] = [];
    const keep = createKeepOpen<string>({ watch, onError: (error) => errors.push(error) });
    await expect(keep.hook({}, {})).resolves.toBeUndefined();
    await expect(keep.hook({}, undefined as never)).resolves.toBeUndefined();
    expect(made).toHaveLength(0);
    const throwing = createKeepOpen<string>({
      watch: () => {
        throw new Error("boom");
      },
      onError: (error) => errors.push(error),
    });
    await expect(throwing.hook({}, { paseo: "p" })).resolves.toBeUndefined();
    expect(errors).toHaveLength(1);
  });

  it("drops a hold whose start failed and holds again on the next hook", async () => {
    const { made, watch } = holds();
    const errors: unknown[] = [];
    const keep = createKeepOpen({ watch, onError: (error) => errors.push(error) });
    await keep.hook({}, { paseo: "p" });
    made[0]!.fail(new Error("no feed"));
    await settle();
    expect(errors).toHaveLength(1);
    expect(made[0]!.released).toBe(1);
    await keep.hook({}, { paseo: "p" });
    expect(made).toHaveLength(2);
    made[1]!.ok();
    await settle();
    await keep.hook({}, { paseo: "p" });
    expect(made).toHaveLength(2);
  });

  it("releases the hold when closed during ready, takes no more, and reports a late failure", async () => {
    const { made, watch } = holds();
    const errors: unknown[] = [];
    const keep = createKeepOpen({ watch, onError: (error) => errors.push(error) });
    await keep.hook({}, { paseo: "p" });
    keep.close();
    expect(made[0]!.released).toBe(1);
    await keep.hook({}, { paseo: "p" });
    expect(made).toHaveLength(1);
    made[0]!.fail(new Error("closed"));
    await settle();
    expect(errors).toHaveLength(1);
    // Released once when closed; the late failure releases again, which the hub ignores.
    expect(made[0]!.released).toBe(2);
    keep.close();
    expect(made[0]!.released).toBe(2);
  });
});
