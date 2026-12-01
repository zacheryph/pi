import { createHash } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";

const statePath = (root) => join(root, "node_modules", ".pi-bundle-setup.json");

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
}

export function readSetupState(root) {
  const state = readJson(statePath(root));
  if (state?.version === 1) return state;
  return { version: 1, dependencies: {}, pi: {}, bb: {} };
}

export function writeSetupState(root, state) {
  const path = statePath(root);
  writeFileSync(`${path}.tmp`, JSON.stringify(state));
  renameSync(`${path}.tmp`, path);
}

export function fingerprint(root, files, values = []) {
  const hash = createHash("sha256").update(JSON.stringify(values));
  for (const path of files.sort()) {
    const file = join(root, path);
    hash.update(JSON.stringify(path));
    if (existsSync(file)) hash.update(createHash("sha256").update(readFileSync(file)).digest());
  }
  return hash.digest("hex");
}

const ignoredDirs = new Set([".git", "dist", "node_modules", "coverage", "test", "docs"]);
const ignoredFiles = new Set(["README.md", "CHANGELOG.md", ".gitignore"]);

export function sourceFiles(root, path) {
  const info = statSync(join(root, path), { throwIfNoEntry: false });
  if (!info) return [];
  if (info.isFile()) return [path];
  if (!info.isDirectory()) return [];
  return readdirSync(join(root, path), { withFileTypes: true }).flatMap((entry) => {
    const child = join(path, entry.name);
    if (entry.isDirectory() && !ignoredDirs.has(entry.name)) return sourceFiles(root, child);
    if (entry.isFile() && !ignoredFiles.has(entry.name)) return [child];
    return [];
  });
}

export function dependencyInputs(command, root, localDirs) {
  const relativeDir = relative(root, command.cwd);
  const files = [
    ".npmrc",
    join(relativeDir, "package.json"),
    join(relativeDir, "package-lock.json"),
    ...localDirs.map((dir) => join(dir, "package.json")),
  ];
  if (relativeDir) files.push(join(relativeDir, ".npmrc"));
  return fingerprint(root, files, [
    command.args,
    process.version,
    process.platform,
    process.arch,
    process.env.NODE_ENV,
    process.env.npm_config_user_agent,
    process.env.npm_config_omit ?? process.env.NPM_CONFIG_OMIT,
    process.env.npm_config_include ?? process.env.NPM_CONFIG_INCLUDE,
  ]);
}

export function installedDependencies(directory) {
  const path = join("node_modules", ".package-lock.json");
  const lock = readJson(join(directory, path));
  if (!lock?.packages) return undefined;
  // The hidden npm lock lists the installed platform's packages, including links.
  if (Object.keys(lock.packages).some((name) => !existsSync(join(directory, name, "package.json"))))
    return undefined;
  return fingerprint(directory, [path]);
}
