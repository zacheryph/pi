import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppPreference, Control, Player, Track } from "../shared/player-schema.ts";
import type { NowPlayingSettings, PlayerEvent } from "../shared/rpc.ts";
import type { Backend } from "./backends/common.ts";
import { createNowPlaying, UNSUPPORTED_REASON, type NowPlayingOptions } from "./player.ts";

const track = (artwork: Track["artwork"], name = "Harbor Lights"): Track => ({
  id: name,
  name,
  artist: "The Long Weekends",
  album: "Low Tide",
  durationSec: 200,
  artwork,
});

const ready = (overrides: Partial<Extract<Player, { status: "ready" }>> = {}): Player => ({
  status: "ready",
  app: "spotify",
  appName: "Spotify",
  source: "spotify",
  state: "playing",
  track: track(null),
  positionSec: 10,
  volume: 50,
  shuffling: false,
  repeat: "off",
  repeatModes: ["off", "all"],
  ...overrides,
});

/** A backend whose next answers the test queues; it repeats the last one. */
function fakeBackend(first: Player) {
  let current = first;
  const calls: { action: "state" | Control; preference: AppPreference; hint: string }[] = [];
  const pending: ((player: Player) => void)[] = [];
  let hold = false;
  const backend: Backend = {
    player(action, preference, hint) {
      calls.push({ action, preference, hint });
      if (hold && action === "state") return new Promise((resolve) => pending.push(resolve));
      return Promise.resolve(current);
    },
    localArtwork: vi.fn(async (key: string) => (key === "aa" ? "data:image/png;base64,AA" : null)),
  };
  return {
    backend,
    calls,
    set: (next: Player) => {
      current = next;
    },
    /** Holds state reads until `release`, to race a poll with a control. */
    holdReads: () => {
      hold = true;
    },
    release: (player: Player) => {
      hold = false;
      for (const resolve of pending.splice(0)) resolve(player);
    },
  };
}

function setup(first: Player, options: Partial<NowPlayingOptions> = {}) {
  const fake = fakeBackend(first);
  let settings: NowPlayingSettings = { app: "auto", artworkLookup: true };
  const nowPlaying = createNowPlaying({
    backend: fake.backend,
    settings: async () => settings,
    musicArtwork: async () => null,
    lookupArtwork: async () => "https://is1-ssl.mzstatic.com/cover/300x300bb.jpg",
    log: () => {},
    ...options,
  });
  const events: PlayerEvent[] = [];
  return {
    ...fake,
    nowPlaying,
    events,
    watch: () => nowPlaying.watch((event) => events.push(event)),
    setSettings: (next: NowPlayingSettings) => {
      settings = next;
    },
  };
}

