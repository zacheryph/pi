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

void test("setup skips repeat installs and reports when Pi source changes", (t) => {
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
  write("paseo/pi-provider/package.json", { name: "paseo-plugin-personal-pi" });
  write("paseo/attention/package.json", { name: "paseo-plugin-attention" });
  write("paseo/ideas/package.json", { name: "paseo-plugin-ideas" });
  write("paseo/homebase/package.json", { name: "paseo-plugin-homebase" });
  write("paseo/now-playing/package.json", { name: "paseo-plugin-now-playing" });

  // npm creates the hidden lock and Pi persists the registration.
  const tool = `#!${process.execPath}
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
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
  log("npm " + (cwd === root ? "root" : relative(root, cwd)));
  write(join(cwd, "node_modules", ".package-lock.json"), { packages: {} });
} else if (name === "pi.mjs") {
  const path = join(root, "settings.json");
  if (!read(path, { packages: [] }).packages.includes(root)) {
    log("pi install");
    write(path, { packages: [root] });
  }
}
`;
  for (const name of ["npm"]) {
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

  const setup = () => {
    write("calls", "");
    const result = spawnSync(process.execPath, ["scripts/bundle.mjs", "setup"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PATH: join(root, "bin"), SETUP_FIXTURE: root },
    });
    const calls = readFileSync(join(root, "calls"), "utf8").trim().split("\n").filter(Boolean);
    return { ...result, calls };
  };

  const first = setup();
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(first.calls, [
    "npm root",
    "npm paseo/pi-provider",
    "npm paseo/attention",
    "npm paseo/ideas",
    "npm paseo/homebase",
    "npm paseo/now-playing",
    "pi install",
  ]);
  assert.match(first.stdout, /Run \/reload/);

  const repeat = setup();
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.deepEqual(repeat.calls, []);
  assert.match(repeat.stdout, /No installation changes/);
  assert.match(repeat.stdout, /No \/reload needed/);

  write("packages/pi-surface/src/index.ts", "export const value = 2;");
  const shared = setup();
  assert.equal(shared.status, 0, shared.stderr);
  assert.deepEqual(shared.calls, []);
  assert.match(shared.stdout, /Pi bundle files changed/);
  assert.match(shared.stdout, /Run \/reload/);
});
