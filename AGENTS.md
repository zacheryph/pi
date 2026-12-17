# Repository instructions

A bundle of Pi extensions. Pi loads the TypeScript source straight from this
checkout: there is no build step and nothing is published.

| Path                       | What lives there                                                                   |
| -------------------------- | ---------------------------------------------------------------------------------- |
| `extensions/<name>/`       | One Pi extension per npm workspace, registered in the root `pi.extensions`         |
| `packages/<name>/`         | Shared libraries (pi-surface, pi-ui, pi-work, …); Pi never loads them on their own |
| `skills/`                  | Skills shipped in the bundle                                                       |
| `bb-plugin/`               | The bb plugin for pi-bb: its own package and toolchain, not a workspace            |
| `bb-ideas/`                | The Ideas bb plugin (capture, Ideas page, start a thread): own package, no Pi      |
| `bb-personal-pi/`          | Personal Pi: bb's Pi provider imported as a plugin we own, with its own package    |
| `paseo-pi/`                | Personal Pi for Paseo: Paseo's Pi provider as a plugin we own, its own package     |
| `paseo-attention/`         | Paseo's Attention list, read from agent metadata any plugin writes; no Pi          |
| `paseo-ideas/`             | Standalone Paseo Ideas app: capture, drafts and agent launch; own package, no Pi   |
| `paseo-now-playing/`       | Paseo sidebar music player, ported from a bb plugin; own package, no Pi            |
| `scripts/host-plugins.mjs` | The host plugins (bb, Paseo), with the packages each may reach; tooling reads it   |
| `test/`                    | Bundle scenario tests: behaviour that exists only when extensions run together     |
| `.agents/skills/`          | Skills for working on this repository (also `.claude/skills/`); not in the bundle  |

`CONTRIBUTING.md` has the layout, import aliases, tests and CI in full; the
root `README.md` has the diagrams of how the extensions fit together.

## Before you commit

```bash
npm run precommit                     # what CI runs for your changes
```

It compares the branch, staged and unstaged edits and untracked files with
`origin/main` and runs what CI would for them: `npm run check` and the script
tests, the tests of each workspace you changed (or all of them, after a change
to `packages/`, `scripts/` or root config; a workspace's Markdown docs alone
select none), `npm run verify:bundle` whenever a
workspace is selected, and each host plugin's own `npm run typecheck` and `npm test`
when it or a package it reaches changed. It runs every step, then lists which failed.
`--dry-run` lists the steps, `--base <ref>` compares with another ref, `--all`
runs everything. The single commands still work: `npm run check`,
`npm run test:workspace -- <name>`, `npm run verify:bundle`.

Node.js 24 (`.nvmrc`). New cross-extension behaviour gets a scenario in `test/`
(see `test/README.md`).

Always disable GPG signing explicitly for every commit; do not change global Git
signing settings:

```bash
git -c commit.gpgsign=false commit ...
```

## Tests

- **Raise repeated work.** When something happens N times that could happen once
  (every test compiles the bundle, every job downloads the same packages, each
  test fetches the same URL or starts the same server), tell the user: what
  repeats, how often, what it costs and how to do it once. Raise it even when it
  has nothing to do with your task; never work around it silently.
- **One run tests one version of the code.** Files can change while tests run,
  so tests that read the source at different times may not test the same thing.
  Load extensions into Pi sessions through `bundlePath` (pi-test-helpers), which
  gives every test in a run the same compiled copy, and do not edit files while
  `npm run precommit` runs: it fails when they change.
- **Wait for the result, not for an amount of time.** Poll until what you need is
  there and stays there (`waitFor`, `vi.waitFor`). Never count event-loop turns or
  sleep for a guess, and never shorten a real timeout to one the work has to beat.
- **A flaky test is a bug.** Re-run it alone once. If it passes, find the cause
  and fix it, or report it to the user with the error. Do not run it in a loop
  without asking, and do not hand "known flakes" to another agent to re-run.

## Commit subjects

Every commit subject is `type(scope): description`. Each one becomes a
changelog entry for every workspace it touches, except `docs`, `test` and `ci`
commits, so pick the type honestly and make the description say what changed:

```text
feat(pi-git): retire worktrees once their pull requests have merged
fix(bb-plugin): keep the context row's inset when it wraps
docs: explain the commit subject check in CONTRIBUTING.md
```

