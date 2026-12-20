/**
 * Homebase: one directory with a directory for each project.
 *
 *     homebase/
 *     ├── AGENTS.md                 how to create, park and manage projects
 *     └── projects/<slug>/AGENTS.md what the project is for, and the repositories it works in
 *
 * The files are the state: agents and people edit them, and every read takes them as they are.
 */
import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";

import type { Homebase, Project } from "../shared/rpc.ts";

const GUIDE = "AGENTS.md";
const PROJECTS = "projects";
/** As much of a project's AGENTS.md as is read for its name, purpose, repositories and status. */
const READ_CHARS = 64 * 1024;
const MAX_REPOS = 20;

/** The setting as a path: absolute, with `~` as the user's home. */
export function homebaseDirectory(setting: string, home = homedir()): string {
  const path = setting === "~" || setting.startsWith("~/") ? join(home, setting.slice(1)) : setting;
  if (!isAbsolute(path))
    throw new Error("The Homebase directory must be absolute or start with ~/");
  return resolve(path);
}

/** The code of a failed file operation. */
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;

const textOf = async (path: string): Promise<string | undefined> => {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  }
};

/** What a project's AGENTS.md says of it; a directory without one still goes by its name. */
export function readProject(slug: string, directory: string, guide = ""): Project {
  const lines = guide
    .slice(0, READ_CHARS)
    .split(/\r?\n/)
    .map((line) => line.trim());
  const name =
    lines
      .find((line) => /^# +\S/.test(line))
      ?.slice(2)
      .trim() || slug;
  const parked = lines.some((line) => /^(?:[-*] +)?\**status\**:\** *parked\b/i.test(line));
  const repos: string[] = [];
  let purpose = "";
  let section = "";
  for (const line of lines) {
    const heading = /^#{1,6} +(.+)$/.exec(line);
    if (heading) {
      section = line.startsWith("# ") ? "" : heading[1]!.toLowerCase();
      continue;
    }
    if (!line) continue;
    if (!section && !purpose && !/^(?:<!--|\**status\**:)/i.test(line)) purpose = line;
    const item = section.startsWith("repo") ? /^[-*] +(.+)$/.exec(line)?.[1] : undefined;
    // `~/src/api`, `` `~/src/api` `` or `~/src/api: the HTTP service`: the path alone.
    const path = item && (/`([^`]+)`/.exec(item)?.[1] ?? item.split(/:? /, 1)[0]!);
    if (path && repos.length < MAX_REPOS) repos.push(path);
  }
  return { slug, directory, name, purpose, repos, parked };
}

export async function readHomebase(directory: string): Promise<Homebase> {
  const root = join(directory, PROJECTS);
  let names: string[];
  try {
    names = (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return { directory, ready: false, projects: [] };
    throw error;
  }
  const projects = await Promise.all(
    names.map(async (slug) => {
      const path = join(root, slug);
      return readProject(slug, path, await textOf(join(path, GUIDE)));
    }),
  );
  projects.sort((a, b) => Number(a.parked) - Number(b.parked) || a.name.localeCompare(b.name));
  return { directory, ready: true, projects };
}

/** A file is written only where there is none. */
const writeNew = async (path: string, text: string) => {
  try {
    await writeFile(path, text, { flag: "wx" });
  } catch (error) {
    if (codeOf(error) !== "EEXIST") throw error;
  }
};

export async function setUpHomebase(directory: string): Promise<Homebase> {
  await mkdir(join(directory, PROJECTS), { recursive: true });
  await writeNew(join(directory, GUIDE), HOMEBASE_GUIDE);
  // Its own repository, so projects have a history; without git it works the same.
  if (!(await stat(join(directory, ".git")).catch(() => undefined)))
    await promisify(execFile)("git", ["init", "--quiet"], { cwd: directory }).catch(
      () => undefined,
    );
  return readHomebase(directory);
}

/** `Kafka access!` → `kafka-access` */
export const slugOf = (name: string): string =>
  name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");

export async function createProject(
  directory: string,
  { name, purpose }: { name: string; purpose: string },
): Promise<Project> {
  const slug = slugOf(name);
  if (!slug) throw new Error("A project's name needs a letter or a digit");
  const path = join(directory, PROJECTS, slug);
  try {
    await mkdir(path);
  } catch (error) {
    if (codeOf(error) === "EEXIST") throw new Error(`There already is a project "${slug}"`);
    if (codeOf(error) === "ENOENT") throw new Error("Homebase is not set up yet");
    throw error;
  }
  const line = (text: string) => text.replace(/\s+/g, " ").trim();
  const guide = projectGuide(line(name), line(purpose));
  await writeFile(join(path, GUIDE), guide, { flag: "wx" });
  return readProject(slug, path, guide);
}

/** Where a new workspace starts, and its project's name: a project, or Homebase itself. */
export async function workspaceStart(
  directory: string,
  slug: string | null,
): Promise<{ path: string; name: string }> {
  const { ready, projects } = await readHomebase(directory);
  if (!ready) throw new Error("Homebase is not set up yet");
  if (slug === null) return { path: directory, name: "Homebase" };
  const project = projects.find((each) => each.slug === slug);
  if (!project) throw new Error(`There is no project "${slug}" in Homebase`);
  return { path: project.directory, name: project.name };
}

const projectGuide = (name: string, purpose: string) => `# ${name}

${purpose || "<!-- What this project is for, in one line -->"}

Status: active

## Repos

<!-- One per line, such as: - ~/src/api: the HTTP service -->

## Notes
`;

const HOMEBASE_GUIDE = `# Homebase

One directory for each project, under \`projects/\`. A project is a goal with its own
instructions, skills and notes. It can last weeks or have no end, and it can work in
several repositories; their code stays where it is.

## A project

- \`projects/<name>/AGENTS.md\`: the title, what the project is for in one line, a
  \`Status: active\` or \`Status: parked\` line, and a \`## Repos\` list with a path on each line.
- \`projects/<name>/.agents/skills/\`: skills only this project needs.

Create a project by copying that shape. Park one by setting \`Status: parked\`; do not
delete its directory. Keep what a later session needs to know in the project's \`AGENTS.md\`.

## Working from a project

- Sessions start in the project's directory, and several can share it. Never change a
  repository's own checkout: make a worktree for every change.
- The current repository is Homebase, so always name the one you mean: \`repo\` in
  \`git_worktree_create\`, \`repos\` in a subagent's \`handoff.worktree\`.
- A subagent in a worktree does not read the project's \`AGENTS.md\`. Put what it needs to
  know in its prompt.
`;
