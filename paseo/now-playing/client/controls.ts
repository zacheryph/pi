// Plain helpers behind the player view: no React Native, so tests run them in Node.
import { APP_NAMES } from "../shared/player-schema.ts";
import type { Control, Player, RepeatMode } from "../shared/player-schema.ts";

export type ReadyPlayer = Extract<Player, { status: "ready" }>;

export function formatTime(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

export const REPEAT_LABELS: Record<RepeatMode, string> = {
  off: "Repeat is off",
  all: "Repeating all",
  one: "Repeating one track",
};

/** The repeat mode a press moves to, among the modes this player has. */
export function nextRepeat(repeat: RepeatMode, modes: readonly RepeatMode[]): RepeatMode {
  return modes[(modes.indexOf(repeat) + 1) % modes.length] ?? "off";
}

/** Where a press at `x` of a `width`-wide track lands, clamped to 0…max. */
export function valueAt(x: number, width: number, max: number): number {
  if (width <= 0 || max <= 0) return 0;
  return Math.min(max, Math.max(0, (x / width) * max));
}

/** What the panel says instead of the player, or null when the player is ready. */
export function notice(player: Player): string | null {
  switch (player.status) {
    case "unsupported":
      return player.reason ?? "Now Playing needs a Paseo server on macOS, Linux, or Windows.";
    case "not-installed":
      return `${APP_NAMES[player.app]} is not installed on the Paseo server.`;
    case "not-running":
      return player.launchApp === null
        ? "Start a song in any music player on the Paseo server."
        : "No music app is running.";
    case "ready":
      return null;
  }
}

export interface PlayerActions {
  toggle: () => void;
  next: () => void;
  previous: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  seek: (positionSec: number) => void;
  /** Sends volume while the user drags, at most every 150 ms. */
  volumeInput: (volume: number) => void;
  /** Sends the final volume at once. */
  volumeCommit: (volume: number) => void;
  /** Drops a queued volume, for when the view goes away. */
  dispose: () => void;
}

export function playerActions(
  player: Pick<ReadyPlayer, "shuffling" | "repeat" | "repeatModes">,
  send: (control: Control) => void,
): PlayerActions {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: number | null = null;
  const flush = () => {
    timer = null;
    if (pending === null) return;
    send({ action: "volume", volume: pending });
    pending = null;
  };
  const queue = (volume: number) => {
    pending = Math.round(Math.max(0, Math.min(100, volume)));
    if (timer === null) timer = setTimeout(flush, 150);
  };
  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return {
    toggle: () => send({ action: "toggle" }),
    next: () => send({ action: "next" }),
    previous: () => send({ action: "previous" }),
    toggleShuffle: () => send({ action: "shuffle", on: !player.shuffling }),
    cycleRepeat: () =>
      send({ action: "repeat", mode: nextRepeat(player.repeat, player.repeatModes) }),
    seek: (positionSec) => send({ action: "seek", positionSec: Math.max(0, positionSec) }),
    volumeInput: queue,
    volumeCommit: (volume) => {
      queue(volume);
      cancel();
      flush();
    },
    dispose: () => {
      cancel();
      pending = null;
    },
  };
}
