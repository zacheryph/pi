/**
 * Vitest global setup for the workspaces whose tests open Pi sessions on this repository's
 * extensions. Pi compiles an extension's TypeScript as it loads it, which takes seconds for the
 * bundle, so this does it once per run, before any test starts:
 *
 * 1. Copy the bundle's source into a temp directory. Sessions load the copy, so an edit made while
 *    tests run cannot give a later test other code than an earlier one had.
 * 2. Load the copy once in a child process, which leaves the compiled files in Pi's cache there.
 *
 * `test-workspace-setup.mjs` points each test worker at the copy and its cache.
 */
import { execFile } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { repositoryRoot } from "./workspaces.mjs";

/** What a session can load: the bundle, its libraries, and Paseo's internal extension. */
const SOURCES = ["package.json", "extensions", "packages", "skills", "paseo/pi-provider"];
const REMOVE = { recursive: true, force: true, maxRetries: 5, retryDelay: 50 };

/**
 * Link `from`'s packages into `to`. Workspace links are relative, so recreating them as they are
 * makes them point into the copy; everything else links to the installed package.
 */
function linkPackages(from, to) {
  mkdirSync(to);
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const installed = join(from, entry.name);
    if (entry.isSymbolicLink()) symlinkSync(readlinkSync(installed), join(to, entry.name));
    else if (entry.isDirectory()) symlinkSync(installed, join(to, entry.name), "junction");
  }
}

/** Copy the source a session loads from `root` to `target`, replacing what is there. */
export function copyBundle(target, root = repositoryRoot) {
  rmSync(target, REMOVE);
  mkdirSync(target, { recursive: true });
  const packages = ["node_modules"];
  for (const name of SOURCES) {
    const source = join(root, name);
    if (!existsSync(source)) continue;
    cpSync(source, join(target, name), {
      recursive: true,
      verbatimSymlinks: true,
      filter(path) {
        if (basename(path) !== "node_modules") return true;
        packages.push(relative(root, path));
        return false;
      },
    });
  }
  for (const path of packages) linkPackages(join(root, path), join(target, path));
}

/**
 * The run's copy, shared by every project in it. Vitest loads this module once per project, so
 * module state would make one copy each.
 */
const RUN = Symbol.for("pi-personal.test-bundle");

async function prepare() {
  // Short names: tests put Unix sockets under this path, which has room for about 100 characters.
  const work = realpathSync(mkdtempSync(join(tmpdir(), "pib-")));
  const bundle = { root: join(work, "src"), tmp: join(work, "t") };
  try {
    mkdirSync(bundle.tmp);
    copyBundle(bundle.root);
    await promisify(execFile)(process.execPath, [fileURLToPath(import.meta.url), bundle.root], {
      // Not `bundle.tmp`: Pi's compiler ignores TMPDIR when it is the current directory.
      cwd: work,
      env: { ...process.env, TMPDIR: bundle.tmp, PI_CODING_AGENT_DIR: work },
    });
  } catch (error) {
    rmSync(work, REMOVE);
    throw new Error(`Could not compile the bundle before the tests: ${error.message}`, {
      cause: error,
    });
  }
  return { ...bundle, remove: () => rmSync(work, REMOVE) };
}

/**
 * Load the copy at `root` as a session would, for the compiled files that leaves behind. An
 * extension that fails to load is not reported here: the tests that open it say so.
 */
async function compile(root) {
  const { DefaultResourceLoader, SettingsManager } =
    await import("@earendil-works/pi-coding-agent");
  const internal = join(root, "paseo/pi-provider", "pi", "index.ts");
  const loader = new DefaultResourceLoader({
    cwd: process.cwd(),
    agentDir: process.cwd(),
    settingsManager: SettingsManager.inMemory({
      packages: [root],
      extensions: existsSync(internal) ? [internal] : [],
    }),
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await loader.reload();
}

/** Vitest calls this for every project that names it; the first call does the work. */
export default async function setup(project) {
  const first = !globalThis[RUN];
  const bundle = await (globalThis[RUN] ??= prepare());
  project.provide("bundle", { root: bundle.root, tmp: bundle.tmp });
  if (!first) return;
  // Watch mode: a rerun tests the edit that caused it.
  project.onTestsRerun(() => copyBundle(bundle.root));
  return () => {
    globalThis[RUN] = undefined;
    bundle.remove();
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await compile(process.argv[2]);
