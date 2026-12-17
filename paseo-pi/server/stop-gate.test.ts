import { describe, expect, it } from "vitest";

import type { Logger } from "./logger.js";
import { createStopGate, FIRST_VIEWS_TIMEOUT_MS, REPORTED_HOLD_MS } from "./stop-gate.js";

const none = { blocking: 0, owed: 0 };

function recording() {
  const lines: Array<[string, string | undefined]> = [];
  const record = (level: string) => (_context: object, message?: string) =>
    void lines.push([level, message]);
  const logger: Logger = {
    debug: record("debug"),
    info: record("info"),
    warn: record("warn"),
    error: record("error"),
  };
  return { logger, lines };
}

describe("the stop gate", () => {
  it("holds a session that just opened until its Pi sends its views", () => {
    let now = 0;
    const gate = createStopGate({ now: () => now });
    gate.open("s1", true);
    expect(gate.hold("s1", none)).toBe("first-views");
    now = FIRST_VIEWS_TIMEOUT_MS - 1;
    expect(gate.hold("s1", none)).toBe("first-views");
    gate.views("s1");
    expect(gate.hold("s1", none)).toBeNull();
  });

  it("lets a session go whose Pi never sends views, after the bound, and says so once", () => {
    let now = 0;
    const { logger, lines } = recording();
    const gate = createStopGate({ now: () => now, timeoutMs: 1_000, logger });
    gate.open("s1", true);
    expect(gate.hold("s1", none)).toBe("first-views");
    now = 1_000;
    expect(gate.hold("s1", none)).toBeNull();
    expect(gate.hold("s1", none)).toBeNull();
    expect(lines).toEqual([
      ["info", "Personal Pi keeps the session until its Pi sends its views"],
      [
        "warn",
        "Personal Pi heard no views from the session's Pi in time: it may stop before it says what it owes",
      ],
      ["info", "Personal Pi lets the session stop: nothing is owed"],
    ]);
  });

  it("does not wait for views from a Pi started without the extension, or an unknown session", () => {
    const gate = createStopGate();
    gate.open("s1", false);
    expect(gate.hold("s1", none)).toBeNull();
    expect(gate.hold("s9", { blocking: 1, owed: 1 })).toBeNull();
  });

  it("holds a session while it owes anything, and logs only each change", () => {
    const { logger, lines } = recording();
    const gate = createStopGate({ logger });
    gate.open("s1", true);
    gate.views("s1");
    expect(gate.hold("s1", none)).toBeNull();
    expect(gate.hold("s1", { blocking: 0, owed: 1 })).toBe("owed");
    expect(gate.hold("s1", { blocking: 0, owed: 1 })).toBe("owed");
    expect(gate.hold("s1", { blocking: 1, owed: 0 })).toBe("owed");
    expect(gate.hold("s1", none)).toBeNull();
    expect(lines).toEqual([
      ["info", "Personal Pi keeps the session: something is owed"],
      ["info", "Personal Pi lets the session stop: nothing is owed"],
    ]);
    // Closed, it is forgotten; opened again, it waits for views again.
    gate.close("s1");
    expect(gate.hold("s1", { blocking: 0, owed: 1 })).toBeNull();
    gate.open("s1", true);
    expect(gate.hold("s1", none)).toBe("first-views");
  });
  it("holds from an earlier report only for a while after the last connection ended", () => {
    let now = 0;
    const { logger, lines } = recording();
    const gate = createStopGate({ now: () => now, logger });
    const owed = { blocking: 0, owed: 1 };
    gate.open("s1", true);
    gate.views("s1");
    // Connected, what it owes holds it however long that takes.
    now = 10 * REPORTED_HOLD_MS;
    expect(gate.hold("s1", owed, "live")).toBe("owed");
    // Its connection ended (a reload in Pi): the last report holds it, for a while.
    gate.disconnected("s1");
    now += REPORTED_HOLD_MS - 1;
    expect(gate.hold("s1", owed, "reported")).toBe("owed");
    now += 1;
    expect(gate.hold("s1", owed, "reported")).toBeNull();
    expect(gate.hold("s1", owed, "reported")).toBeNull();
    // A new connection, and later its end, start the hold again.
    gate.views("s1");
    expect(gate.hold("s1", owed, "live")).toBe("owed");
    gate.disconnected("s1");
    expect(gate.hold("s1", owed, "reported")).toBe("owed");
    expect(lines.filter(([level]) => level === "warn")).toEqual([
      [
        "warn",
        "Personal Pi heard nothing from the session's Pi in time: what it last reported no longer holds it",
      ],
    ]);
  });
});
