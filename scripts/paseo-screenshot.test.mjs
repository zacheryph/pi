import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  DEFAULT_PORT,
  daemonConfig,
  parseHarnessArgs,
  patchIdlePeriod,
} from "../.agents/skills/paseo-screenshot/scripts/paseo-harness.mjs";
import {
  agentPath,
  parseShotArgs,
} from "../.agents/skills/paseo-screenshot/scripts/paseo-shot.mjs";

const env = { PI_PASEO_HARNESS: "/tmp/harness" };

void test("up takes a work directory, plugins and an idle period", () => {
  const { command, values } = parseHarnessArgs(
    ["up", "--plugin", "paseo-pi", "--plugin", "/abs/other", "--idle-seconds", "90"],
    env,
  );
  assert.equal(command, "up");
  assert.equal(values.work, "/tmp/harness");
  assert.equal(values.port, DEFAULT_PORT);
  assert.equal(values["idle-seconds"], 90);
  assert.deepEqual(values.plugin, [resolve("paseo-pi"), "/abs/other"]);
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
  const plugins = { "paseo-pi": { source: "directory", path: "/p", enabled: true } };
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
