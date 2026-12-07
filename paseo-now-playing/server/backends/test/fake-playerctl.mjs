#!/usr/bin/env node
// A stand-in for playerctl that plays from a JSON file instead of D-Bus, so
// tests and screenshots can drive the Linux backend with no desktop session.
// FAKE_PLAYERCTL_STATE names the file: { "players": [Player, ...] } where a
// Player is { name, instance?, status, volume, shuffle, loop, positionUs,
// index, tracks: [{ trackid, title, artist, album, lengthUs, artUrl }] }.
// Controls write the file back, as a real player would change its state.
import { readFileSync, writeFileSync } from "node:fs";

const file = process.env.FAKE_PLAYERCTL_STATE;
if (!file) {
  process.stderr.write("FAKE_PLAYERCTL_STATE is not set\n");
  process.exit(2);
}
const state = JSON.parse(readFileSync(file, "utf8"));
const players = state.players ?? [];
const save = () => writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};
const instance = (player) => player.instance ?? player.name;
const track = (player) => player.tracks?.[player.index ?? 0];

function field(player, name) {
  const current = track(player) ?? {};
  switch (name) {
    case "playerName":
      return player.name;
    case "playerInstance":
      return instance(player);
    case "status":
      return player.status;
    case "xesam:title":
      return current.title ?? "";
    case "xesam:artist":
      return current.artist ?? "";
    case "xesam:album":
      return current.album ?? "";
    case "mpris:length":
      return current.lengthUs === undefined ? "" : String(current.lengthUs);
    case "position":
      return String(player.positionUs ?? 0);
    case "volume":
      return player.volume === undefined ? "" : player.volume.toFixed(6);
    case "shuffle":
      return String(player.shuffle ?? false);
    case "loop":
      return player.loop ?? "";
    case "mpris:artUrl":
      return current.artUrl ?? "";
    case "mpris:trackid":
      return current.trackid ?? "";
    default:
      return "";
  }
}

const args = process.argv.slice(2);
if (players.length === 0) fail("No players found");

if (args[0] === "--list-all") {
  process.stdout.write(players.map((player) => `${instance(player)}\n`).join(""));
  process.exit(0);
}

if (args[0] === "--all-players" && args[1] === "metadata" && args[2] === "--format") {
  const format = args[3] ?? "";
  // Like playerctl, a player with nothing loaded prints no metadata line.
  const lines = players
    .filter((player) => track(player) !== undefined)
    .map((player) => format.replace(/\{\{([^}]+)\}\}/g, (_match, name) => field(player, name)));
  if (lines.length === 0) fail("No player could handle this command");
  process.stdout.write(lines.map((line) => `${line}\n`).join(""));
  process.exit(0);
}

if (args[0] !== "--player") fail(`fake playerctl: unsupported arguments ${args.join(" ")}`);
const player = players.find((candidate) => instance(candidate) === args[1]);
if (player === undefined) fail("No players found");
const [command, value] = args.slice(2);
const count = player.tracks?.length ?? 0;
const jump = (step) => {
  if (count === 0) return;
  player.index = ((player.index ?? 0) + step + count) % count;
  player.positionUs = 0;
};
switch (command) {
  case "status":
    process.stdout.write(`${player.status}\n`);
    process.exit(0);
  case "loop":
    if (value === undefined) {
      if (player.loop === undefined) fail("Could not get loop status");
      process.stdout.write(`${player.loop}\n`);
      process.exit(0);
    }
    player.loop = value;
    break;
  case "play":
    player.status = "Playing";
    break;
  case "pause":
    player.status = "Paused";
    break;
  case "play-pause":
    player.status = player.status === "Playing" ? "Paused" : "Playing";
    break;
  case "next":
    jump(1);
    break;
  case "previous":
    jump(-1);
    break;
  case "volume":
    player.volume = Number(value);
    break;
  case "position":
    player.positionUs = Math.round(Number(value) * 1e6);
    break;
  case "shuffle":
    player.shuffle = value === "On";
    break;
  default:
    fail(`fake playerctl: unsupported command ${command}`);
}
save();
