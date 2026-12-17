import { resolve } from "node:path";

const REPOSITORY_ROOT = resolve(import.meta.dirname, "../../..");

/**
 * A repository path for a Pi session to load, such as `extensions/pi-todo/src/index.ts`, or the
 * whole bundle with no argument. Under Vitest it is in the copy `scripts/test-bundle.mjs` made and
 * compiled for this run, so loading is fast and every test gets the same code; elsewhere it is in
 * this checkout.
 */
export function bundlePath(path = "."): string {
  return resolve(process.env.PI_TEST_BUNDLE ?? REPOSITORY_ROOT, path);
}
