/**
 * The ticket filter this client last chose (Current sprint, Next sprint or All mine). A device
 * setting: it is kept on the client, not shared by the host, and only the client reads it (the
 * daemon refuses a device setting registered by a plugin's server).
 */
import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

import { SPRINT_SCOPES, type SprintScope } from "./jira.ts";

export const DEFAULT_FILTER: SprintScope = "current";

export const ticketView = defineSettings({
  id: "ticket-view",
  scope: "device",
  version: 1,
  // A bad stored value falls back to the default, and the next save repairs it: the host would
  // report the setting as invalid for good otherwise.
  schema: z
    .object({ filter: z.enum(SPRINT_SCOPES).default(DEFAULT_FILTER).catch(DEFAULT_FILTER) })
    .catch({ filter: DEFAULT_FILTER }),
});
