import type { PluginServerContext } from "@getpaseo/plugin/server";
import { serveIdeasOperations } from "./server/operations.ts";
import { openIdeasRepository } from "./server/repository.ts";

export default function contribute(server: PluginServerContext) {
  const ready = openIdeasRepository();
  const stop = serveIdeasOperations(server, ready);
  return async () => {
    stop();
    const repository = await ready.catch(() => null);
    await repository?.close();
  };
}
