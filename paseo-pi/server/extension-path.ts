/**
 * Where Personal Pi's own Pi extension (`pi/index.ts`) is, so the provider can
 * start Pi with it.
 *
 * Paseo evaluates the compiled server bundle from a string, so it has no
 * `__dirname` or `import.meta.url`, and `PluginServerContext` names no plugin
 * directory. The daemon does record it: a plugin installed from a directory is
 * `plugins.<id>.path` in `$PASEO_HOME/config.json` (Paseo installs plugins
 * only from directories), and the plugin process inherits the daemon's environment,
 * `PASEO_HOME` included, and its working directory, which a relative path is
 * resolved against.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** The plugin's id in `paseo-plugin.json`, the key of its entry in Paseo's config. */
export const PLUGIN_ID = "personal-pi";
/** The extension, relative to the plugin directory. */
export const EXTENSION_FILE = path.join("pi", "index.ts");

export type ExtensionLocation = { ok: true; path: string } | { ok: false; reason: string };

/** `$PASEO_HOME`, `~/.paseo` when unset, as the daemon resolves it. */
export function paseoHome(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.PASEO_HOME ?? "~/.paseo";
  const expanded =
    raw === "~" ? homedir() : raw.startsWith("~/") ? path.join(homedir(), raw.slice(2)) : raw;
  return path.resolve(expanded);
}

/** `pi/index.ts` of the directory Paseo runs this plugin from. */
export function locatePiExtension(
  input: { env?: NodeJS.ProcessEnv; cwd?: string } = {},
): ExtensionLocation {
  const configPath = path.join(paseoHome(input.env), "config.json");
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (error) {
    return { ok: false, reason: `cannot read ${configPath}: ${(error as Error).message}` };
  }
  const entry = (config as { plugins?: Record<string, { path?: unknown }> } | null)?.plugins?.[
    PLUGIN_ID
  ];
  if (typeof entry?.path !== "string" || !entry.path) {
    return { ok: false, reason: `${configPath} has no plugins.${PLUGIN_ID}.path` };
  }
  const file = path.resolve(input.cwd ?? process.cwd(), entry.path, EXTENSION_FILE);
  if (!existsSync(file)) return { ok: false, reason: `${file} does not exist` };
  return { ok: true, path: file };
}

/** Pi's command with the extension added, as `--extension <path>`. */
export function withExtension(
  argv: readonly [string, ...string[]],
  extensionPath: string,
): [string, ...string[]] {
  return [...argv, "--extension", extensionPath];
}
