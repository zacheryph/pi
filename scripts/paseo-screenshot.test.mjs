import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  CALLER_ENV_VARS,
  DEFAULT_PORT,
  cliEnv,
  daemonConfig,
  parseHarnessArgs,
  patchIdlePeriod,
  piWrapperScript,
} from "../.agents/skills/paseo-screenshot/scripts/paseo-harness.mjs";
import {
  agentPath,
  parseShotArgs,
} from "../.agents/skills/paseo-screenshot/scripts/paseo-shot.mjs";

const env = { PI_PASEO_HARNESS: "/tmp/harness" };

void test("up takes a work directory, plugins and an idle period", () => {
  const { command, values } = parseHarnessArgs(
    ["up", "--plugin", "paseo/pi-provider", "--plugin", "/abs/other", "--idle-seconds", "90"],
    env,
  );
  assert.equal(command, "up");
  assert.equal(values.work, "/tmp/harness");
  assert.equal(values.port, DEFAULT_PORT);
  assert.equal(values["idle-seconds"], 90);
  assert.deepEqual(values.plugin, [resolve("paseo/pi-provider"), "/abs/other"]);
});

void test("the idle period is left alone unless asked for", () => {
  assert.equal(parseHarnessArgs(["up"], env).values["idle-seconds"], undefined);
  assert.throws(() => parseHarnessArgs(["up", "--idle-seconds", "0"], env), /positive integer/);
  assert.throws(() => parseHarnessArgs(["up", "--idle-seconds", "1.5"], env), /positive integer/);
});

void test("run needs a prompt and an output, and passes what follows -- to paseo-shot", () => {
  const { values, passthrough } = parseHarnessArgs(
    ["run", "--prompt", "Plan it", "--out", "a.png", "--", "--expand", "--target", "chat"],
    env,
  );
  assert.equal(values.prompt, "Plan it");
  assert.equal(values.provider, "pi");
  assert.deepEqual(passthrough, ["--expand", "--target", "chat"]);
  const plugin = parseHarnessArgs(["agent", "--prompt", "x", "--provider", "personal-pi"], env);
  assert.equal(plugin.values.provider, "personal-pi");
  assert.throws(() => parseHarnessArgs(["run", "--out", "a.png"], env), /--prompt/);
  assert.throws(() => parseHarnessArgs(["run", "--prompt", "x"], env), /--out/);
  assert.throws(() => parseHarnessArgs(["agent", "--prompt", "x", "--", "y"], env), /Only run/);
});

void test("the harness CLI drops caller-agent variables so runs start fresh", () => {
  const env = cliEnv(
    { home: "/h", tmp: "/t", userHome: "/u" },
    {
      PASEO_AGENT_CWD: "/caller",
      PASEO_AGENT_ID: "agent-1",
      PASEO_WORKSPACE_ID: "wks_caller",
      PASEO_HOME: "/real",
      KEEP: "yes",
      HOME: "/real-user",
      OPENAI_API_KEY: "key",
      GH_TOKEN: "token",
      CODEX_HOME: "/real-codex",
    },
  );
  assert.equal(env.PASEO_HOME, "/h");
  assert.equal(env.TMPDIR, "/t");
  assert.equal(env.KEEP, "yes");
  assert.equal(env.HOME, "/u");
  for (const name of ["OPENAI_API_KEY", "GH_TOKEN", "CODEX_HOME"]) assert.ok(!(name in env));
  for (const name of CALLER_ENV_VARS) assert.ok(!(name in env), `${name} is dropped`);
});

void test("paseo passes every argument to the CLI untouched", () => {
  const { passthrough } = parseHarnessArgs(["paseo", "ls", "--json", "--prompt"], env);
  assert.deepEqual(passthrough, ["ls", "--json", "--prompt"]);
});

