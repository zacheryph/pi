/**
 * The pull request states this client last chose to list (Draft, Open, Merged). A device
 * setting like the ticket filter: kept on the client, not shared by the host, and only the
 * client reads it. Several states can be on at once, so it is a set, not one choice.
 */
import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

import { PR_STATES, type PrState } from "./rows.ts";

/** What the section lists until a state is turned on: merged pull requests stay out of the way. */
export const DEFAULT_PR_STATES: readonly PrState[] = ["draft", "open"];

export const prView = defineSettings({
  id: "pr-view",
  scope: "device",
  version: 1,
  // A bad stored value falls back to the default, and the next save repairs it: the host would
  // report the setting as invalid for good otherwise.
  schema: z
    .object({
      states: z
        .array(z.enum(PR_STATES))
        .default([...DEFAULT_PR_STATES])
        .catch([...DEFAULT_PR_STATES]),
    })
    .catch({ states: [...DEFAULT_PR_STATES] }),
});
