/**
 * Shared helpers for the Work step 1 spike scripts. Each script starts (or reuses) a private
 * paseo-screenshot harness on Paseo 0.20.3, installs the throwaway `plugin/` and connects an
 * SDK client loaded from the harness's own Paseo install.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const root = resolve(here, "../..");
export const PASEO_VERSION = process.env.SPIKE_PASEO_VERSION ?? "0.20.3";
export const PORT = process.env.SPIKE_PORT ?? "38792";
export const WORK = resolve(process.env.PI_PASEO_HARNESS ?? join(tmpdir(), "pi-paseo-work-spike"));
const harnessScript = join(root, ".agents/skills/paseo-screenshot/scripts/paseo-harness.mjs");

export function harness(...args) {
  return execFileSync(process.execPath, [harnessScript, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, PI_PASEO_HARNESS: WORK },
    stdio: ["ignore", "pipe", "inherit"],
  });
}

/** Starts the harness on the pinned version with the spike plugin installed (or reloaded). */
export function up() {
  harness("up", "--port", PORT, "--paseo-version", PASEO_VERSION, "--plugin", join(here, "plugin"));
  return { work: WORK, repo: realpathSync(join(WORK, "demo-repo")) };
}

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function until(what, check, timeout = 30_000, every = 100) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(every);
  }
}

/** A DaemonClient and PaseoApi from the harness's Paseo install. */
export async function connect(name = "spike") {
  const sdk = join(WORK, "paseo/node_modules/@getpaseo/client/dist");
  const { createHostClient } = await import(pathToFileURL(join(sdk, "node/index.js")).href);
  const { createPaseoApi } = await import(pathToFileURL(join(sdk, "index.js")).href);
  const connection = `tcp://127.0.0.1:${PORT}`;
  const client = createHostClient(connection, {
    clientId: `${name}-${randomUUID()}`,
    clientType: "cli",
    reconnect: { enabled: false },
  });
  await client.connect();
  const info = client.getLastServerInfoMessage();
  return { client, api: createPaseoApi(client), serverInfo: info };
}

/** Creates an agent on the spike provider in the demo repository and waits for its first turn. */
export async function spikeAgent(api, repo, { title, prompt = "hello", metadata } = {}) {
  const workspace = await api.workspaces.open(repo);
  const handle = await api.workspaces.ref(workspace.id).agents.create({
    config: { provider: "spike-asker/spike" },
    title,
    prompt,
    ...(metadata ? { metadata } : {}),
  });
  await handle.waitForFinish(30_000);
  return { handle, workspaceId: workspace.id };
}

export const pluginRpc = (client, method, input) =>
  client.invokePluginRpc("work-spike", method, input);

export const bytesOf = (value) => Buffer.byteLength(JSON.stringify(value), "utf8");
