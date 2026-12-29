#!/usr/bin/env node
/**
 * Runs a private Paseo daemon whose Pi plays a scripted model with this
 * repository's bundle, so agents can be created, driven and captured in
 * Paseo's web UI with real Pi sessions and no API key.
 *
 *   paseo-harness.mjs up [--plugin <dir>]… [--idle-seconds <n>]
 *   paseo-harness.mjs agent --prompt <text> [--scenario <ts>] [--title <t>] [--provider <id>]
 *   paseo-harness.mjs run --prompt <text> [--scenario <ts>] [--provider <id>] --out <png> [-- <paseo-shot options>]
 *   paseo-harness.mjs plugin <dir>                install (or re-install) a plugin
 *   paseo-harness.mjs reload <id>                 reload an installed plugin
 *   paseo-harness.mjs paseo <args…>               run the Paseo CLI against it
 *   paseo-harness.mjs env                         print the shell exports
 *   paseo-harness.mjs down [--clean]              stop the daemon (and delete the state)
 *
 * Everything lives in one work directory (default $TMPDIR/pi-paseo-harness):
 * the pinned @getpaseo/cli install, the daemon's home (PASEO_HOME), a
 * throwaway Pi agent directory and a demo Git repository. Your own ~/.paseo,
 * Pi settings and sessions are never read. Pi runs under `env -i` with only
 * PATH, HOME, locale and Paseo's own variables, so no API key reaches it, and
 * the scenario is loaded only through the wrapper this script writes
 * (PI_SCRIPTED_MODEL=1).
 *
 * Paseo's idle period is hard-coded at 60 minutes in @getpaseo/server; `up`
 * patches the installed copy to `--idle-seconds` (and restarts a running
 * daemon whose period changed). Paseo's own repository is never touched.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");
export const PASEO_VERSION = "0.23.0";
export const MODEL = "pi-scripted/scripted-model";
/** Paseo's own idle period, in seconds, before the harness patches it. */
export const DEFAULT_IDLE_SECONDS = 3600;
export const DEFAULT_PORT = 38770;
const IDLE_CLEANUP =
  "node_modules/@getpaseo/server/dist/server/server/agent/idle-runtime-cleanup/index.js";
/** Built-in providers other than Pi, switched off so the daemon never probes your own CLIs. */
const OTHER_PROVIDERS = ["claude", "codex", "copilot", "opencode", "omp", "antigravity", "muse"];
/**
 * Providers that start Pi: Paseo's built-in one and this repository's paseo/pi-provider plugin. Each
 * runs the harness's wrapper. An entry for a plugin that is not installed does nothing.
 */