- **type**: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`,
  `chore`, `style` or `revert`, in lowercase.
- **scope**: the workspace or directory you changed, as its directory is named
  (`pi-git`, `pi-surface`, `bb-plugin`, `bb-ideas`, `bb-personal-pi`, `paseo-pi`, `paseo-attention`, `paseo-ideas`, `paseo-now-playing`, `skills`,
  `scripts`);
  several are comma-separated, and a change across the whole repository has
  none. Add `!` before the colon for a breaking change.
- **description**: lowercase, imperative, no trailing period.

`scripts/commit-subject.mjs` checks this in `npm run precommit` (every commit
since `origin/main`), in CI on pull requests, in the tool guard (it blocks
`git commit -m` with a bad subject) and in an opt-in `commit-msg` hook
(`npm run setup:hooks`). Reword a commit that fails with `git commit --amend`
or `git rebase -i` before pushing.

## Pull requests

When you are asked to write or change anything in this repository (code,
tests, docs, skills, agent profiles, config), finish by opening a pull request
without asking first: run the checks above, commit, push the branch and open
the PR. Say in its description what you changed and which checks passed. A
follow-up change to work whose PR is still open goes on that PR's branch. Ask
first only when the request is a question with no change to make, or it says
not to open one.

## Formatting and linting

Oxfmt formats and Oxlint lints, with one root config each (`.oxfmtrc.json`,
`.oxlintrc.json`). Never run Prettier, ESLint, Biome or dprint, and never
install them: they rewrite files to another style and leave unrelated diffs.

```bash
npm run fix                           # oxfmt, safe oxlint fixes, oxfmt again
npx oxfmt --write <paths>             # format only these files
```

`npm run fix` is safe repository-wide: CI keeps every file formatted, so it only
changes what you touched. Run `npm install --ignore-scripts` first if
`node_modules` is missing, so the pinned versions run. A guard
(`scripts/tool-guard.mjs`) blocks the other tools from shell commands, as a
Claude Code hook (`.claude/settings.json`) and a project-local Pi extension
(`.pi/extensions/tool-guard.ts`).

## Extension runtime rules

Every subagent is a full Pi session in the same process that loads every
extension again. So, in any extension:

- Keep state in the factory's closure, never in module scope: a same-cwd child
  may share the parent's module instance. Never put a bare object on
  `globalThis`; cross-session services go through `treeService` from
  `pi-session-state` or `#session-tree`.
- Persist with `pi.appendEntry` and rebuild on `session_start` and
  `session_tree` with `readEntries`, so `/tree`, resume, reload and compaction
  work. State the model saw in tool results comes back after compaction through
  one `restoreCard`.
- Never add a message to every request from a `context` handler: it breaks
  prompt caching. Write a hidden `pi.sendMessage(…, { triggerTurn: false })`
  note when state changes instead.
- Guard UI with `ctx.hasUI`; re-read `ctx` from each event, since a captured one
  goes stale after reload. Command output goes through `userOutput` from
  `pi-foundations`, so RPC hosts such as bb see it.
- Settings are declared once with `defineSettings` (`pi-foundations`); never
  read a settings file yourself.
- Tools keep output bounded and set `annotations.readOnlyHint` when they only
  read. Anything a session waits on is a `pi-work` item, not a poll.
- What other UIs should show is a `pi-surface` view or action, defined on
  `session_start` and disposed on `session_shutdown` (the `surface-view` skill).

## Terminal UI spacing

Always buffer content away from terminal edges and panel borders: reserve at least
one space on both horizontal sides of list items and other body rows. Match the
subagent widget's inset; full-width header rules and border chrome may span the
available width. Subtract padding before layout/truncation, and render blank body
rows when the width cannot fit both padding spaces plus content. Cover narrow
widths and ANSI/wide Unicode text in rendering tests.

## bb plugin spacing

In `bb-plugin/`, match bb's own chrome: the content a slot draws inside a bb
card (stack card bodies, context row segments) uses bb's 12px inset, so icons
and text line up with bb's header. Check a layout change in real bb with the
`bb-screenshot` skill: `bb-shot.mjs --expand --check` must pass.

## READMEs

READMEs show before they explain. The root `README.md` is the welcome: what the
bundle gives you, one table row per extension, skill and library, and diagrams
of how they fit. Development material belongs in `CONTRIBUTING.md`, not there.

