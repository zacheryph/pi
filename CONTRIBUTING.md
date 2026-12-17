# Working on this repository

Pi loads the TypeScript source directly: there is no build step and nothing is
published. Install development dependencies only for checks and tests.

```bash
npm run deps           # root workspaces and all registered host plugins
npm run precommit      # what CI runs for the files you changed
npm run check          # formatting, lint, type checks
npm test               # every workspace
npm run verify:bundle  # what Pi discovers, and which way packages depend
```

`npm run fix` formats, applies safe lint fixes and formats again. Run one
workspace with `npm run test:workspace -- pi-todo` (a name or directory), or
watch it with `npm run test:watch -- pi-todo`. To try one extension alone:

```bash
pi --no-extensions -e ./extensions/pi-subagent/src/index.ts
```

Agent instructions for this repository are in [AGENTS.md](AGENTS.md).

## Layout

```text
├── package.json          # bundle manifest (pi.extensions, pi.skills) + npm workspaces
├── extensions/<name>/    # one Pi extension per workspace: src/, test/, README.md
├── packages/<name>/      # shared libraries; never loaded by Pi on their own
├── skills/               # skills shipped in the bundle
├── bb-plugin/            # bb plugin for pi-bb: its own package and toolchain
├── bb-ideas/             # bb plugin for capturing ideas: its own package and toolchain
├── bb-personal-pi/       # Personal Pi, bb's Pi provider as a plugin we own: own package and toolchain
├── paseo-pi/             # Personal Pi for Paseo, Paseo's Pi provider as a plugin we own: own package and toolchain
├── paseo-attention/      # Paseo's Attention list, client code only: own package and toolchain, no Pi dependency
├── paseo-ideas/          # standalone Paseo Ideas app: own package and toolchain, no Pi dependency
├── paseo-now-playing/    # Paseo sidebar music player, ported from a bb plugin: own package and toolchain
├── test/                 # bundle scenario tests (development only)
├── docs/                 # images, bb notes, plans and roadmaps
├── scripts/              # bundle, CI, changelog and check scripts
├── .githooks/            # opt-in Git hooks (`npm run setup:hooks`): commit-msg
└── .agents/skills/       # skills for working on this repository (not in the bundle)
```

`.agents/skills/make-it-easy` and `.agents/skills/execute-roadmap` are symbolic
links into `skills/`, so the roadmap skills are there for work on this
repository too. `.claude/skills` links to `.agents/skills`.

