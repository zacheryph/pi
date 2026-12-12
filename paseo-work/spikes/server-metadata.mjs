#!/usr/bin/env node
/**
 * Spike (c): how a plugin's SERVER code writes an agent's metadata outside an RPC handler.
 *
 *   node paseo-work/spikes/server-metadata.mjs [--burst 20] [--restart] [--out <dir>]
 *
 * The spike plugin (plugin/index.server.ts) tries every route; this script creates agents and
 * reads back what landed:
 *   - `agent.create.before` returning `metadata` (stored at creation);
 *   - `agent.create.after`'s `context.paseo` used 2 s after the hook returned;
 *   - the provider, which has no `paseo` of its own, borrowing the `paseo` that
 *     `agent.open.before` handed the plugin just before Paseo sent `session.open`
 *     (the agent id comes from `config.env.PASEO_AGENT_ID`);
 *   - the provider writing `pi.attention` 1 s after a turn ("meta"), from a timer;
 *   - a background loop (`spike.burst`) of one write a second through the captured `paseo`;
 *   - after `paseo plugin reload work-spike`: nothing captured until a hook runs again.
 * With `--restart` it also stops and restarts the daemon and checks the keys survived.
 * Writes `server-metadata.json` to `--out`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { WORK, connect, harness, pluginRpc, sleep, spikeAgent, until, up } from "./lib.mjs";

const { values } = parseArgs({
  options: {
    burst: { type: "string", default: "20" },
    restart: { type: "boolean", default: false },
    out: { type: "string", default: join(WORK, "spike-out") },
  },
});
const out = resolve(values.out);
mkdirSync(out, { recursive: true });
const report = {};

let { repo } = up();
let { client, api, serverInfo } = await connect("server-metadata");
report.paseoVersion = serverInfo?.version;
const metadataOf = async (agentId) =>
  (await api.agents.ref(agentId).refresh())?.agent.metadata ?? null;
const writesIn = (state) =>
  state.log
    .filter((e) => e.kind === "write" && e.agentId === agentId)
    .map(({ route, ok, error, ms }) => ({ route, ok, error, ms }));

// 1. Creation, open and create.after routes.
const { handle } = await spikeAgent(api, repo, { title: "Server metadata" });
const agentId = handle.id;
await sleep(2500);
report.afterCreate = await metadataOf(agentId);

// 2. The provider writes from a timer after a turn.
await handle.run("write some meta");
await until(
  "pi.attention from the provider",
  async () => (await metadataOf(agentId))?.["pi.attention"],
);
report.afterProviderTurn = (await metadataOf(agentId))["pi.attention"];

// 3. A background loop through the captured hook paseo.
const count = Number(values.burst);
report.burstStart = await pluginRpc(client, "spike.burst", {
  agentId,
  count,
  intervalMs: 1000,
  bytes: 2048,
});
await until(
  "the burst to finish",
  async () => (await pluginRpc(client, "spike.state", {})).log.find((e) => e.kind === "burst-done"),
  (count + 10) * 1000,
  500,
);
let state = await pluginRpc(client, "spike.state", {});
report.burstDone = state.log.find((e) => e.kind === "burst-done");
report.burstSeq = (await metadataOf(agentId))["work-spike.burst"]?.seq;
report.hookPaseoFrom = state.hookPaseoFrom;
report.writes = writesIn(state).filter((w) => !w.route.startsWith("burst"));
report.paseoIdentityChanges = state.log.filter((e) => e.kind === "paseo-identity-changed").length;

// 4. After a plugin reload the process starts empty: nothing is captured until a hook runs.
harness("reload", "work-spike");
await until("the plugin to answer again", async () =>
  pluginRpc(client, "spike.state", {}).catch(() => null),
);
await pluginRpc(client, "spike.burst", { agentId, count: 1, intervalMs: 0, bytes: 64 });
await sleep(500);
state = await pluginRpc(client, "spike.state", {});
report.afterReloadBeforeAnyHook = writesIn(state);
// Opening the agent again (a prompt reopens the session the reload closed) runs agent.open.before.
await handle.run("hello again").catch((error) => ({ error: String(error) }));
await pluginRpc(client, "spike.burst", { agentId, count: 1, intervalMs: 0, bytes: 64 });
await sleep(500);
state = await pluginRpc(client, "spike.state", {});
report.afterReloadAndReopen = { hookPaseoFrom: state.hookPaseoFrom, writes: writesIn(state) };

// 5. Optional: the keys survive a daemon restart.
if (values.restart) {
  harness("paseo", "daemon", "stop");
  ({ repo } = up());
  ({ client, api } = await connect("after-restart"));
  report.afterDaemonRestart = Object.keys((await metadataOf(agentId)) ?? {});
}

console.log(JSON.stringify(report, null, 2));
writeFileSync(join(out, "server-metadata.json"), JSON.stringify(report, null, 2));
console.log(`wrote ${join(out, "server-metadata.json")}`);
process.exit(0);
