/**
 * The host plugins in this repository: plugins for an app that hosts Pi
 * sessions (`host`: Paseo). Each is its own package and toolchain, not a
 * workspace: precommit runs its type check and tests, `npm run deps` installs
 * it, and the package boundary holds it to `reaches`, the repository packages its source may import
 * (by package name, from `packages/`).
 *
 * An `inert` plugin is imported source that is not a package yet: it has no
 * `package.json`, so nothing installs, type-checks, tests or boundary-checks it
 * until its integration gives it one and drops the flag.
 *
 * @typedef {"paseo"} PluginHost
 * @typedef {{ dir: string, host: PluginHost, reaches: string[], inert?: boolean }} HostPlugin
 * @type {readonly HostPlugin[]}
 */
export const HOST_PLUGINS = Object.freeze([
  { dir: "paseo/pi-provider", host: "paseo", reaches: ["pi-surface"] },
  { dir: "paseo/attention", host: "paseo", reaches: [] },
  { dir: "paseo/ideas", host: "paseo", reaches: [] },
  { dir: "paseo/homebase", host: "paseo", reaches: ["pi-worktrees"] },
  { dir: "paseo/now-playing", host: "paseo", reaches: [] },
]);

/**
 * The plugins that are packages, in registry order: every one but the inert ones.
 * @param {readonly HostPlugin[]} [plugins]
 */
export const packagedPlugins = (plugins = HOST_PLUGINS) =>
  plugins.filter((plugin) => !plugin.inert);