export const PI_PROVIDERS = ["pi", "personal-pi"];
const COMMANDS = ["up", "agent", "run", "plugin", "reload", "paseo", "env", "down"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Parses the command line. `paseo` passes everything after it to the CLI
 * untouched; `run` passes everything after `--` to paseo-shot.mjs.
 * Throws an Error with a usage message when the arguments are wrong.
 */
export function parseHarnessArgs(argv, env = process.env) {
  const [command, ...rest] = argv;
  if (!COMMANDS.includes(command ?? "")) {
    throw new Error(
      `usage: paseo-harness.mjs ${COMMANDS.join(" | ")}${command ? ` (unknown command: ${command})` : ""}`,
    );
  }
  if (command === "paseo") {
    return { command, values: defaults(env), positionals: [], passthrough: rest };
  }
  const split = rest.indexOf("--");
  const own = split === -1 ? rest : rest.slice(0, split);
  const passthrough = split === -1 ? [] : rest.slice(split + 1);
  if (passthrough.length && command !== "run") {
    throw new Error(`Only run passes options after --, to paseo-shot.mjs.`);
  }
  const { values, positionals } = parseArgs({
    args: own,
    allowPositionals: true,
    options: {
      work: { type: "string" },
      port: { type: "string" },
      "paseo-version": { type: "string" },
      "idle-seconds": { type: "string" },
      plugin: { type: "string", multiple: true },
      scenario: { type: "string" },
      prompt: { type: "string" },
      title: { type: "string" },
      provider: { type: "string" },
      out: { type: "string" },
      timeout: { type: "string" },
      clean: { type: "boolean" },
    },
  });
  const parsed = { ...defaults(env), ...stripUndefined(values) };
  parsed.port = positiveInteger("--port", parsed.port);
  parsed.timeout = positiveInteger("--timeout", parsed.timeout);
  if (parsed["idle-seconds"] !== undefined) {
    parsed["idle-seconds"] = positiveInteger("--idle-seconds", parsed["idle-seconds"]);
  }
  parsed.plugin = (parsed.plugin ?? []).map((dir) => resolve(dir));
  if (parsed.scenario) parsed.scenario = resolve(parsed.scenario);
  if ((command === "agent" || command === "run") && !parsed.prompt) {
    throw new Error(`${command} needs --prompt <text>`);
  }
  if (command === "run" && !parsed.out) throw new Error("run needs --out <file.png>");
  if (command === "plugin" && positionals.length !== 1) {
    throw new Error("plugin needs exactly one directory: paseo-harness.mjs plugin <dir>");
  }
  if (command === "reload" && positionals.length !== 1) {
    throw new Error("reload needs the plugin's id: paseo-harness.mjs reload <id>");
  }
  return { command, values: parsed, positionals, passthrough };
}

function defaults(env) {
  return {
    work: resolve(env.PI_PASEO_HARNESS ?? join(tmpdir(), "pi-paseo-harness")),
    port: String(DEFAULT_PORT),
    "paseo-version": PASEO_VERSION,
    timeout: "90000",
    provider: "pi",
    clean: false,
    plugin: [],
  };
}

function stripUndefined(object) {
  return Object.fromEntries(Object.entries(object).filter(([, v]) => v !== undefined));
}

function positiveInteger(flag, value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0)
    throw new Error(`${flag} must be a positive integer: ${value}`);
  return n;
}

/**
 * The idle-runtime-cleanup module with its idle period set to `seconds`.
 * Idempotent: a copy patched before is patched again to the new value.
 */
export function patchIdlePeriod(source, seconds) {
  const pattern = /const IDLE_PERIOD_MS = [^;\n]+;(?: \/\/ paseo-harness)?/;
  if (!pattern.test(source)) {
    throw new Error("IDLE_PERIOD_MS not found: Paseo's idle cleanup changed, update the harness.");
  }
  return source.replace(pattern, `const IDLE_PERIOD_MS = ${seconds * 1000}; // paseo-harness`);
}

/** The daemon's config.json: private, plugins on, web UI served, Pi through the wrapper. */
export function daemonConfig({ port, webUiDir, wrapper, previous = {} }) {
  const providers = { ...previous.agents?.providers };
  for (const id of OTHER_PROVIDERS) providers[id] = { ...providers[id], enabled: false };
  for (const id of PI_PROVIDERS)
    providers[id] = { ...providers[id], command: [wrapper], enabled: true };
  return {
    ...previous,
    version: 1,
    daemon: {
      ...previous.daemon,
      listen: `127.0.0.1:${port}`,
      relay: { enabled: false },
    },
    pluginsEnabled: true,
    // `plugin install` adds entries here; keep them.
    plugins: previous.plugins ?? {},
    agents: { ...previous.agents, providers },
    features: { ...previous.features, webUi: { enabled: true, distDir: webUiDir } },
  };
}

// ---------------------------------------------------------------------------

function fail(message) {
  console.error(message);
  process.exit(1);
}

function harness(values) {
  const work = values.work;
  const paths = {
    work,
    state: join(work, "state.json"),
    app: join(work, "paseo"),
    home: join(work, "paseo-home"),
    userHome: join(work, "home"),
    tmp: join(work, "tmp"),
    agent: join(work, "pi-agent"),
    piTmp: join(work, "pi-tmp"),
    repo: join(work, "demo-repo"),
    wrapper: join(work, "pi-scripted"),
    scenario: join(work, "scenario"),
  };
  paths.cli = join(paths.app, "node_modules/.bin/paseo");
  paths.webUi = join(paths.app, "node_modules/@getpaseo/server/dist/server/web-ui");
  paths.idleCleanup = join(paths.app, IDLE_CLEANUP);
  paths.config = join(paths.home, "config.json");
  paths.log = join(paths.home, "daemon.log");
  return paths;
}

