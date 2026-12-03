import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { HOST_PLUGINS, packagedPlugins, pluginsFor } from "./host-plugins.mjs";
import {
  dependencyInputs,
  installedDependencies,
  fingerprint,
  readSetupState,
  sourceFiles,
  writeSetupState,
} from "./bundle-state.mjs";
import { repositoryRoot } from "./workspaces.mjs";

function piEntry(root) {
  const directory = join(root, "node_modules/@earendil-works/pi-coding-agent");
  const pkg = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.pi;
  if (typeof bin !== "string") throw new Error("Installed Pi has no pi executable");
  return realpathSync(resolve(directory, bin));
}

const rootDependencies = (root) => ({
  file: "npm",
  args: ["install", "--ignore-scripts"],
  cwd: root,
});

// `ci` installs exactly what the lockfile says and never writes it; `install` re-tags
// entries (dev to devOptional) and leaves a plugin's package-lock.json modified.
const pluginDependencies = (root, plugin) => ({
  file: "npm",
  args: ["ci", "--include=dev"],
  cwd: join(root, plugin.dir),
});

const piInstall = (root, node) => ({
  file: node,
  // Resolve after npm has installed the peer, using this checkout's Pi.
  args: () => [piEntry(root), "install", root],
  cwd: root,
});

const bbInstall = (root, plugin) => ({
  file: "bb",
  args: ["plugin", "install", join(root, plugin.dir), "--yes"],
  cwd: root,
});

/**
 * Every dependency in the repository: the root workspaces and each host plugin, which are
 * not ones. An inert plugin has no package to install.
 */
export function dependencyCommands(root = repositoryRoot, plugins = HOST_PLUGINS) {
  return [
    rootDependencies(root),
    ...packagedPlugins(plugins).map((plugin) => pluginDependencies(root, plugin)),
  ];
}

export function installCommands(
  target,
  root = repositoryRoot,
  node = process.execPath,
  plugins = HOST_PLUGINS,
) {
  if (!["pi", "bb"].includes(target)) throw new Error("Expected install target pi or bb");
  const commands = [rootDependencies(root), piInstall(root, node)];
  if (target === "bb")
    for (const plugin of pluginsFor("bb", plugins))
      commands.push(pluginDependencies(root, plugin), bbInstall(root, plugin));
  return commands;
}

function run(command, capture = false) {
  const args = typeof command.args === "function" ? command.args() : command.args;
  const result = spawnSync(command.file, args, {
    cwd: command.cwd,
    encoding: "utf8",
    stdio: capture ? ["inherit", "pipe", "inherit"] : "inherit",
  });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`${command.file} was terminated by ${result.signal}`);
  if (result.status !== 0) {
    if (result.stdout) process.stderr.write(result.stdout);
    throw new Error(`${command.file} exited with status ${result.status}`);
  }
  return result.stdout;
}

export function installBundle(target, root = repositoryRoot, plugins = HOST_PLUGINS) {
  for (const command of installCommands(target, root, process.execPath, plugins)) run(command);
}

export function installDependencies(root = repositoryRoot) {
  for (const command of dependencyCommands(root)) run(command);
}

function setupDependencies(root, state, workspaceDirs, report) {
  function installIfNeeded(command, localDirs) {
    const id = relative(root, command.cwd) || ".";
    const before = installedDependencies(command.cwd);
    const previous = state.dependencies[id];
    const inputs = () => dependencyInputs(command, root, localDirs);
    if (before && previous?.inputs === inputs() && previous.installed === before) return false;

    run(command);
    const installed = installedDependencies(command.cwd);
    state.dependencies[id] = { inputs: inputs(), installed };
    writeSetupState(root, state);
    // npm ci always reinstalls. The root's npm install may have done nothing.
    const changed = id !== "." || installed !== before;
    if (changed) report(`Installed ${id === "." ? "root" : id} dependencies.`);
    return changed;
  }

  const rootChanged = installIfNeeded(rootDependencies(root), workspaceDirs);
  for (const plugin of packagedPlugins()) {
    installIfNeeded(pluginDependencies(root, plugin), reachedPackages(plugin));
  }
  return rootChanged;
}

const reachedPackages = (plugin) => plugin.reaches.map((name) => `packages/${name}`);

