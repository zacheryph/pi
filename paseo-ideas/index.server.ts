import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createLaunchCoordinator, paseoLaunchHost, serveIdeasLaunch } from "./server/launch.ts";
import { serveIdeasOperations } from "./server/operations.ts";
import { openIdeasRepository } from "./server/repository.ts";

export default function contribute(server: PluginServerContext) {
  const ready = openIdeasRepository();
  const launches = createLaunchCoordinator(ready);
  const stopOperations = serveIdeasOperations(server, ready, {
    prepare: (paseo) => launches.prepare(paseoLaunchHost(paseo)),
    refreshIdea: (paseo, id) => launches.refresh(paseoLaunchHost(paseo), id),
  });
  const stopLaunches = serveIdeasLaunch(server, launches);
  return async () => {
    stopOperations();
    stopLaunches();
    await launches.close();
    const repository = await ready.catch(() => null);
    await repository?.close();
  };
}
