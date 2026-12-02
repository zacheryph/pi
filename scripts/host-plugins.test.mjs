import assert from "node:assert/strict";
import { test } from "node:test";
import { HOST_PLUGINS, pluginsFor } from "./host-plugins.mjs";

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
