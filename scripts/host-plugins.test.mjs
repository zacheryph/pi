import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HOST_PLUGINS, packagedPlugins } from "./host-plugins.mjs";
import { repositoryRoot } from "./workspaces.mjs";

void test("every host plugin names a known host", () => {
  for (const plugin of HOST_PLUGINS) assert.equal(plugin.host, "paseo", plugin.dir);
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
    { dir: "a", host: "paseo", reaches: [] },
    { dir: "b", host: "paseo", reaches: [], inert: true },
  ];
  assert.deepEqual(
    packagedPlugins(plugins).map(({ dir }) => dir),
    ["a"],
  );
});
