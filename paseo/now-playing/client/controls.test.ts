import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Control } from "../shared/player-schema.ts";
import { formatTime, nextRepeat, notice, playerActions, valueAt } from "./controls.ts";

describe("player helpers", () => {
  it("formats times as minutes and seconds", () => {
    expect(formatTime(0)).toBe("0:00");
    expect(formatTime(65.9)).toBe("1:05");
    expect(formatTime(-3)).toBe("0:00");
  });

  it("cycles repeat through the modes the player has", () => {
    expect(nextRepeat("off", ["off", "all", "one"])).toBe("all");
    expect(nextRepeat("one", ["off", "all", "one"])).toBe("off");
    // Spotify has no "repeat one".
    expect(nextRepeat("all", ["off", "all"])).toBe("off");
    expect(nextRepeat("off", ["off"])).toBe("off");
  });

  it("maps a press on the track to a value", () => {
    expect(valueAt(50, 200, 100)).toBe(25);
    expect(valueAt(-10, 200, 100)).toBe(0);
    expect(valueAt(400, 200, 100)).toBe(100);
    expect(valueAt(10, 0, 100)).toBe(0);
  });

  it("explains each state that is not a player", () => {
    expect(notice({ status: "unsupported", reason: "Install playerctl." })).toBe(
      "Install playerctl.",
    );
    expect(notice({ status: "not-installed", app: "music" })).toBe(
      "Apple Music is not installed on the Paseo server.",
    );
    expect(notice({ status: "not-running", launchApp: null })).toBe(
      "Start a song in any music player on the Paseo server.",
    );
    expect(notice({ status: "not-running", launchApp: "spotify" })).toBe(
      "No music app is running.",
    );
  });
});

describe("player actions", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = () => {
    const sent: Control[] = [];
    const actions = playerActions(
      { shuffling: true, repeat: "all", repeatModes: ["off", "all", "one"] },
      (control) => sent.push(control),
    );
    return { sent, actions };
  };

  it("sends the opposite shuffle and the next repeat", () => {
    const { sent, actions } = setup();
    actions.toggleShuffle();
    actions.cycleRepeat();
    actions.seek(-4);
    expect(sent).toEqual([
      { action: "shuffle", on: false },
      { action: "repeat", mode: "one" },
      { action: "seek", positionSec: 0 },
    ]);
  });

  it("sends a dragged volume at most every 150 ms and the final one at once", () => {
    const { sent, actions } = setup();
    actions.volumeInput(10.4);
    actions.volumeInput(20);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(150);
    expect(sent).toEqual([{ action: "volume", volume: 20 }]);
    actions.volumeInput(30);
    actions.volumeCommit(140);
    expect(sent).toEqual([
      { action: "volume", volume: 20 },
      { action: "volume", volume: 100 },
    ]);
    vi.advanceTimersByTime(1000);
    expect(sent).toHaveLength(2);
  });

  it("drops a queued volume when disposed", () => {
    const { sent, actions } = setup();
    actions.volumeInput(40);
    actions.dispose();
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([]);
  });
});
