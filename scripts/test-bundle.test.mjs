import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { copyBundle } from "./test-bundle.mjs";

void test("the copy loads its own workspaces and the installed packages", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "test-bundle-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "repo");
  const write = (path) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), path);
  };
  write("package.json");
  write("extensions/pi-a/src/index.ts");
  write("packages/pi-b/src/index.ts");
  write("paseo/pi-provider/pi/index.ts");
  write("node_modules/installed/index.js");
  write("paseo/pi-provider/node_modules/nested/index.js");
  symlinkSync("../packages/pi-b", join(root, "node_modules/pi-b"));
  symlinkSync("../../../packages/pi-b", join(root, "paseo/pi-provider/node_modules/pi-b"));

  const copy = join(dir, "copy");
  copyBundle(copy, root);
  const real = (path) => realpathSync(join(copy, path));
  assert.equal(real("extensions/pi-a/src/index.ts"), join(copy, "extensions/pi-a/src/index.ts"));
  assert.equal(real("node_modules/pi-b"), join(copy, "packages/pi-b"));
  assert.equal(real("paseo/pi-provider/node_modules/pi-b"), join(copy, "packages/pi-b"));
  assert.equal(real("node_modules/installed"), join(root, "node_modules/installed"));
  assert.equal(
    real("paseo/pi-provider/node_modules/nested"),
    join(root, "paseo/pi-provider/node_modules/nested"),
  );

  // Copying again, as watch mode does, drops what is gone from the source.
  rmSync(join(root, "extensions/pi-a"), { recursive: true });
  copyBundle(copy, root);
  assert.equal(existsSync(join(copy, "extensions/pi-a")), false);
  assert.ok(existsSync(join(root, "node_modules/installed/index.js")), "installed packages stay");
});
