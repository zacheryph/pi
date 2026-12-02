import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createPersonalPiProvider } from "./server/provider.js";

export default function contribute(server: PluginServerContext) {
  server.registerProvider(createPersonalPiProvider());
  return () => {};
}