An extension's README opens with one or two sentences on what the user gets, a
screenshot, and an `## At a glance` list of what you see, what you type and what
the agent calls. Reference material (schemas, events, internals) follows. A
library's README opens with its interface instead: the calls to make, a short
code sample, and a diagram when data moves through it.

- Terminal images come from `.agents/skills/tui-screenshot/scripts/docs-images.mjs`;
  native bb and Paseo images use their respective screenshot skills. When a change
  alters what an image shows, regenerate it in the actual host.
- When imports between workspaces change, update the root README's "Who
  imports what" table and diagrams.
- No per-workspace install or development sections: commands live in
  `CONTRIBUTING.md`. Vendored READMEs lose upstream install steps, badges and
  release notes.

## Extension commands

Prefix every slash command an extension registers with the extension's name
less the `pi-` prefix: `pi-subagent` registers `/subagent:agents` and
`/subagent:settings`, `pi-git` registers `/git:prs`. An extension's main command
may be the bare name (`/stash`, `/todo`); every other command is
`<name>:<action>`. Command names are lowercase.
`npm run verify:bundle` enforces this. The only exception, `pi-system-insights`
using `/system:*`, is listed in `scripts/command-names.mjs`.

`packages/pi-work` is a library, not an extension, and registers one command of
its own, `/work:wake`, through whichever extension provides the session's root
work host. It is registered at `session_start`, so the bundle check does not see
it.

## Package boundaries

Packages never depend on or import extensions: no extension in a package's
dependencies, `imports` or `exports`, and no relative import into `extensions/`.
Extensions publish state for displays as `pi-surface` views and actions;
host plugins reach only the packages `scripts/host-plugins.mjs` lists for them
(`bb-plugin/`: `pi-surface`), and the standalone dashboard hub only `pi-surface`. `npm run verify:bundle` enforces this
(`scripts/package-boundary.mjs`).

## Vendored extensions

Vendored code is ours. Upstream is recorded only so we know where the code came
from; syncing with it is not a goal. Change a vendored extension as freely as
first-party code, shaped by what is best for the code. Do not weigh, mention or
avoid changes because of upstream sync cost, divergence from upstream, or
contributing changes back.

Import with the `import-extension` skill and its script: the first commit is a
verbatim copy of upstream, verified by tree hash; integration and changes follow
in later commits. The oldest `CHANGELOG.md` entry, `## Initial import`, holds
provenance: source, directory, pinned commit, tree hash when available, version,
license, import date when known, and any pinned source changelog link. Write it
once during integration; keep license files. Do not create separate provenance,
upstream issue, sync-tracking, or upstream comparison files.

## Changelogs

A weekly workflow maintains `CHANGELOG.md` for every registered workspace under
`extensions/` and `packages/`, creating missing logs from Git history. Do not
edit changelogs in feature or fix PRs. Preserve `changelog:through` and the
complete Initial import entry, including during a full rebuild. See
[CONTRIBUTING.md](CONTRIBUTING.md#changelogs) for checkpoint and workflow details.

## Skills

Skills in `skills/` ship in the same bundle as every extension in this repository,
so their tools are always available. Refer to them directly (`todo_upsert`, `subagent_start`,
`stash_put`, `job_watch`); do not write "if a subagent tool is available". Keep
conditional wording only for tools from packages outside this repository.

Skills for working on this repository, in `.agents/skills/`:

| Skill              | Use it to                                                                 |
| ------------------ | ------------------------------------------------------------------------- |
| `new-extension`    | Scaffold and register a first-party extension, or add a shared package    |
| `import-extension` | Bring in a third-party extension or bb plugin as a verbatim first commit  |
| `surface-view`     | Publish an extension's state or actions so the dashboard and bb show them |
| `tui-screenshot`   | Screenshot the TUI on a scripted model; regenerate the README images      |
| `bb-screenshot`    | Run a private bb with the plugin, screenshot it and check its insets      |
| `paseo-screenshot` | Run a private Paseo with Pi on the scripted model; screenshot its web UI  |

`make-it-easy` and `execute-roadmap` ship in `skills/` and are also linked into
`.agents/skills/`, so agents working on this repository plan and carry out
roadmaps in `docs/roadmaps/` with them even when the bundle is not installed.
Edit them in `skills/`; Pi loads the same file only once.