function readState(paths) {
  if (!existsSync(paths.state)) fail(`No harness in ${paths.work}. Run: paseo-harness.mjs up`);
  return JSON.parse(readFileSync(paths.state, "utf8"));
}

/**
 * Caller-agent variables. `paseo run` without `--workspace` defaults to the
 * caller's workspace when agent-scoped, which the harness daemon does not
 * know, so the harness drops them: every CLI call targets the harness daemon
 * and always starts from a fresh workspace.
 */
export const CALLER_ENV_VARS = ["PASEO_AGENT_CWD", "PASEO_AGENT_ID", "PASEO_WORKSPACE_ID"];

/** API keys, tokens and the variables that point a CLI at its login. */
const CREDENTIAL_ENV =
  /(_API_KEY|_TOKEN|_SECRET|_ACCESS_KEY|_ACCESS_KEY_ID)$|^(CODEX_HOME|CLAUDE_CONFIG_DIR|XDG_(CONFIG|DATA)_HOME)$/;

/**
 * The daemon inherits this. Paseo's built-in usage sources cannot be switched
 * off and read CLI logins from HOME and the environment, so it gets neither.
 */
export function cliEnv(paths, env = process.env) {
  const scrubbed = Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => !CALLER_ENV_VARS.includes(name) && !CREDENTIAL_ENV.test(name),
    ),
  );
  return { ...scrubbed, HOME: paths.userHome, PASEO_HOME: paths.home, TMPDIR: paths.tmp };
}

/** Runs the Paseo CLI against the harness's home. */
function paseo(paths, args, { json = false, inherit = false, allowFail = false } = {}) {
  const result = spawnSync(paths.cli, [...args, ...(json ? ["--json"] : [])], {
    env: cliEnv(paths),
    cwd: existsSync(paths.repo) ? paths.repo : paths.work,
    encoding: "utf8",
    stdio: inherit ? "inherit" : "pipe",
  });
  if (inherit) return result.status ?? 1;
  if (result.status !== 0) {
    if (allowFail) return null;
    fail(`paseo ${args.join(" ")} failed:\n${result.stderr || result.stdout}`);
  }
  return json ? JSON.parse(result.stdout) : result.stdout;
}

async function waitFor(paths, what, check, timeout) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) fail(`Timed out waiting for ${what}. The daemon's log: ${paths.log}`);
    await sleep(500);
  }
}

function daemonRunning(paths) {
  if (!existsSync(paths.cli) || !existsSync(paths.config)) return false;
  const status = paseo(paths, ["daemon", "status"], { json: true, allowFail: true });
  return status?.localDaemon === "running";
}

function installPaseo(paths, version) {
  const installed = join(paths.app, "node_modules/@getpaseo/cli/package.json");
  if (existsSync(installed) && JSON.parse(readFileSync(installed, "utf8")).version === version) {
    return false;
  }
  console.log(`Installing @getpaseo/cli@${version} into ${paths.app}`);
  mkdirSync(paths.app, { recursive: true });
  writeFileSync(join(paths.app, "package.json"), '{ "private": true }\n');
  execFileSync(
    "npm",
    ["install", "--no-fund", "--no-audit", "--save-exact", `@getpaseo/cli@${version}`],
    { cwd: paths.app, stdio: "inherit" },
  );
  return true;
}

/** Patches the installed idle period; true when the file changed. */
function applyIdlePeriod(paths, seconds) {
  const before = readFileSync(paths.idleCleanup, "utf8");
  const after = patchIdlePeriod(before, seconds);
  if (after === before) return false;
  writeFileSync(paths.idleCleanup, after);
  return true;
}

function writePiWrapper(paths) {
  mkdirSync(paths.agent, { recursive: true });
  mkdirSync(paths.piTmp, { recursive: true });
  // The bundle as a personal install would load it, and nothing else.
  writeFileSync(join(paths.agent, "settings.json"), JSON.stringify({ packages: [root] }, null, 2));
  const pi = join(root, "node_modules/.bin/pi");
  if (!existsSync(pi)) fail(`Pi not found at ${pi}. Run npm install in ${root}.`);
  // Paseo runs this instead of `pi` (agents.providers.pi.command) for agents,
  // the model list and the version probe. It keeps Paseo's variables
  // (PASEO_AGENT_ID, …) and drops everything else, API keys included.
  writeFileSync(paths.wrapper, piWrapperScript(paths, pi));
  chmodSync(paths.wrapper, 0o755);
}

