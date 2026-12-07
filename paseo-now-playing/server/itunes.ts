// Covers for streamed Apple Music tracks, which share no artwork with scripting.
import { z } from "zod";
import type { Track } from "../shared/player-schema.ts";

const itunesSchema = z.object({
  results: z.array(
    z.object({
      artistName: z.string().optional(),
      trackName: z.string().optional(),
      collectionName: z.string().optional(),
      artworkUrl100: z.string().optional(),
    }),
  ),
});

type Fetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

/**
 * Finds a streamed track's cover with Apple's public iTunes Search API. It
 * sends only the artist and title, and accepts only a result by the same
 * artist, so a wrong guess shows the music note instead of another cover.
 */
export async function lookupArtwork(
  track: Track,
  fetcher: Fetch = (url, init) => fetch(url, init),
): Promise<string | null> {
  const normalize = (text = "") => text.trim().toLowerCase();
  // Encode spaces as %20: the API returns no results for "+" in some terms.
  const term = encodeURIComponent(`${track.artist} ${track.name}`);
  const response = await fetcher(
    `https://itunes.apple.com/search?media=music&entity=song&limit=10&term=${term}`,
    { signal: AbortSignal.timeout(8_000) },
  );
  if (!response.ok) return null;
  const { results } = itunesSchema.parse(await response.json());
  const byArtist = results.filter(
    (result) =>
      normalize(result.artistName) === normalize(track.artist) &&
      result.artworkUrl100 !== undefined,
  );
  const best =
    byArtist.find(
      (result) =>
        normalize(result.trackName) === normalize(track.name) &&
        normalize(result.collectionName) === normalize(track.album),
    ) ??
    byArtist.find((result) => normalize(result.trackName) === normalize(track.name)) ??
    byArtist.find((result) => normalize(result.collectionName) === normalize(track.album));
  if (best?.artworkUrl100 === undefined) return null;
  const url = new URL(best.artworkUrl100);
  if (url.protocol !== "https:" || !url.hostname.endsWith(".mzstatic.com")) {
    return null;
  }
  return url.href.replace(/\/100x100bb\./, "/300x300bb.");
}
