---
name: import-extension
description: Import a third-party Pi extension into extensions/, or a bb or Paseo plugin to the repository root, as editable source we own. A script makes the first commit a verbatim copy of one upstream commit (or one directory of it), verified by Git tree hash, then prepares the integration changes for review; --dry-run checks the tree hash without committing. Use when bringing an extension, a bb plugin or Paseo source (such as its Pi provider) from GitHub, npm's source repository or a local clone into this repository.
---

# Import an extension

An imported extension lives in `extensions/<name>/` as plain source we own from
then on: no submodule, no nested `.git`, no npm runtime dependency. Upstream is
recorded only as provenance (see `AGENTS.md`). A host plugin is imported the
same way under a `bb-<topic>` or `paseo-<topic>` name: it lands in `<name>/` at
the repository root beside `bb-plugin/`, with its own package and toolchain (see
[bb plugins](#bb-plugins) and [Paseo plugins](#paseo-plugins)).

The point is a clean history:

1. **Import commit:** upstream's tree exactly as it is at one commit. Nothing
   added, removed or edited. Its tree hash equals upstream's, so anyone can
   check it.
2. **Integration commit:** everything that makes it part of the bundle.
3. **Later commits:** behaviour changes with descriptive commit subjects;
   the weekly workflow records them in `CHANGELOG.md`.

## 1. Run the script

From the repository root, with nothing staged:

```bash
node .agents/skills/import-extension/scripts/import.mjs pi-<topic> \
  --source https://github.com/<owner>/<repo> --ref <full sha>
```

| Option            | Effect                                                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `--source`        | Git URL or local repository. Required.                                                                                        |
| `--ref`           | Commit, tag or branch to import; recorded as a full SHA. Default: the default branch's `HEAD`.                                |
| `--subdir`        | The directory to import: a package in a monorepo, or any source directory for a Paseo plugin. Its tree is what gets compared. |
| `--after`         | Register after that extension in `pi.extensions` (load order). Default: last. Not for host plugins.                           |
| `--allow-license` | Accept a license other than MIT, ISC, Apache-2.0, BSD or 0BSD, after you read it.                                             |
| `--trailer`       | Repeatable `"Key: value"` line appended to the import commit, such as a `Co-Authored-By` line.                                |
| `--no-install`    | Skip `npm install --ignore-scripts`; the lockfile is then stale until you run it.                                             |
| `--dry-run`       | Run every check, stage the copy and compare tree hashes, then unstage and remove it. Commits nothing.                         |

It checks everything before writing: name format, an existing directory or
workspace, staged changes, a license file and an accepted license, submodules,
and a `pi.extensions` entry in upstream's `package.json` (a `bb` manifest for
a bb plugin). Then it:

- writes each upstream blob byte for byte with its mode (symlinks and executable
  bits included), stages it with `git add -f` so no `.gitignore` drops a tracked
  file, and **commits only if `git write-tree --prefix=extensions/<name>/` equals
  upstream's tree hash**;
- leaves these integration changes uncommitted: removes upstream's `.github/`
  and lockfiles, copies the nearest license above the imported directory into
  it when it has none (recorded in `CHANGELOG.md` as copied, outside the
  verified tree), marks `package.json` private without `publishConfig`, writes
  provenance in the `CHANGELOG.md` Initial import entry, registers the
  workspace and its `pi.extensions` entries in the root `package.json`, and
  runs `npm install --ignore-scripts`;
- prints what is left to do.

Try it with `--dry-run` first: it prints upstream's tree hash, confirms the
staged copy has the same one, lists what a real run would change, and leaves the
repository as it was.

Do not run the imported code yet. Its tests and scripts are third-party code, so
read them first.

## 2. Finish the integration commit

Work through the script's list. It usually includes:

- Upstream files it flagged for review (a nested `AGENTS.md`, `.pi/`, and so
  on): keep or remove each.
- The root TypeScript and Vitest projects include registered workspaces
  automatically. Keep development scripts and configs at the root; migrate any
  necessary upstream test setup to the shared tooling, and fix type errors in
  the code.
- Dependencies: Pi packages stay `"*"` peer dependencies; drop dev tools the
  root provides; move runtime dependencies to the root `dependencies` (a Git
  install of the bundle installs only those); replace `catalog:` and
  `workspace:` versions.
- An entry point that is build output: point the root `pi.extensions` entry at
  the TypeScript source, since the bundle has no build step.
- `scripts/verify-bundle.mjs`: assert its tools and commands.
- Root `README.md`: a row in the extension table and a line under License.
- The extension's `README.md`: put an **At a glance** section first (see
  `AGENTS.md`, "READMEs"), link `CHANGELOG.md#initial-import` once with a
  warning not to install the published package too, and remove upstream's npm
  install instructions, badges, release steps and related-project lists.
