import { describe, expect, it } from "vitest";
import type { Track } from "../shared/player-schema.ts";
import { lookupArtwork } from "./itunes.ts";

const track: Track = {
  id: "1",
  name: "Harbor Lights",
  artist: "The Long Weekends",
  album: "Low Tide",
  durationSec: 200,
  artwork: { kind: "music", key: "1", embedded: false },
};

const reply = (results: object[]) => {
  const urls: string[] = [];
  const fetcher = async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify({ results }));
  };
  return { urls, fetcher };
};

const art = (name: string) => `https://is1-ssl.mzstatic.com/image/${name}/100x100bb.jpg`;

describe("lookupArtwork", () => {
  it("sends only the artist and title, and picks the exact track", async () => {
    const { urls, fetcher } = reply([
      {
        artistName: "The Long Weekends",
        trackName: "Other",
        collectionName: "Low Tide",
        artworkUrl100: art("album"),
      },
      {
        artistName: "The Long Weekends",
        trackName: "Harbor Lights",
        collectionName: "Low Tide",
        artworkUrl100: art("exact"),
      },
    ]);
    expect(await lookupArtwork(track, fetcher)).toBe(
      "https://is1-ssl.mzstatic.com/image/exact/300x300bb.jpg",
    );
    expect(urls).toEqual([
      "https://itunes.apple.com/search?media=music&entity=song&limit=10&term=The%20Long%20Weekends%20Harbor%20Lights",
    ]);
  });

  it("falls back to the same album by the same artist", async () => {
    const { fetcher } = reply([
      {
        artistName: "the long weekends",
        trackName: "Other",
        collectionName: "Low Tide",
        artworkUrl100: art("album"),
      },
    ]);
    expect(await lookupArtwork(track, fetcher)).toBe(
      "https://is1-ssl.mzstatic.com/image/album/300x300bb.jpg",
    );
  });

  it("accepts no other artist and no other host", async () => {
    expect(
      await lookupArtwork(
        track,
        reply([{ artistName: "Someone Else", trackName: "Harbor Lights", artworkUrl100: art("x") }])
          .fetcher,
      ),
    ).toBeNull();
    expect(
      await lookupArtwork(
        track,
        reply([
          {
            artistName: "The Long Weekends",
            trackName: "Harbor Lights",
            artworkUrl100: "https://example.com/100x100bb.jpg",
          },
        ]).fetcher,
      ),
    ).toBeNull();
  });
});
