import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Player } from "../../shared/player-schema.ts";
import { createLinuxBackend } from "./linux.ts";
import { fakePlayerctl, type FakePlayer } from "./test/fake-playerctl.ts";

const spotify: FakePlayer = {
  name: "spotify",
  status: "Playing",
  volume: 0.64,
  shuffle: false,
  loop: "Playlist",
  positionUs: 65_000_000,
  tracks: [
    {
      trackid: "spotify:track:1",
      title: "Harbor Lights",
      artist: "The Long Weekends",
      album: "Low Tide",
      lengthUs: 200_000_000,
      artUrl: "https://open.spotify.com/image/abc",
    },
    {
      trackid: "spotify:track:2",
      title: "Second Song",
      artist: "The Long Weekends",
      album: "Low Tide",
      lengthUs: 180_000_000,
    },
  ],
};
const vlc: FakePlayer = {
  name: "vlc",
  status: "Paused",
  volume: 1,
  tracks: [{ trackid: "/vlc/1", title: "Lecture", artist: "", album: "", lengthUs: 1e9 }],
};

const ready = (player: Player) => {
  if (player.status !== "ready") throw new Error(`expected a ready player, got ${player.status}`);
  return player;
};

describe("the Linux backend", () => {
  const saved = { path: process.env.PATH, state: process.env.FAKE_PLAYERCTL_STATE };
  let fake: ReturnType<typeof fakePlayerctl> | undefined;
  const use = (players: FakePlayer[]) => {
    fake?.cleanup();
    fake = fakePlayerctl(players);
    process.env.PATH = `${fake.bin}:/usr/bin:/bin`;
    process.env.FAKE_PLAYERCTL_STATE = fake.stateFile;
  };

  beforeEach(() => use([vlc, spotify]));
  afterEach(() => {
    process.env.PATH = saved.path;
    if (saved.state === undefined) delete process.env.FAKE_PLAYERCTL_STATE;
    else process.env.FAKE_PLAYERCTL_STATE = saved.state;
    fake?.cleanup();
    fake = undefined;
  });

  it("reads the playing player before a paused one", async () => {
    const player = ready(await createLinuxBackend().player("state", "auto", "vlc"));
    expect(player).toMatchObject({
      app: "spotify",
      appName: "Spotify",
      source: "spotify",
      state: "playing",
      positionSec: 65,
      volume: 64,
      shuffling: false,
      repeat: "all",
      repeatModes: ["off", "all", "one"],
      track: {
        name: "Harbor Lights",
        artist: "The Long Weekends",
        album: "Low Tide",
        durationSec: 200,
        // Older Spotify clients report a page URL; the image lives on i.scdn.co.
        artwork: { kind: "url", url: "https://i.scdn.co/image/abc" },
      },
    });
  });

  it("sends controls to the player it picked and reads the result", async () => {
    const backend = createLinuxBackend();
    expect(ready(await backend.player({ action: "toggle" }, "auto", "")).state).toBe("paused");
    expect(
      ready(await backend.player({ action: "volume", volume: 30 }, "auto", "spotify")).volume,
    ).toBe(30);
    expect(ready(await backend.player({ action: "next" }, "auto", "spotify")).track?.name).toBe(
      "Second Song",
    );
    expect(
      ready(await backend.player({ action: "repeat", mode: "one" }, "auto", "spotify")).repeat,
    ).toBe("one");
    expect(fake!.players()[1]).toMatchObject({
      status: "Paused",
      volume: 0.3,
      index: 1,
      loop: "Track",
    });
  }, 20_000);

  it("offers only repeat off for a player with no loop status", async () => {
    use([vlc]);
    const paused = ready(await createLinuxBackend().player("state", "auto", ""));
    expect(paused).toMatchObject({
      appName: "VLC",
      state: "paused",
      repeat: "off",
      repeatModes: ["off"],
    });
  });

  it("serves a local art file once the player reported it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "now-playing-art-"));
    try {
      const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
      writeFileSync(join(dir, "cover.png"), png);
      const art = pathToFileURL(join(dir, "cover.png")).href;
      use([{ ...vlc, status: "Playing", tracks: [{ ...vlc.tracks![0]!, artUrl: art }] }]);
      const backend = createLinuxBackend();
      const player = ready(await backend.player("state", "auto", ""));
      const artwork = player.track?.artwork;
      if (artwork?.kind !== "local") throw new Error("expected local artwork");
      expect(await backend.localArtwork(artwork.key, player.track!)).toBe(
        `data:image/png;base64,${png.toString("base64")}`,
      );
      expect(await backend.localArtwork("0123", player.track!)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("says nothing is running when no player is open", async () => {
    use([]);
    expect(await createLinuxBackend().player("state", "auto", "")).toEqual({
      status: "not-running",
      launchApp: null,
    });
    expect(await createLinuxBackend().player("state", "music", "")).toEqual({
      status: "not-installed",
      app: "music",
    });
  });

  it("explains that playerctl is missing", async () => {
    process.env.PATH = `${fake!.dir}:/usr/bin:/bin`;
    const player = await createLinuxBackend().player("state", "auto", "");
    expect(player).toMatchObject({ status: "unsupported" });
    expect(player.status === "unsupported" && player.reason).toMatch(
      /playerctl on the Paseo server/,
    );
  });
});
