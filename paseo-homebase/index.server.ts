import type { PluginServerContext } from "@getpaseo/plugin/server";

import { withDaemon } from "./server/daemon.ts";
import { serve } from "./server/serve.ts";

export default function contribute(server: PluginServerContext) {
  return serve(server, withDaemon);
}
