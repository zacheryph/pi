// Puts the fake playerctl in a directory of its own, with a state file it plays from.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface FakeTrack {
  trackid: string;
  title: string;
  artist: string;
  album: string;
  lengthUs: number;
  artUrl?: string;
}

export interface FakePlayer {
  name: string;
  instance?: string;
  status: "Playing" | "Paused" | "Stopped";
  volume?: number;
  shuffle?: boolean;
  loop?: "None" | "Playlist" | "Track";
  positionUs?: number;
  index?: number;
  tracks?: FakeTrack[];
}

const script = fileURLToPath(new URL("./fake-playerctl.mjs", import.meta.url));

/** `bin` holds only `playerctl`: put it first on PATH with FAKE_PLAYERCTL_STATE set to `stateFile`. */
export function fakePlayerctl(players: FakePlayer[]) {
  const dir = mkdtempSync(join(tmpdir(), "fake-playerctl-"));
  const bin = join(dir, "bin");
  const stateFile = join(dir, "state.json");
  const write = (next: FakePlayer[]) =>
    writeFileSync(stateFile, JSON.stringify({ players: next }, null, 2));
  write(players);
  mkdirSync(bin);
  writeFileSync(join(bin, "playerctl"), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(join(bin, "playerctl"), 0o755);
  return {
    dir,
    bin,
    stateFile,
    players: () =>
      (JSON.parse(readFileSync(stateFile, "utf8")) as { players: FakePlayer[] }).players,
    set: write,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
