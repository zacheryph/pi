// `npm run sync`: bring a checkout that Pi and Paseo load up to date, unattended.
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { repositoryRoot } from "./workspaces.mjs";

/** Reloading it closes every Personal Pi session, so that is left to the user. */
const MANUAL_RELOAD = new Set(["paseo/pi-provider"]);

const statePath = (root) => join(root, "node_modules", ".pi-sync.json");

function run(root, file, args, capture = false) {
  const result = spawnSync(file, args, {
    cwd: root,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : ["ignore", "inherit", "inherit"],
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${file} ${args.join(" ")} failed (${result.signal ?? result.status})`);
  }
  return result.stdout?.trim();
}

const git = (root, ...args) => run(root, "git", args, true);

function pull(root) {
  const branch = git(root, "rev-parse", "--abbrev-ref", "HEAD");
  if (branch !== "main") throw new Error(`Checkout is on ${branch}, not main; nothing done.`);
  if (git(root, "status", "--porcelain", "--untracked-files=no")) {
    throw new Error("Checkout has uncommitted changes; nothing done.");
  }
  run(root, "git", ["pull", "--ff-only", "origin", "main"]);
}

/** The commit of the last sync that reloaded everything it had to. */
function syncedCommit(root) {
  try {
    return JSON.parse(readFileSync(statePath(root), "utf8")).commit;
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
}

/** A test for whether a plugin's code changed since `commit`; unknown counts as changed. */
function changedSince(root, commit) {
  const diff =
    commit &&
    spawnSync("git", ["diff", "--name-only", commit, "HEAD"], { cwd: root, encoding: "utf8" });
  if (!diff || diff.status !== 0) return () => true;
  const files = diff.stdout.split("\n").filter((path) => path && !path.endsWith(".md"));
  return (plugin) => {
    const inputs = [plugin.dir, ...plugin.reaches.map((name) => `packages/${name}`)];
    return files.some((path) => inputs.some((dir) => path.startsWith(`${dir}/`)));
  };
}

const paseoPlugins = (root) =>
  JSON.parse(run(root, "paseo", ["plugin", "ls", "--json"], true)).filter(
    (plugin) => plugin.enabled,
  );

async function reloadPlugins(root) {
  // Imported after the pull, so a plugin the pull added is known.
  const { HOST_PLUGINS } = await import("./host-plugins.mjs");
  const changed = changedSince(root, syncedCommit(root));
  for (const installed of paseoPlugins(root)) {
    const plugin = HOST_PLUGINS.find(({ dir }) => join(root, dir) === installed.path);
    if (!plugin || !changed(plugin)) continue;
    if (MANUAL_RELOAD.has(plugin.dir)) {
      console.log(
        `Not reloading ${installed.id}, which would stop its sessions. It has changes: ` +
          `run \`paseo plugin reload ${installed.id}\` when its agents are idle.`,
      );
      continue;
    }
    run(root, "paseo", ["plugin", "reload", installed.id]);
  }
  writeFileSync(statePath(root), JSON.stringify({ commit: git(root, "rev-parse", "HEAD") }));
}

async function checkPlugins(root, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let unhealthy;
  for (;;) {
    unhealthy = paseoPlugins(root).filter((plugin) => plugin.status !== "running");
    const settling = unhealthy.some((plugin) => ["loading", "starting"].includes(plugin.status));
    if (!settling || Date.now() >= deadline) break;
    await delay(500);
  }
  if (!unhealthy.length) return;
  const list = unhealthy.map(
    (plugin) => `${plugin.id} is ${plugin.status}${plugin.error ? `: ${plugin.error}` : ""}`,
  );
  throw new Error(`Paseo plugins not running: ${list.join("; ")}`);
}

export async function sync(root = repositoryRoot, { timeoutMs = 60_000 } = {}) {
  pull(root);
  // Each in a new process, so they run the code just pulled.
  run(root, "npm", ["run", "setup"]);
  await reloadPlugins(root);
  run(root, "npm", ["run", "verify:bundle"]);
  await checkPlugins(root, timeoutMs);
  console.log(`Synced to ${git(root, "log", "-1", "--format=%h %s")}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await sync(realpathSync(repositoryRoot));
  } catch (error) {
    console.error(`sync: ${error.message}`);
    process.exitCode = 1;
  }
}