The root `pi.extensions` lists each extension's entry point explicitly; Pi loads
each as its own extension, and helper files and tests are never loaded.
`pi.skills` loads `skills/` and any `skills/` directory an extension ships
(pi-subagent's `creating-agents`).

Every directory under `extensions/` and `packages/` is an npm workspace named
after it. TypeScript configuration, Vitest projects and the development commands
live at the root, and registering a workspace includes its source and tests.
`scripts/bundle-manifest.test.mjs` checks that every workspace is registered with
a supported test runner and that `pi.extensions` and `pi.skills` match what the
extensions declare.

Dependencies point one way: extensions import packages, never the reverse. No
package names an extension in its dependencies, `imports` or `exports` or
imports extension source, and the bb plugin and the standalone dashboard hub
reach the repository only through pi-surface. `npm run verify:bundle` checks
this (`scripts/package-boundary.mjs`).

### Imports

Each workspace's `package.json` maps `#src/*` and `#test/*` to its own modules,
and shared aliases such as `#ui`, `#surface`, `#work`, `#session-state`,
`#session-tree`, `#foundations/settings` and `#test-helpers` to workspace
packages. Those packages export TypeScript source; root `file:` dependencies
create the links for Git installs. TypeScript, Vitest, Node and Pi's loader all
use these manifests, so there are no TypeScript `paths`. Relative imports, when
needed, end in `.ts`.

Pi's own modules are dev dependencies for tests and `"*"` peer dependencies at
runtime: Pi supplies them when it loads an extension. A library's runtime
dependency goes in the root `dependencies`.

### Tooling

Oxfmt and Oxlint use one root configuration for every workspace and script.
Oxlint's type-aware rules use the native TypeScript implementation; TypeScript 7
runs the full type check, and `tsconfig.hub.json` checks the dashboard hub's
plain-Node syntax separately. Generated declarations, coverage and the lockfile
are not formatted. Tests may reference mock methods in assertions; unbound-method
checking stays on for runtime source.

Agents get the same rule from a guard: `scripts/tool-guard.mjs` blocks shell
commands that run or install Prettier, ESLint, Biome or dprint and names the
oxfmt or oxlint command to use. `.claude/settings.json` runs it as a Claude Code
PreToolUse hook and `.pi/extensions/tool-guard.ts` loads it into Pi once the
project is trusted; `npm test` covers it in `scripts/tool-guard.test.mjs`.

The root `npm run check` formats all host plugins. Root type-aware lint includes
`paseo-attention/`, `paseo-ideas/` and `paseo-now-playing/`, whose relative TypeScript imports use `.ts`; the older bb plugins
and `paseo-pi/` are excluded by `.oxlintrc.json`. Each plugin has its own type
checks and tests; the root TypeScript configuration also reaches the Personal
Pi provider through bundle scenarios.
`scripts/host-plugins.mjs` lists the host plugins, each with its host (`"bb"` or
`"paseo"`) and the packages it may reach; precommit, `npm run deps`, the stats
and the package boundary read every entry, and `npm run setup:bb` installs those
whose host is bb, so a new plugin needs one entry there.

### Paseo plugins

Install dependencies with `npm run deps`, then register the desired plugin with
your installed Paseo CLI. Paseo compiles its source; no plugin build is needed.
`setup:bb` installs only bb plugins.

```bash
paseo plugin install /absolute/path/to/checkout/paseo-attention
paseo plugin install /absolute/path/to/checkout/paseo-ideas
paseo plugin install /absolute/path/to/checkout/paseo-pi
paseo plugin install /absolute/path/to/checkout/paseo-now-playing
npm run typecheck --prefix paseo-attention
npm test --prefix paseo-attention
npm run typecheck --prefix paseo-ideas  # server and native client TypeScript configs
npm test --prefix paseo-ideas
npm run typecheck --prefix paseo-pi
npm test --prefix paseo-pi
npm run typecheck --prefix paseo-now-playing
npm test --prefix paseo-now-playing
```

Now Playing's Linux tests run the real backend against
`server/backends/test/fake-playerctl.mjs`, which plays from a JSON file. Put a
`playerctl` wrapper for it first on `PATH`, with `FAKE_PLAYERCTL_STATE` naming
the file, when you start the `paseo-screenshot` harness to see the player in
Paseo with no desktop session.

Ideas works without Personal Pi. The isolated regression harness uses Paseo
0.18.2 and a scripted Pi provider with no API key; it never uses your Paseo home.

## Tests

| Kind              | Where                                                                | Use it for                                                                  |
| ----------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Unit tests        | `extensions/<name>/test/`, `packages/<name>/test/`                   | One extension or library, with a fake `ExtensionAPI` or a faux SDK session. |
| Bundle scenarios  | [`test/`](test/README.md)                                            | Behaviour that exists only when extensions run together.                    |
| Shared helpers    | [`packages/pi-test-helpers`](packages/pi-test-helpers/README.md)     | Temp dirs, themes, padding assertions, `fakePi`, `fauxSession`.             |
| Scripted model    | [`packages/pi-scripted-model`](packages/pi-scripted-model/README.md) | The whole bundle on a fake model: real tools, real subagents, no key.       |
| pi-job end to end | [`extensions/pi-job/e2e/`](extensions/pi-job/e2e/README.md)          | Real Pi over RPC with a real model; costs a cent a run.                     |

Reach for pi-test-helpers before writing a local helper; keep helpers only one
workspace needs in its own `test/`. Add a bundle scenario for new
cross-extension behaviour, asserting on tool runs and model requests, not
internals.

Pi compiles an extension's TypeScript when it loads it, which takes seconds for
the whole bundle. Workspaces whose tests open Pi sessions are listed in
`SESSION_WORKSPACES` in `vitest.config.ts`: before their tests start,
`scripts/test-bundle.mjs` copies the source once and compiles that copy once.
Every session in the run loads it, so no test waits for the compiler, and an edit
made meanwhile cannot give a later test different code. Name what a session loads
with `bundlePath("extensions/pi-todo/src/index.ts")` from pi-test-helpers, not a
path in the checkout. In watch mode each rerun copies the source again.

Do shared work like this once per run, in a global setup, not once per test. The
rules for waiting and for flaky tests are in [AGENTS.md](AGENTS.md#tests).

## CI

GitHub Actions ([`extensions.yml`](.github/workflows/extensions.yml)) runs one
repository-wide job (formatting, lint, types, scripts, registration) and a test
job per selected workspace, plus `verify:bundle` and the bundle scenarios
whenever any workspace is selected. Pull requests select the workspaces with
changes under their directory; changes to root manifests, lockfiles, `.nvmrc`,
shared TypeScript or Oxc settings, workflows or scripts select all of them.
Markdown inside a workspace (READMEs, changelogs, `docs/`) selects nothing, so
a documentation-only change runs just the repository-wide job; pi-subagent's
`agents/` profiles and any `skills/` an extension ships still count, since the
bundle loads them. Pushes to `main` test everything. Matrix selection is tested by
`node --test scripts/select-test-extensions.test.mjs`. CI reads its Node.js
version from `.nvmrc`.

Paseo plugin jobs use a matrix from `scripts/host-plugins.mjs` and run each
packaged Paseo plugin's type checks and tests. The repository job installs all
of their SDK dependencies before running root type-aware lint and type checks.

A `Check commit subjects` job runs on pull requests and fails when any commit
in the pull request has a subject that is not `type(scope): description` (see
[Commit subjects](#commit-subjects)).

`npm run precommit` (`scripts/precommit.mjs`) uses the same selection locally.
It compares with the merge base of `origin/main`, and counts commits, staged and
unstaged edits and untracked files. It also checks the subject of every commit
on the branch since that merge base. It adds a host plugin's type check and tests
when the plugin or a package it reaches changed (`bb-plugin/`: `packages/pi-surface/`). Every step runs even after
one fails, and a summary lists the results. `--dry-run` prints the plan,
`--base <ref>` changes the comparison and `--all` runs everything.

## Screenshots

Terminal README images are real Pi sessions on the scripted model, rendered to PNG:

```bash
node .agents/skills/tui-screenshot/scripts/docs-images.mjs            # all of docs/images/
node .agents/skills/tui-screenshot/scripts/docs-images.mjs todo-browser  # one
```

Each image's scenario is in
[`.agents/skills/tui-screenshot/scenarios/docs/`](.agents/skills/tui-screenshot/scenarios/docs/).
The [`tui-screenshot`](.agents/skills/tui-screenshot/SKILL.md) skill covers
one-off terminal shots and [`bb-screenshot`](.agents/skills/bb-screenshot/SKILL.md)
the bb integration (`docs/images/bb/`). The
[`paseo-screenshot`](.agents/skills/paseo-screenshot/SKILL.md) skill captures
Paseo's actual native web UI (`docs/images/paseo/`), including Ideas desktop and
phone screens. The TUI image generator does not generate those host screenshots.

Repeatable Ideas server regressions use new, private work directories and stop
their own daemons even when an assertion fails:

```bash
node .agents/skills/paseo-screenshot/scripts/ideas-server.mjs --port 38774 --out /tmp/ideas-server.json
node .agents/skills/paseo-screenshot/scripts/ideas-launch.mjs --port 38775 --out /tmp/ideas-launch.json
node .agents/skills/paseo-screenshot/scripts/ideas-ui.mjs --port 38774 --out /tmp/ideas-ui.json
```

All accept `--work <new-directory>` to choose their isolated home and SDK
install. The launch probe checks concurrent clients, lost replies and recovery
after a graceful restart; it does not simulate a power failure. Unit tests cover
storage write failures separately. The UI scenario captures readable desktop
and phone examples beside its JSON report; `--theme light` selects light mode.
See the screenshot skill for the baseline host contract probe, browser options
and cleanup guarantees.

## Adding an extension

Use the [`new-extension`](.agents/skills/new-extension/SKILL.md) skill: its script
scaffolds the workspace and registers it. To bring in a third-party extension,
use [`import-extension`](.agents/skills/import-extension/SKILL.md): its first
commit is a verbatim copy of upstream, verified by tree hash, and the
changelog's **Initial import** entry records where it came from. Either way, add
a row to the root README's extension table and write the extension's README the
way the others are written (see [AGENTS.md](AGENTS.md#readmes)). To show an
extension's state in the dashboard and bb, use the
[`surface-view`](.agents/skills/surface-view/SKILL.md) skill.

## Commit subjects

Commit subjects are `type(scope): description`, as in
`feat(pi-git): retire worktrees once their pull requests have merged`. The
types are `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`,
`chore`, `style` and `revert`; the optional scope names the workspace or
directory changed (`pi-git`, `bb-plugin`, `skills`), several comma-separated,
and `!` before the colon marks a breaking change. Subjects Git writes itself
(`Merge …`, `Revert "…"`, `fixup! …`) pass as they are.

[`scripts/commit-subject.mjs`](scripts/commit-subject.mjs) holds the rule, and
four places run it:

| Where                 | What it checks                                                     |
| --------------------- | ------------------------------------------------------------------ |
| `npm run precommit`   | every commit on the branch since the merge base with `origin/main` |
| CI, on pull requests  | every commit in the pull request                                   |
| the tool guard        | `git commit -m …` from Claude Code or Pi, before the commit exists |
| the `commit-msg` hook | each commit, once enabled with `npm run setup:hooks` in a clone    |

The tool guard checks only messages written out literally (a quoted string or a
`$(cat <<'EOF' … EOF)` heredoc); `-F`, variables and editors go through the hook
and CI. Run the check on its own with
`node scripts/commit-subject.mjs --base origin/main`.

## Changelogs

The [Weekly changelogs workflow](.github/workflows/changelogs.yml) runs every
Monday at 09:17 UTC (or with **Run workflow**) and opens or updates one PR on
`automation/weekly-changelogs` with a `CHANGELOG.md` for every extension and
package workspace. No new entries means no PR. Feature and fix PRs leave
changelogs alone; write descriptive commit subjects instead.

Each entry is one bullet: the UTC commit date, the commit subject, and a link to
the merged PR that introduced it (a commit link for direct commits). Any change
inside a workspace counts, except its `CHANGELOG.md`; root-only changes are not
attributed to workspaces. Merge wrapper commits are left out, and so are commits
of type `docs`, `test` and `ci` (`SKIPPED_TYPES` in
`scripts/update-changelogs.mjs`): they do not change what a workspace does.

Each changelog carries a hidden `changelog:through` checkpoint, so a run covers
everything since that commit, even after missed weeks or a manual edit. Keep the
checkpoint when correcting an entry. An open update PR is regenerated from the
default branch on each run. Logs without a checkpoint are rebuilt from full
history, following directory renames; hand-written entries are replaced, but
the **Initial import** entry is kept whole. To rebuild checkpointed logs on
purpose, run `node scripts/update-changelogs.mjs --rebuild` with
`GITHUB_REPOSITORY` and `GH_TOKEN` set, from a checkout of the default branch.
Invalid checkpoints or failed PR lookups stop generation without writing.

The workflow needs **Settings → Actions → General → Workflow permissions →
Allow GitHub Actions to create and approve pull requests**. It uses
`GITHUB_TOKEN`; GitHub may ask you to approve workflows on the generated PR
before its checks run.