/** The isolated Pi launcher; its profile setting also survives a resumed session's launch. */
export function piWrapperScript(paths, pi) {
  return `#!/usr/bin/env bash
keep=()
while IFS= read -r -d '' kv; do
  case "$kv" in PASEO_*|PI_PASEO_*|PI_MAIN_AGENT=*|PATH=*|HOME=*|USER=*|LANG=*|LC_ALL=*) keep+=("$kv");; esac
done < <(env -0)
scenario=$(cat ${JSON.stringify(paths.scenario)} 2>/dev/null)
exec env -i "\${keep[@]}" \\
  PI_CODING_AGENT_DIR=${JSON.stringify(paths.agent)} TMPDIR=${JSON.stringify(paths.piTmp)} \\
  PI_SCRIPTED_MODEL=1 PI_OFFLINE=1 \\
  ${JSON.stringify(pi)} \${scenario:+-e "$scenario"} "$@"
`;
}

function setScenario(paths, file) {
  if (!existsSync(file)) fail(`No scenario at ${file}`);
  writeFileSync(paths.scenario, file);
}

function demoRepo(paths) {
  if (existsSync(join(paths.repo, ".git"))) return;
  mkdirSync(paths.repo, { recursive: true });
  const git = (...args) =>
    execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: paths.repo });
  git("init", "-q", "-b", "main");
  writeFileSync(join(paths.repo, "README.md"), "# demo\n");
  git("add", "-A");
  git(
    "-c",
    "user.name=harness",
    "-c",
    "user.email=harness@example.invalid",
    "commit",
    "-qm",
    "init",
  );
}

/** Installs a plugin directory unless the config already points at it. */
function installPlugin(paths, dir) {
  if (!existsSync(join(dir, "paseo-plugin.json"))) fail(`No paseo-plugin.json in ${dir}`);
  const config = JSON.parse(readFileSync(paths.config, "utf8"));
  const id = Object.entries(config.plugins ?? {}).find(([, p]) => resolve(p.path) === dir)?.[0];
  if (id) {
    console.log(`Plugin ${id} is installed from ${dir}; reloading it`);
    paseo(paths, ["plugin", "reload", id]);
    return id;
  }
  console.log(`Installing the plugin in ${dir}`);
  paseo(paths, ["plugin", "install", dir], { inherit: true });
  const after = JSON.parse(readFileSync(paths.config, "utf8"));
  return Object.entries(after.plugins ?? {}).find(([, p]) => resolve(p.path) === dir)?.[0];
}

