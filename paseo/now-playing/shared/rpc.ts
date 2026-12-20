// The contracts between the Now Playing panel and the plugin's daemon process.
import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { appPreferenceSchema, controlSchema, playerSchema } from "./player-schema.ts";

/** Which player to control, and whether streamed Apple Music tracks may look up their cover. */
export const nowPlayingSettings = defineSettings({
  id: "now-playing",
  scope: "host",
  version: 1,
  schema: z.object({
    app: appPreferenceSchema.default("auto"),
    artworkLookup: z.boolean().default(true),
  }),
});
export type NowPlayingSettings = z.infer<typeof nowPlayingSettings.schema>;
export const DEFAULT_SETTINGS: NowPlayingSettings = { app: "auto", artworkLookup: true };

/** What the watch pushes: the player as the server last read it, or why it could not read it. */
export const playerEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("player"), player: playerSchema }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);
export type PlayerEvent = z.infer<typeof playerEventSchema>;

/** The player, pushed on every change while a panel is open. */
export const playerWatch = defineSubscription({
  name: "now-playing.player.watch",
  input: z.object({}),
  event: playerEventSchema,
});

/** Sends a control and answers with the player afterwards; every open panel gets it too. */
export const playerControl = defineRpc({
  name: "now-playing.player.control",
  input: controlSchema,
  output: playerSchema,
});

/** The image for an artwork key the player reported, as a data or web URL. */
export const playerArtwork = defineRpc({
  name: "now-playing.player.artwork",
  input: z.object({ key: z.string().regex(/^[0-9A-Fa-f]{1,32}$/) }),
  output: z.object({ url: z.string().nullable() }),
});
