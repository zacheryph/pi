import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

void test("setup skips repeat installs, retries bb failures and reports when Pi source changes", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi bundle setup ' 雪-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const write = (path, content) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  };
  for (const name of ["bundle.mjs", "bundle-state.mjs", "host-plugins.mjs", "workspaces.mjs"]) {
    mkdirSync(join(root, "scripts"), { recursive: true });
    copyFileSync(new URL(name, import.meta.url), join(root, "scripts", name));
  }
  write("package.json", {
    workspaces: ["packages/pi-surface"],
    dependencies: { "pi-surface": "file:packages/pi-surface" },
  });
  write("packages/pi-surface/package.json", { name: "pi-surface" });
  write("packages/pi-surface/src/index.ts", "export const value = 1;");
  write("bb-plugin/package.json", { name: "pi-surface-plugin" });
  write("bb-ideas/package.json", { name: "ideas-plugin" });
  write("bb-personal-pi/package.json", { name: "personal-pi-plugin" });
  write("paseo-pi/package.json", { name: "paseo-plugin-personal-pi" });
  write("paseo-attention/package.json", { name: "paseo-plugin-attention" });
  write("paseo-ideas/package.json", { name: "paseo-plugin-ideas" });
  write("paseo-now-playing/package.json", { name: "paseo-plugin-now-playing" });

  // npm creates the hidden lock, Pi persists the registration and bb registers a built plugin.
  const tool = `#!${process.execPath}
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
const root = process.env.SETUP_FIXTURE;
const name = basename(process.argv[1]);
const cwd = process.cwd();
const args = process.argv.slice(2);
const write = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
};
const read = (path, fallback) => existsSync(path) ? JSON.parse(readFileSync(path)) : fallback;
const log = (entry) => appendFileSync(join(root, "calls"), entry + "\\n");
if (name === "npm") {
  log("npm " + (cwd === root ? "root" : basename(cwd)));
  write(join(cwd, "node_modules", ".package-lock.json"), { packages: {} });
} else if (name === "pi.mjs") {
  const path = join(root, "settings.json");
  if (!read(path, { packages: [] }).packages.includes(root)) {
    log("pi install");
    write(path, { packages: [root] });
  }
} else {
  const path = join(root, "bb.json");
  const plugins = read(path, []);
  if (args[1] === "list") {
    console.log(JSON.stringify({ plugins }));
  } else {
    const rootDir = args[2];
    const id = basename(rootDir);
    log("bb install " + id);
    if (process.env.SETUP_FAIL === id) process.exit(23);
    const plugin = { id, rootDir, status: "running" };
    write(join(rootDir, "dist", "app.js"), id);
    write(path, [...plugins.filter((item) => item.id !== id), plugin]);
    console.log(JSON.stringify({ plugin }));
  }
}
`;
  for (const name of ["npm", "bb"]) {
    write(`bin/${name}`, tool);
    chmodSync(join(root, "bin", name), 0o755);
  }
  const pi = "node_modules/@earendil-works/pi-coding-agent";
  write(`${pi}/package.json`, { type: "module", bin: { pi: "pi.mjs" }, exports: "./sdk.mjs" });
  write(`${pi}/pi.mjs`, tool);
  write(
    `${pi}/sdk.mjs`,
    `import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
export const getAgentDir = () => process.env.SETUP_FIXTURE;
export const SettingsManager = { create: (_, agentDir) => ({
  getGlobalSettings: () => {
    const file = join(agentDir, "settings.json");
    return existsSync(file) ? JSON.parse(readFileSync(file)) : {};
  },
}) };`,
  );

  const setup = (fail = "") => {
    write("calls", "");
    const result = spawnSync(process.execPath, ["scripts/bundle.mjs", "setup"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PATH: join(root, "bin"), SETUP_FIXTURE: root, SETUP_FAIL: fail },
    });
    const calls = readFileSync(join(root, "calls"), "utf8").trim().split("\n").filter(Boolean);
    return { ...result, calls };
  };

  const first = setup("bb-ideas");
  assert.equal(first.status, 1);
  assert.deepEqual(first.calls, [
    "npm root",
    "npm bb-plugin",
    "npm bb-ideas",
    "npm bb-personal-pi",
    "npm paseo-pi",
    "npm paseo-attention",
    "npm paseo-ideas",
    "npm paseo-now-playing",
    "pi install",
    "bb install bb-plugin",
    "bb install bb-ideas",
  ]);
  assert.match(first.stderr, /bb exited with status 23/);
  assert.match(first.stdout, /Run \/reload/);

  const retry = setup();
  assert.equal(retry.status, 0, retry.stderr);
  // The first failure stopped setup, so the plugin after it installs now too.
  assert.deepEqual(retry.calls, ["bb install bb-ideas", "bb install bb-personal-pi"]);
  assert.match(retry.stdout, /Built and installed bb-ideas/);
  assert.match(retry.stdout, /No \/reload needed/);

  const repeat = setup();
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.deepEqual(repeat.calls, []);
  assert.match(repeat.stdout, /No installation changes/);
  assert.match(repeat.stdout, /No \/reload needed/);

  write("packages/pi-surface/src/index.ts", "export const value = 2;");
  const shared = setup();
  assert.equal(shared.status, 0, shared.stderr);
  assert.deepEqual(shared.calls, ["bb install bb-plugin"]);
  assert.match(shared.stdout, /Pi bundle files changed/);
  assert.match(shared.stdout, /Run \/reload/);

  write("bb-ideas/app.tsx", "// bb-only edit");
  const bbOnly = setup();
  assert.equal(bbOnly.status, 0, bbOnly.stderr);
  assert.deepEqual(bbOnly.calls, ["bb install bb-ideas"]);
  assert.match(bbOnly.stdout, /No \/reload needed/);
});
