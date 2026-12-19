import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const SORTS = ["attention", "age"] as const;
export type Sort = (typeof SORTS)[number];

export const DEFAULT_HOMEBASE = "~/homebase";

/** Kept by the host, so every client shows the same order and the same Homebase. */
export const homebaseSettings = defineSettings({
  id: "homebase",
  scope: "host",
  version: 1,
  schema: z.object({
    sort: z.enum(SORTS).default("attention"),
    /** The Homebase directory on this host: absolute, or under `~/`. */
    homebase: z.string().trim().min(1).max(1_000).default(DEFAULT_HOMEBASE),
    /** Whether archiving a workspace removes its merged, clean worktrees. */
    cleanUp: z.boolean().default(true),
  }),
});