async function up(values) {
  const paths = harness(values);
  mkdirSync(paths.work, { recursive: true });
  mkdirSync(paths.tmp, { recursive: true });
  mkdirSync(paths.home, { recursive: true });
  mkdirSync(paths.userHome, { recursive: true });
  installPaseo(paths, values["paseo-version"]);
  const previousState = existsSync(paths.state)
    ? JSON.parse(readFileSync(paths.state, "utf8"))
    : {};
  const idleSeconds = values["idle-seconds"] ?? previousState.idleSeconds ?? DEFAULT_IDLE_SECONDS;
  const idleChanged = applyIdlePeriod(paths, idleSeconds);
  writePiWrapper(paths);
  if (!existsSync(paths.scenario)) {
    setScenario(paths, join(here, "../scenarios/session.ts"));
  }
  demoRepo(paths);

  const previous = existsSync(paths.config) ? JSON.parse(readFileSync(paths.config, "utf8")) : {};
  const config = daemonConfig({
    port: values.port,
    webUiDir: paths.webUi,
    wrapper: paths.wrapper,
    previous,
  });
  const configChanged = JSON.stringify(config) !== JSON.stringify(previous);
  if (configChanged) writeFileSync(paths.config, JSON.stringify(config, null, 2) + "\n");

  const state = {
    ...previousState,
    work: paths.work,
    serverUrl: `http://127.0.0.1:${values.port}`,
    port: values.port,
    idleSeconds,
    paseoHome: paths.home,
    piWrapper: paths.wrapper,
  };
  if (daemonRunning(paths)) {
    if (idleChanged || configChanged) {
      console.log("Restarting the daemon for the new idle period or config");
      paseo(paths, ["daemon", "stop"]);
    } else {
      console.log(`Already running: ${state.serverUrl} (work ${paths.work})`);
    }
  }
  if (!daemonRunning(paths)) {
    console.log(`Starting Paseo ${values["paseo-version"]} on ${state.serverUrl}`);
    paseo(paths, ["daemon", "start", "--timeout", String(Math.ceil(values.timeout / 1000))]);
  }
  const status = paseo(paths, ["daemon", "status"], { json: true });
  state.serverId = status.serverId;
  writeFileSync(paths.state, JSON.stringify(state, null, 2));

  await waitFor(
    paths,
    "the scripted model in Paseo's Pi provider",
    () => {
      const models = paseo(paths, ["provider", "models", "pi"], { json: true, allowFail: true });
      return Array.isArray(models) && models.some((m) => m.id === MODEL);
    },
    values.timeout,
  );
  for (const dir of values.plugin) installPlugin(paths, dir);
  console.log(
    `Ready: ${state.serverUrl} (work ${paths.work}, idle period ${idleSeconds} s, server ${state.serverId})`,
  );
  return state;
}

/** Creates an agent on the scripted model, waits for its turn to end and returns its id. */
function createAgent(values) {
  const paths = harness(values);
  const state = readState(paths);
  if (values.scenario) setScenario(paths, values.scenario);
  const args = [
    "run",
    "--provider",
    values.provider,
    "--model",
    MODEL,
    "--title",
    values.title ?? values.prompt.slice(0, 40),
    "--cwd",
    realpathSync(paths.repo),
    "--wait-timeout",
    `${Math.ceil(values.timeout / 1000)}s`,
  ];
  if (state.workspaceId) args.push("--workspace", state.workspaceId);
  args.push(values.prompt);
  const created = paseo(paths, args, { json: true });
  if (!state.workspaceId) {
    // Later agents join this workspace instead of each opening a new one.
    const agents = paseo(paths, ["ls"], { json: true, allowFail: true }) ?? [];
    state.workspaceId = agents.find((agent) => agent.id === created.agentId)?.workspaceId;
    if (state.workspaceId) writeFileSync(paths.state, JSON.stringify(state, null, 2));
  }
  return created.agentId;
}

async function main(argv) {
  let parsed;
  try {
    parsed = parseHarnessArgs(argv);
  } catch (error) {
    fail(error.message);
  }
  const { command, values, positionals, passthrough } = parsed;
  const paths = harness(values);
  switch (command) {
    case "up":
      await up(values);
      break;
    case "agent":
      console.log(createAgent(values));
      break;
    case "run": {
      await up(values);
      const id = createAgent(values);
      console.log(`Agent ${id}`);
      const shot = spawnSync(
        process.execPath,
        [
          join(here, "paseo-shot.mjs"),
          "--work",
          paths.work,
          "--agent",
          id,
          "--out",
          values.out,
          ...passthrough,
        ],
        { stdio: "inherit" },
      );
      process.exitCode = shot.status ?? 1;
      break;
    }
    case "plugin":
      readState(paths);
      console.log(installPlugin(paths, resolve(positionals[0])));
      break;
    case "reload":
      readState(paths);
      paseo(paths, ["plugin", "reload", positionals[0]], { inherit: true });
      break;
    case "paseo":
      process.exitCode = paseo(paths, passthrough, { inherit: true });
      break;
    case "env": {
      const state = readState(paths);
      console.log(
        [
          `export PASEO_HOME=${paths.home}`,
          `export PASEO_HARNESS_URL=${state.serverUrl}`,
          `alias paseo=${paths.cli}`,
        ].join("\n"),
      );
      break;
    }
    case "down":
      if (daemonRunning(paths)) paseo(paths, ["daemon", "stop"], { inherit: true });
      if (values.clean) rmSync(paths.work, { recursive: true, force: true });
      break;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
