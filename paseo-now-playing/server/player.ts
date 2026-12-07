// The player core: reads and controls the music app through a platform
// backend, serves artwork for the keys it reported, and keeps one poll loop
// running while any panel watches.
import { playerSchema } from "../shared/player-schema.ts";
import type { Control, Player, Track } from "../shared/player-schema.ts";
import type { NowPlayingSettings, PlayerEvent } from "../shared/rpc.ts";
import type { Backend } from "./backends/common.ts";

export const UNSUPPORTED_REASON = "Now Playing needs a Paseo server on macOS, Linux, or Windows.";
const POLL_MS = 1000;
const REMEMBERED = 20;

export interface NowPlayingOptions {
  /** Null on a platform with no backend. */
  backend: Backend | null;
  settings(): Promise<NowPlayingSettings>;
  /** Apple Music's own artwork for a library track (macOS). */
  musicArtwork(key: string): Promise<string | null>;
  /** A cover for a streamed Apple Music track, found on the web. */
  lookupArtwork(track: Track): Promise<string | null>;
  log(message: string): void;
  intervalMs?: number;
}

export interface NowPlaying {
  /** Sends a control; open panels get the new state as well. */
  control(action: Control): Promise<Player>;
  /** The image for an artwork key the player reported, or null. */
  artwork(key: string): Promise<string | null>;
  /**
   * Calls `listener` with the last state at once, then on every change. The
   * first watcher starts the poll loop; the last one to leave stops it.
   */
  watch(listener: (event: PlayerEvent) => void): () => void;
  stop(): void;
}

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Keeps a small insertion-ordered map: a key read again moves to the end. */
function remember<V>(map: Map<string, V>, key: string, value: V) {
  map.delete(key);
  if (map.size >= REMEMBERED) map.delete(map.keys().next().value!);
  map.set(key, value);
}

export function createNowPlaying(options: NowPlayingOptions): NowPlaying {
  const { backend } = options;
  // The player last seen playing or controlled. "auto" checks it first.
  let lastSource = "spotify";
  const artworkCache = new Map<string, string | null>();
  // Recent tracks by artwork key, so the artwork RPC accepts only a key the
  // player reported and knows what to load.
  const artworkTracks = new Map<string, Track>();

  const watchers = new Set<(event: PlayerEvent) => void>();
  let last: PlayerEvent | null = null;
  let lastJson = "";
  let timer: ReturnType<typeof setInterval> | undefined;
  let inFlight = false;
  let stopped = false;
  // Counts controls sent. A poll that started before a newer control holds
  // the old state, so it must not overwrite the newer one.
  let controls = 0;

  async function read(action: "state" | Control): Promise<Player> {
    if (backend === null) return { status: "unsupported", reason: UNSUPPORTED_REASON };
    const { app } = await options.settings();
    const result = playerSchema.parse(await backend.player(action, app, lastSource));
    if (result.status !== "ready") return result;
    const artwork = result.track?.artwork;
    if (artwork != null && artwork.kind !== "url")
      remember(artworkTracks, artwork.key, result.track!);
    if (action !== "state" || result.state === "playing") lastSource = result.source;
    return result;
  }

  function publish(event: PlayerEvent) {
    const json = JSON.stringify(event);
    if (json === lastJson) return;
    last = event;
    lastJson = json;
    for (const watcher of watchers) watcher(event);
  }

  async function poll() {
    if (inFlight || stopped) return;
    inFlight = true;
    const seen = controls;
    try {
      const player = await read("state");
      if (seen === controls) publish({ type: "player", player });
    } catch (cause) {
      if (seen === controls) publish({ type: "error", message: messageOf(cause) });
    } finally {
      inFlight = false;
    }
  }

  function halt() {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
    last = null;
    lastJson = "";
  }

  return {
    async control(action) {
      const sent = ++controls;
      const player = await read(action);
      if (sent === controls) publish({ type: "player", player });
      return player;
    },

    async artwork(key) {
      const track = artworkTracks.get(key);
      const artwork = track?.artwork;
      if (track === undefined || backend === null || artwork == null || artwork.kind === "url") {
        return null;
      }
      if (artwork.kind === "local") {
        // Do not cache a miss: some players add the image a moment later.
        if (!artworkCache.has(key)) {
          const url = await backend.localArtwork(key, track);
          if (url === null) return null;
          remember(artworkCache, key, url);
        }
        return artworkCache.get(key) ?? null;
      }
      if (!artworkCache.has(key)) {
        let url = artwork.embedded ? await options.musicArtwork(key) : null;
        if (url === null && (await options.settings()).artworkLookup) {
          try {
            url = await options.lookupArtwork(track);
          } catch (cause) {
            // Do not cache a network failure; the next track change retries.
            options.log(`Artwork lookup failed: ${messageOf(cause)}`);
            return null;
          }
        }
        remember(artworkCache, key, url);
      }
      return artworkCache.get(key) ?? null;
    },

    watch(listener) {
      if (stopped) return () => {};
      watchers.add(listener);
      if (last !== null) listener(last);
      if (timer === undefined) {
        timer = setInterval(() => void poll(), options.intervalMs ?? POLL_MS);
        void poll();
      }
      return () => {
        watchers.delete(listener);
        if (watchers.size === 0) halt();
      };
    },

    stop() {
      stopped = true;
      watchers.clear();
      halt();
    },
  };
}