void test("unknown commands and options are refused", () => {
  assert.throws(() => parseHarnessArgs([], env), /usage/);
  assert.throws(() => parseHarnessArgs(["start"], env), /unknown command: start/);
  assert.throws(() => parseHarnessArgs(["up", "--nope"], env));
  assert.throws(() => parseHarnessArgs(["plugin"], env), /exactly one directory/);
  assert.throws(() => parseHarnessArgs(["reload"], env), /plugin's id/);
});

void test("the idle period patch replaces Paseo's constant and can be applied again", () => {
  const upstream = "import x;\nconst IDLE_PERIOD_MS = 60 * 60000;\nexport {};\n";
  const once = patchIdlePeriod(upstream, 90);
  assert.match(once, /^const IDLE_PERIOD_MS = 90000; \/\/ paseo-harness$/m);
  const twice = patchIdlePeriod(once, 120);
  assert.match(twice, /^const IDLE_PERIOD_MS = 120000; \/\/ paseo-harness$/m);
  assert.equal(twice.match(/IDLE_PERIOD_MS/g).length, 1);
  assert.throws(() => patchIdlePeriod("export {};", 90), /IDLE_PERIOD_MS not found/);
});

void test("the daemon config turns plugins and the web UI on and keeps installed plugins", () => {
  const plugins = { "personal-pi": { source: "directory", path: "/p", enabled: true } };
  const config = daemonConfig({
    port: 38770,
    webUiDir: "/w",
    wrapper: "/pi-scripted",
    previous: { plugins },
  });
  assert.equal(config.pluginsEnabled, true);
  assert.equal(config.daemon.listen, "127.0.0.1:38770");
  assert.deepEqual(config.daemon.relay, { enabled: false });
  assert.deepEqual(config.features.webUi, { enabled: true, distDir: "/w" });
  assert.deepEqual(config.agents.providers.pi.command, ["/pi-scripted"]);
  assert.deepEqual(config.agents.providers["personal-pi"].command, ["/pi-scripted"]);
  assert.equal(config.agents.providers.claude.enabled, false);
  assert.equal(config.agents.providers.antigravity.enabled, false);
  assert.equal(config.agents.providers.muse.enabled, false);
  assert.deepEqual(config.plugins, plugins);
});

void test("paseo-shot opens an agent by its route and validates its options", () => {
  assert.equal(agentPath("srv_1", "a b"), "/h/srv_1/agent/a%20b");
  const values = parseShotArgs(["--agent", "a", "--target", "chat", "--out", "x.png"], env);
  assert.equal(values.work, resolve("/tmp/harness"));
  assert.deepEqual(values.target, ["chat"]);
  assert.throws(() => parseShotArgs(["--agent", "a"], env), /Nothing to do/);
  assert.throws(() => parseShotArgs(["--target", "todos", "--measure"], env), /Unknown --target/);
  assert.throws(() => parseShotArgs(["--theme", "blue", "--measure"], env), /dark or light/);
  assert.throws(() => parseShotArgs(["--agent", "a", "--path", "/", "--measure"], env), /not both/);
  assert.ok(parseShotArgs(["--measure"], {}).work.endsWith("pi-paseo-harness"));
});

void test("the isolated Pi launcher keeps a selected profile and resume arguments, but drops keys", () => {
  const work = mkdtempSync(join(tmpdir(), "paseo-wrapper-"));
  try {
    const wrapper = join(work, "pi-scripted");
    writeFileSync(
      wrapper,
      piWrapperScript(
        {
          scenario: join(work, "scenario"),
          agent: join(work, "agent"),
          piTmp: join(work, "tmp"),
        },
        process.execPath,
      ),
    );
    const report =
      "process.stdout.write(JSON.stringify({ profile: process.env.PI_MAIN_AGENT, key: process.env.TEST_API_KEY, args: process.argv.slice(1) }))";
    for (const args of [[], ["--session", join(work, "saved.jsonl")]]) {
      const result = spawnSync("bash", [wrapper, "-e", report, "--", ...args], {
        encoding: "utf8",
        env: { PATH: process.env.PATH, PI_MAIN_AGENT: "dig", TEST_API_KEY: "never-forward" },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), { profile: "dig", args });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
