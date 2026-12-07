// Now Playing for Paseo: controls the music player on the computer that runs
// the Paseo daemon. Each platform has a backend (server/backends/):
// JavaScript for Automation on macOS, MPRIS through playerctl on Linux, and
// the Windows media controls on Windows. No account or API key is needed.
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  DEFAULT_SETTINGS,
  nowPlayingSettings,
  playerArtwork,
  playerControl,
  playerWatch,
} from "./shared/rpc.ts";
import type { Backend } from "./server/backends/common.ts";
import { createLinuxBackend } from "./server/backends/linux.ts";
import { macosBackend, musicArtwork } from "./server/backends/macos.ts";
import { createWindowsBackend } from "./server/backends/windows.ts";
import { lookupArtwork } from "./server/itunes.ts";
import { createNowPlaying } from "./server/player.ts";

function createBackend(): Backend | null {
  switch (process.platform) {
    case "darwin":
      return macosBackend;
    case "linux":
      return createLinuxBackend();
    case "win32":
      return createWindowsBackend();
    default:
      return null;
  }
}

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(nowPlayingSettings);
  const nowPlaying = createNowPlaying({
    backend: createBackend(),
    async settings() {
      const state = await settings.read();
      return state.status === "ready" ? state.values : DEFAULT_SETTINGS;
    },
    musicArtwork,
    lookupArtwork: (track) => lookupArtwork(track),
    log: (message) => console.warn(`now-playing: ${message}`),
  });

  server.handle(playerWatch, (_input, context) => {
    const unwatch = nowPlaying.watch((event) => void context.push(event));
    context.signal.addEventListener("abort", unwatch, { once: true });
  });
  server.handle(playerControl, (control) => nowPlaying.control(control));
  server.handle(playerArtwork, async ({ key }) => ({ url: await nowPlaying.artwork(key) }));

  return () => nowPlaying.stop();
}