- Remove separate upstream provenance, issue, sync-tracking, and comparison
  documents, and fix references to them. Retain license files and useful local
  architecture docs, runtime limitations, and regression tests. Describe
  integration changes in the PR; the weekly workflow records the commits.

Then run `npm run precommit` (check, the new workspace's tests and
`verify:bundle`), and commit with `git -c commit.gpgsign=false
commit`. If you can't run the imported code, say so and rely on CI; never call it
verified without seeing it pass.

## bb plugins

Name it `bb-<topic>`; upstream's `package.json` must carry a `bb` manifest. The
import commit is the same verbatim, tree-checked copy. The integration differs:

- It keeps the plugin's `tsconfig.json`, `vitest.config.ts` and `scripts`:
  precommit runs its own `npm run typecheck` and `npm test`, as for
  `bb-plugin/`. It still removes upstream CI and foreign lockfiles.
- It registers the directory in `scripts/host-plugins.mjs` with `host: "bb"`
  and `reaches: []`, not in the root workspaces or `pi.extensions`, and installs
  nothing.
- Replace `workspace:` and `catalog:` versions with published ones, copy any
  unpublished monorepo source the plugin imports into it, then run
  `npm install --ignore-scripts` in its directory and commit the lockfile.
- No `verify-bundle.mjs` assertions; check it loads in real bb with the
  `bb-screenshot` harness or `bb plugin install`.

## Paseo plugins

Name it `paseo-<topic>`. A Paseo plugin may start as any directory of upstream's
source, not only a package: Paseo's own Pi provider lives inside
`@getpaseo/server`, for example. So `--subdir` may point inside a monorepo
package, there is no manifest check, and the directory needs no `package.json`
of its own:

```bash
node .agents/skills/import-extension/scripts/import.mjs paseo-pi \
  --source https://github.com/getpaseo/paseo --ref v0.18.2 \
  --subdir packages/server/src/server/agent/providers/pi --dry-run
```

- The import commit holds exactly that directory, so its tree hash equals
  `git rev-parse <ref>:<subdir>` upstream. Nothing outside it goes in that
  commit.
- The license usually sits higher up. The integration copies the nearest one
  above the directory (`packages/server/LICENSE` here), and the `License` row
  of the Initial import entry names where it came from.
- Name, version and license come from the nearest `package.json` above the
  directory; the entry records it as the enclosing package.
- It registers the directory in `scripts/host-plugins.mjs` with
  `host: "paseo"`, `reaches: []` and, when the directory has no `package.json`
  of its own, `inert: true`, and installs nothing. An inert plugin is left out
  of precommit, `npm run deps` and the package boundary until it has a package.
- The integration writes the plugin's `package.json` (private, its own
  `typecheck` and `test` scripts) and its `paseo-plugin.json` manifest, drops
  `inert: true` (a script test fails while a plugin has a `package.json` and the
  flag, or the reverse), copies in or replaces what the code imports from
  outside the directory, and installs its dependencies as for a bb plugin.
- Pass the GitHub URL as `--source`, not a local clone: the entry records the
  source as given.

## The initial entry

Use `## Initial import` as the oldest entry in `CHANGELOG.md`. Record the source,
directory, pinned revision, verified tree hash, version, license, import date and
import commit, plus the pinned source changelog link when available. Leave unknown
historical import dates unspecified. Keep license notices in their original files.
Do not add a checkpoint pointing at a topic-branch commit: it may disappear when
the PR is squash-merged. The first weekly run adds its checkpoint from main.

Keep this entry intact. Subsequent entries come from the weekly workflow; do not
edit the changelog in feature or fix commits. The generator preserves the entire
Initial import entry, including nested headings, on incremental runs and rebuilds.

## The PR

Give the source, SHA and tree hash, say the first commit is the verbatim copy
and that `git rev-parse <import commit>:extensions/<name>` reproduces the tree
hash, and list the integration changes. Behaviour changes go in later commits,
ideally a later PR.