describe("the Now Playing core", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("polls only while watched and pushes only changes", async () => {
    const t = setup(ready());
    const stop = t.watch();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.events).toEqual([{ type: "player", player: ready() }]);

    await vi.advanceTimersByTimeAsync(3000);
    expect(t.events).toHaveLength(1);
    t.set(ready({ positionSec: 11 }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.events.at(-1)).toEqual({ type: "player", player: ready({ positionSec: 11 }) });

    stop();
    const reads = t.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.calls.length).toBe(reads);
  });

  it("gives a second watcher the last state at once", async () => {
    const t = setup(ready());
    t.watch();
    await vi.advanceTimersByTimeAsync(0);
    const late: PlayerEvent[] = [];
    t.nowPlaying.watch((event) => late.push(event));
    expect(late).toEqual([{ type: "player", player: ready() }]);
  });

  it("pushes a control's result to every watcher", async () => {
    const t = setup(ready());
    t.watch();
    await vi.advanceTimersByTimeAsync(0);
    t.set(ready({ state: "paused" }));
    expect(await t.nowPlaying.control({ action: "pause" })).toEqual(ready({ state: "paused" }));
    expect(t.events.at(-1)).toEqual({ type: "player", player: ready({ state: "paused" }) });
  });

  it("drops a poll that started before a newer control", async () => {
    const t = setup(ready());
    t.watch();
    await vi.advanceTimersByTimeAsync(0);
    t.holdReads();
    await vi.advanceTimersByTimeAsync(1000);
    t.set(ready({ state: "paused" }));
    await t.nowPlaying.control({ action: "pause" });
    t.release(ready());
    await vi.advanceTimersByTimeAsync(0);
    expect(t.events.at(-1)).toEqual({ type: "player", player: ready({ state: "paused" }) });
  });

  it("reports a failed read to watchers", async () => {
    const t = setup(ready());
    t.backend.player = async () => {
      throw new Error("playerctl timed out");
    };
    t.watch();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.events).toEqual([{ type: "error", message: "playerctl timed out" }]);
  });

  it("passes the app setting and the last player used to the backend", async () => {
    const t = setup(ready({ source: "vlc", app: "other", appName: "VLC" }));
    t.setSettings({ app: "spotify", artworkLookup: true });
    await t.nowPlaying.control({ action: "next" });
    await t.nowPlaying.control({ action: "next" });
    expect(t.calls.map(({ preference, hint }) => [preference, hint])).toEqual([
      ["spotify", "spotify"],
      ["spotify", "vlc"],
    ]);
  });

  it("says it is unsupported with no backend", async () => {
    const nowPlaying = createNowPlaying({
      backend: null,
      settings: async () => ({ app: "auto", artworkLookup: true }),
      musicArtwork: async () => null,
      lookupArtwork: async () => null,
      log: () => {},
    });
    expect(await nowPlaying.control({ action: "play" })).toEqual({
      status: "unsupported",
      reason: UNSUPPORTED_REASON,
    });
  });
});

describe("artwork", () => {
  it("loads only keys the player reported", async () => {
    const t = setup(ready({ track: track({ kind: "local", key: "aa" }) }));
    expect(await t.nowPlaying.artwork("aa")).toBeNull();
    await t.nowPlaying.control({ action: "play" });
    expect(await t.nowPlaying.artwork("aa")).toBe("data:image/png;base64,AA");
    expect(await t.nowPlaying.artwork("bb")).toBeNull();
  });

  it("looks up a streamed Apple Music cover unless the setting is off", async () => {
    const lookup = vi.fn(async () => "https://is1-ssl.mzstatic.com/cover/300x300bb.jpg");
    const music = (key: string) =>
      ready({ app: "music", track: track({ kind: "music", key, embedded: false }) });
    const t = setup(music("a1"), { lookupArtwork: lookup });
    await t.nowPlaying.control({ action: "play" });
    expect(await t.nowPlaying.artwork("a1")).toBe(
      "https://is1-ssl.mzstatic.com/cover/300x300bb.jpg",
    );
    await t.nowPlaying.artwork("a1");
    expect(lookup).toHaveBeenCalledTimes(1);

    t.setSettings({ app: "auto", artworkLookup: false });
    t.set(music("b2"));
    await t.nowPlaying.control({ action: "next" });
    expect(await t.nowPlaying.artwork("b2")).toBeNull();
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("does not cache a failed lookup", async () => {
    const lookup = vi
      .fn<() => Promise<string | null>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce("https://is1-ssl.mzstatic.com/x/300x300bb.jpg");
    const log = vi.fn();
    const t = setup(
      ready({ app: "music", track: track({ kind: "music", key: "c3", embedded: false }) }),
      {
        lookupArtwork: lookup,
        log,
      },
    );
    await t.nowPlaying.control({ action: "play" });
    expect(await t.nowPlaying.artwork("c3")).toBeNull();
    expect(log).toHaveBeenCalledWith("Artwork lookup failed: offline");
    expect(await t.nowPlaying.artwork("c3")).toBe("https://is1-ssl.mzstatic.com/x/300x300bb.jpg");
  });
});
