/**
 * The bb plugins in this repository. Each is its own package and toolchain, not
 * a workspace: precommit runs its type check and tests, `npm run deps` and
 * `setup:bb` install it, and the package boundary holds it to `reaches`, the
 * repository packages its source may import (by package name, from `packages/`).
 *
 * @typedef {{ dir: string, reaches: string[] }} BbPlugin
 * @type {readonly BbPlugin[]}
 */
export const BB_PLUGINS = Object.freeze([
  { dir: "bb-plugin", reaches: ["pi-surface"] },
  { dir: "bb-ideas", reaches: [] },
  { dir: "bb-personal-pi", reaches: [] },
]);