async function setupPi(root, state, manifest, rootDependenciesChanged, report) {
  const { getAgentDir, SettingsManager } = await import("@earendil-works/pi-coding-agent");
  const agentDir = getAgentDir();
  const packages = () =>
    JSON.stringify(SettingsManager.create(root, agentDir).getGlobalSettings().packages ?? []);
  const before = packages();
  // Pi's package manager already treats an identical local registration as a no-op.
  run(piInstall(root, process.execPath), true);
  const registrationChanged = packages() !== before;
  if (registrationChanged) report("Registered this checkout with Pi.");

  const runtimeDirs = manifest.workspaces.filter(
    (dir) =>
      dir.startsWith("extensions/") || Object.values(manifest.dependencies).includes(`file:${dir}`),
  );
  const paths = [
    "skills",
    ...runtimeDirs.flatMap((dir) =>
      ["package.json", "src", "agents", "skills"].map((path) => join(dir, path)),
    ),
  ];
  const files = paths.flatMap((path) => sourceFiles(root, path));
  const source = fingerprint(root, files, [manifest.pi]);
  const dependencies = state.dependencies["."].installed;
  const previous = state.pi[agentDir];
  const sourceChanged = previous?.source !== source;
  const dependenciesChanged = previous?.dependencies !== dependencies;
  if (previous && sourceChanged) report("Pi bundle files changed since the last setup.");
  if (previous && dependenciesChanged && !rootDependenciesChanged)
    report("Pi dependencies changed since the last setup.");
  if (sourceChanged || dependenciesChanged) {
    state.pi[agentDir] = { source, dependencies };
    writeSetupState(root, state);
  }
  return registrationChanged || rootDependenciesChanged || sourceChanged || dependenciesChanged;
}

function setupBb(root, state, report) {
  const { plugins } = JSON.parse(
    run({ file: "bb", args: ["plugin", "list", "--json"], cwd: root }, true),
  );
  for (const plugin of pluginsFor("bb")) {
    const directory = realpathSync(join(root, plugin.dir));
    const current = plugins.find((item) => item.rootDir === directory);
    const files = [plugin.dir, ...reachedPackages(plugin)].flatMap((path) =>
      sourceFiles(root, path),
    );
    const inputs = fingerprint(root, files, [state.dependencies[plugin.dir].installed]);
    const artifacts = () => sourceFiles(root, join(plugin.dir, "dist"));
    const builtFiles = artifacts();
    const previous = state.bb[plugin.dir];
    if (
      ["running", "disabled"].includes(current?.status) &&
      previous?.inputs === inputs &&
      previous.app === current.app?.bundle?.hash &&
      builtFiles.length &&
      previous.build === fingerprint(root, builtFiles)
    )
      continue;

    const command = bbInstall(root, plugin);
    const { plugin: installed } = JSON.parse(
      run({ ...command, args: [...command.args, "--json"] }, true),
    );
    state.bb[plugin.dir] = {
      inputs,
      build: fingerprint(root, artifacts()),
      app: installed.app?.bundle?.hash,
    };
    writeSetupState(root, state);
    report(`Built and installed ${installed.id} for bb.`);
    if (plugin.reaches.includes("pi-surface"))
      console.log("  Restart an open bb Pi thread to pick up the plugin changes.");
  }
}

async function setupBundle(root) {
  const lock = join(root, ".pi", "bundle-setup.lock");
  mkdirSync(join(root, ".pi"), { recursive: true });
  try {
    mkdirSync(lock);
  } catch (error) {
    if (error.code === "EEXIST") throw new Error(`Setup is locked at ${lock}.`);
    throw error;
  }

  let reload;
  let changed = false;
  const report = (message) => {
    changed = true;
    console.log(`- ${message}`);
  };
  try {
    const state = readSetupState(root);
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const rootDependenciesChanged = setupDependencies(root, state, manifest.workspaces, report);
    reload = await setupPi(root, state, manifest, rootDependenciesChanged, report);
    setupBb(root, state, report);
    if (!changed) console.log("No installation changes.");
  } finally {
    rmSync(lock, { recursive: true, force: true });
    if (reload !== undefined) {
      console.log(
        reload
          ? "Run /reload in open Pi sessions to pick up this checkout."
          : "No /reload needed for this run.",
      );
    }
  }
}

export async function main(argv) {
  const [action, ...args] = argv;
  if (action === "setup") {
    if (args.length) throw new Error("setup takes no arguments");
    await setupBundle(realpathSync(repositoryRoot));
    return;
  }
  if (action === "deps") {
    if (args.length) throw new Error("deps takes no arguments");
    installDependencies();
    console.log("Installed the dependencies of the root workspaces and the host plugins.");
    return;
  }
  if (action === "setup:pi" || action === "setup:bb") {
    if (args.length) throw new Error(`${action} takes no arguments`);
    installBundle(action.slice(6));
    console.log("Installed this checkout. Reload Pi or restart its bb thread to pick up changes.");
    return;
  }
  throw new Error(`Unknown command: ${action}; expected setup, deps, setup:pi or setup:bb`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`bundle: ${error.message}`);
    process.exitCode = 1;
  }
}
