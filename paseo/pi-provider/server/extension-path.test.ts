import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { locatePiExtension, paseoHome, PLUGIN_ID, withExtension } from "./extension-path.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A Paseo home whose config lists the plugin at `pluginPath`, and a plugin directory with the extension. */
function setup(pluginPath?: (plugin: string) => string) {
  const root = mkdtempSync(path.join(tmpdir(), "ppi-locate-"));
  dirs.push(root);
  const home = path.join(root, "home");
  const plugin = path.join(root, "checkout", "paseo/pi-provider");
  mkdirSync(home);
  mkdirSync(path.join(plugin, "pi"), { recursive: true });
  writeFileSync(path.join(plugin, "pi", "index.ts"), "export default () => {};\n");
  const plugins = pluginPath
    ? { [PLUGIN_ID]: { source: "directory", path: pluginPath(plugin), enabled: true } }
    : {};
  writeFileSync(path.join(home, "config.json"), JSON.stringify({ version: 1, plugins }));
  return { root, home, plugin, env: { PASEO_HOME: home } };
}

describe("locatePiExtension", () => {
  it("finds pi/index.ts in the directory Paseo's config installs the plugin from", () => {
    const { plugin, env } = setup((dir) => dir);
    expect(locatePiExtension({ env })).toEqual({
      ok: true,
      path: path.join(plugin, "pi", "index.ts"),
    });
  });

  it("resolves a relative plugin path against the working directory, as the daemon does", () => {
    const { root, plugin, env } = setup(() => "checkout/paseo/pi-provider");
    expect(locatePiExtension({ env, cwd: root })).toEqual({
      ok: true,
      path: path.join(plugin, "pi", "index.ts"),
    });
  });

  it("says why when the config, the entry or the file is missing", () => {
    const missingHome = path.join(tmpdir(), "ppi-no-such-home");
    expect(locatePiExtension({ env: { PASEO_HOME: missingHome } })).toMatchObject({
      ok: false,
      reason: expect.stringContaining(`cannot read ${path.join(missingHome, "config.json")}`),
    });
    expect(locatePiExtension({ env: setup().env })).toMatchObject({
      ok: false,
      reason: expect.stringContaining(`has no plugins.${PLUGIN_ID}.path`),
    });
    const { root, env } = setup(() => "elsewhere");
    expect(locatePiExtension({ env, cwd: root })).toEqual({
      ok: false,
      reason: `${path.join(root, "elsewhere", "pi", "index.ts")} does not exist`,
    });
  });
});

describe("paseoHome", () => {
  it("is PASEO_HOME with ~ expanded, or ~/.paseo", () => {
    expect(paseoHome({})).toBe(path.join(homedir(), ".paseo"));
    expect(paseoHome({ PASEO_HOME: "~/elsewhere" })).toBe(path.join(homedir(), "elsewhere"));
    expect(paseoHome({ PASEO_HOME: "/srv/paseo" })).toBe("/srv/paseo");
  });
});

describe("withExtension", () => {
  it("adds the extension to Pi's command", () => {
    expect(withExtension(["/opt/pi-wrapper", "--flag"], "/p/pi/index.ts")).toEqual([
      "/opt/pi-wrapper",
      "--flag",
      "--extension",
      "/p/pi/index.ts",
    ]);
  });
});
