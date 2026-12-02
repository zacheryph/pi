import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HOST_PLUGINS, packagedPlugins, pluginsFor } from "./host-plugins.mjs";
import { repositoryRoot } from "./workspaces.mjs";

void test("every host plugin names a known host", () => {
  for (const plugin of HOST_PLUGINS) assert.ok(["bb", "paseo"].includes(plugin.host), plugin.dir);
  assert.deepEqual(
    pluginsFor("bb").map(({ dir }) => dir),
    ["bb-plugin", "bb-ideas", "bb-personal-pi"],
  );
});

void test("pluginsFor keeps one host's plugins in registry order", () => {
  const plugins = [
    { dir: "a", host: "bb", reaches: [] },
    { dir: "b", host: "paseo", reaches: [] },
    { dir: "c", host: "bb", reaches: [] },
  ];
  assert.deepEqual(
    pluginsFor("bb", plugins).map(({ dir }) => dir),
    ["a", "c"],
  );
  assert.deepEqual(
    pluginsFor("paseo", plugins).map(({ dir }) => dir),
    ["b"],
  );
});

void test("a host plugin is inert exactly while it has no package.json", () => {
  for (const plugin of HOST_PLUGINS)
    assert.equal(
      Boolean(plugin.inert),
      !existsSync(join(repositoryRoot, plugin.dir, "package.json")),
      `${plugin.dir}: set inert while it has no package.json, and drop it once it has one`,
    );
});

void test("packagedPlugins leaves out the inert plugins", () => {
  const plugins = [
    { dir: "a", host: "bb", reaches: [] },
    { dir: "b", host: "paseo", reaches: [], inert: true },
  ];
  assert.deepEqual(
    packagedPlugins(plugins).map(({ dir }) => dir),
    ["a"],
  );
});
