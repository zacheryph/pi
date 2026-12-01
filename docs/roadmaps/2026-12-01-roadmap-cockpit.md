# A roadmap cockpit: plans, tasks, worktrees and pull requests in one view

Status: draft · Updated: 2026-12-01

Mode: full workflow. The work touches several workspaces (a new extension,
pi-todo, pi-surface and its renderers, two skills) and the obvious approach
would scrape prose formats that nobody has pinned. Phases 1–4 are written; the
goal brief and the option are **not confirmed yet**, so the roadmap below is
the recommended option detailed for review, not a decision. Every question is
listed under [Open questions](#open-questions).

## Goal brief

**Stated request:** A `pi-roadmap` extension (or a pi-todo view) that parses
`docs/roadmaps/*.md` into a pi-surface view: ordered steps, status,
dependencies, the todo that owns each step, its worktree, agents and pull
requests. `/roadmap` in the terminal, a card in bb and the dashboard. Slice 1
is read-only; slice 2 adds actions (**Continue**, **Open step**, **Open PR**).

**True goal:** Coming back to a roadmap after a day, a reload or a compaction
starts from "look at the roadmap", not "ask the agent where we were". The
roadmap document stays the plan of record; what the session knows live (which
step is running, waiting, under review) is shown beside it, joined by
structure instead of by prose in a todo description.

**Consumers:**

- You, in the terminal (`/roadmap`), in bb's Pi tab and context row, and in the
  dashboard: which roadmaps exist, how far each is, what is ready next, and for
  a step in flight its task status, agent, worktree and pull request.
- A fresh session with no ledger: it sees the document's state (landed, ready,
  blocked) even before `execute-roadmap` runs, so a `draft` or `chosen`
  roadmap is useful on its own.
- Later, possibly the model: execute-roadmap's resume could read parsed state
  instead of re-reading and diffing the document (question 5; not in scope).

**Success criteria (proposed):**

- `/roadmap` lists every roadmap under the repository's roadmap directory with
  its `Status:`, landed/total steps and the next ready step, and opens one into
  its steps with `Type`, `Depends on`, `Size` and `Landed`.
- In the session that runs execute-roadmap, each mirrored step shows its task's
  status (`pending`, `in_progress`, `waiting`, `completed`) and its links
  (agent, worktree, pull request with state), with no step↔task join done by
  reading a description.
- The same explorer appears in bb's Pi tab and the dashboard with no change to
  either renderer; a summary adds `roadmap 4/14` style counts.
- Every roadmap already in `docs/roadmaps/` parses with no warnings, and a test
  fails when a new one drifts from the template.
- Editing a roadmap (by the agent or after `git pull`) shows in the view within
  the session's next turn or the next `/roadmap`.

**Non-goals:** Editing roadmaps from the view. Replacing execute-roadmap's
reconciliation. A cross-repository or cross-machine roadmap index. Changing Pi
or bb core. A Markdown AST dependency.

**Constraints:** `AGENTS.md` runtime rules: closure state, no per-request
`context` messages, views defined on `session_start` and disposed on
`session_shutdown`, settings through `defineSettings`, every subagent loads the
extension again. The document wins over the ledger
(`skills/execute-roadmap/SKILL.md:328`).

**Open to change:** the roadmap template and the make-it-easy and
execute-roadmap skills, pi-todo (a read action), pi-surface's model and its
three renderers (pi-ui, bb-plugin, dashboard hub), a new `pi-roadmap`
extension. / **Off limits:** the content of finished roadmaps beyond what a
parser needs (question 6); pi-todo's task schema unless option C is chosen.

**Appetite (proposed):** leave it better: the template is the contract two
skills and now an extension share, so pinning it pays off beyond this view.

**Facts established from the repo:**

- Nothing reads `docs/roadmaps/` today; the only mentions of "roadmap" in code
  are test comments and one pi-git parameter description
  (`extensions/pi-git/src/index.ts:1810`).
- execute-roadmap keys each task `<prefix>-<n>` and writes
  `Roadmap: docs/roadmaps/<file> step <n>` into its description
  (`skills/execute-roadmap/SKILL.md:61`, `:63`). The prefix is chosen by the
  model and is not recorded in the document.
- Per-step state in the document is only the presence of a `**Landed:**` line
  (`skills/execute-roadmap/SKILL.md:177`); `in_progress` and `waiting` exist
  only in the session's todo ledger.
- A task has `key`, `subject`, `description`, `status`, `dependsOn` and nothing
  else (`extensions/pi-todo/src/state.ts:35`); links are joined to tasks through
  their holders (`extensions/pi-todo/src/links.ts:1`).
- pi-todo's only structured read across extensions is `todo.inspect`, which
  resolves one task's detail _blocks_ (`extensions/pi-todo/src/events.ts:7`);
  status for a list of keys is only in rendered badges
  (`extensions/pi-todo/src/ui/browser.ts:54`).
- The explorer kind already models a list that opens into detail, with tabs,
  badges, notices and `loadDetail` (`packages/pi-surface/src/model.ts:193`). bb's
  Pi tab and the dashboard render any explorer generically
  (`bb-plugin/ui/session-tab.tsx:62`), so **no new view kind is needed**.
- Explorer items carry no actions and no URLs (`packages/pi-surface/src/model.ts:162`,
  `:193`). URLs exist only on attention items
  (`packages/pi-surface/src/attention.ts:66`) and as extra, out-of-model fields
  on pi-todo's widget rows that bb reads by convention
  (`bb-plugin/ui/row-links.tsx:1`).
- The step format has drifted: `Depends on` is written `—`, `none`, `1 (same
  files)` or a list; `Size` can carry prose (`L. Split into 9a …`); `Landed`
  can wrap, name closed pull requests or say "split as allowed"; two steps use
  an ad-hoc `**Status:**` (`docs/roadmaps/2026-11-26-attention.md:498`,
  `docs/roadmaps/2026-11-17-subagent-work-lifecycle.md:655`); step ids include
  `7a`/`7b`; groups include `Follow-up`.
- No Markdown parser is a dependency anywhere in the repository (root and
  workspace `package.json`).

## Answers

| #   | Question                                                           | Recommended | Answer                                                                              | Source                                                    | Status   |
| --- | ------------------------------------------------------------------ | ----------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------- | -------- |
| 1   | Does anything read roadmap documents today?                        | —           | No                                                                                  | repo-wide search; `extensions/pi-git/src/index.ts:1810`   | resolved |
| 2   | Does pi-surface need a new view kind for a step list?              | —           | No: an explorer is a list that opens into detail, rendered by bb and the dashboard  | `packages/pi-surface/src/model.ts:193`                    | resolved |
| 3   | Is a step's in-flight state written to the document?               | —           | No: only `Landed:`; running and waiting live in the ledger                          | `skills/execute-roadmap/SKILL.md:177`                     | resolved |
| 4   | Is the step↔task join structured?                                  | —           | No: a model-chosen key prefix plus prose in the description                         | `skills/execute-roadmap/SKILL.md:61`, `:63`               | resolved |
| 5   | Can an explorer item carry a URL or an action (Open PR, Continue)? | —           | No: only attention items have a link; todo widget rows add fields outside the model | `packages/pi-surface/src/model.ts:193`, `row-links.tsx:1` | resolved |
| 6   | Can another extension read task status for a set of keys?          | —           | Not as data: `todo.inspect` returns one task's rendered blocks                      | `extensions/pi-todo/src/events.ts:7`                      | resolved |
| 7   | Confirm the goal brief, success criteria and non-goals             | As written  | —                                                                                   | —                                                         | open     |
| 8   | Which option: A, B or C?                                           | B           | —                                                                                   | —                                                         | open     |
| 9   | Explorer item = a roadmap (steps in its detail), or = a step?      | A roadmap   | —                                                                                   | —                                                         | open     |
| 10  | Where are roadmaps found?                                          | Git root    | —                                                                                   | —                                                         | open     |
| 11  | Build slice 2 (actions, links) now, or decide after slice 1?       | After       | —                                                                                   | —                                                         | open     |
| 12  | A `roadmap_status` tool for the model?                             | Not now     | —                                                                                   | —                                                         | open     |
| 13  | Rewrite irregular lines in finished roadmaps, or parse them as is? | Parse as is | —                                                                                   | —                                                         | open     |

## Inputs

| Input                          | Consumer                       | Today's source                                                        | Producer / owner                     | Problem                                                   | Recommended supply                                                                                                         |
| ------------------------------ | ------------------------------ | --------------------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Where roadmaps live            | pi-roadmap                     | Convention `docs/roadmaps/` in the make-it-easy skill                 | make-it-easy                         | "unless the project keeps plans elsewhere" leaves it open | Setting `roadmap.dirs`, default `["docs/roadmaps"]`, resolved against the Git root of the session's `cwd` (rung 2)         |
| Roadmap and step structure     | pi-roadmap                     | Implicit Markdown convention, drifted (facts above)                   | the template, both skills            | A parser must guess; drift is invisible until it breaks   | The template is the contract; the parser lives in pi-roadmap with tests over every file in `docs/roadmaps/`                |
| Doc-level status               | pi-roadmap                     | `Status: … · Updated: …` header                                       | make-it-easy, execute-roadmap        | Fine as is                                                | Parse the header line                                                                                                      |
| Step outcome (landed, dropped) | pi-roadmap                     | `**Landed:**` line; ad-hoc `**Status:**` twice                        | execute-roadmap                      | "Dropped" and "split" have no canonical form              | Template adds an optional `**Outcome:** dropped \| split into …`; `Landed:` keeps its free text after the first token      |
| Step ↔ task join               | pi-roadmap                     | Model-chosen prefix; prose in the description                         | execute-roadmap                      | The prefix is nowhere in the document                     | execute-roadmap writes `Tasks: <prefix>` into the header; key is `<prefix>-<id>` (rung 2, a parameter in the doc)          |
| Task status and links          | pi-roadmap                     | pi-todo state, rendered only                                          | pi-todo (links from pi-git)          | No data read; scraping badges couples to presentation     | A read-only `todo.tasks` action: `{ keys }` → `[{ key, status, agent?, links }]` (rung 2 on the existing action bus)       |
| Doc changed                    | pi-roadmap                     | Missing                                                               | the agent's `edit`/`write`, Git, you | The view goes stale                                       | Re-read on `session_start`, on `/roadmap`, after `edit`/`write` results under a roadmap dir, and at `agent_end`            |
| Task changed                   | pi-roadmap                     | pi-todo announces `todo.explorer` / `todo.summary` changes on the bus | pi-todo                              | None                                                      | `onViewChanged` for `todo.*` triggers a re-join                                                                            |
| Which session publishes        | pi-roadmap                     | Every subagent loads every extension                                  | runtime                              | N copies of the same view in a tree                       | Publish only in a root session (`#session-tree` `root`), as pi-git keys its ledger (`extensions/pi-git/src/index.ts:1162`) |
| A URL and an action on an item | bb, dashboard, pi-ui (slice 2) | Missing in explorers                                                  | pi-surface                           | Open PR / Continue have nowhere to go                     | Slice 2: `url` on a span and `actions` on an explorer item, in pi-surface's model and its three renderers                  |

**Contract: `Tasks: <prefix>` header** (owner: the template; written by
execute-roadmap when it builds the ledger; read by pi-roadmap). The header line
becomes `Status: in progress · Updated: 2026-12-02 · Tasks: cockpit`. A step
whose heading id is `3` or `7a` is the task `cockpit-3` / `cockpit-7a`. Absent:
the view shows document state only and says "not running in this session"; it
never guesses a prefix from descriptions. One producer, one consumer, one
owner, so it is a parameter in the document, not a registry.

**Contract: `todo.tasks` action** (owner pi-todo; read-only). Args
`{ keys: string[] }` (at most 60). Result: one entry per key that exists, in
the order asked: `{ key, status, subject, agent?: { id, state }, links: TaskLink[] }`,
from the same `TodoTaskLinks` the widget uses. A key that does not exist is
left out. It is the data `todo.inspect` renders, so its tests are the
inspect tests' fixtures.

## What exists

**Prior art:**

- pi-surface's explorer and summary kinds, and their generic renderers in the
  terminal (pi-ui), bb's Pi tab and the dashboard: the whole display half of
  the request already exists.
- Task links (`packages/pi-foundations/src/task-links.ts`) and pi-todo's
  `TodoTaskLinks` (`extensions/pi-todo/src/links.ts:73`): a step's agent,
  worktree and pull request with state are already joined to its task. The
  cockpit only has to find the task.
- `todo.inspect` (`extensions/pi-todo/src/events.ts:7`): a step's detail can
  embed its task's full detail blocks with no new code in pi-todo.
- pi-attention reads other extensions' views through `listViews` /
  `collectViews` (`extensions/pi-attention/src/rows.ts:37`): precedent for one
  extension composing another's published state.
- The `new-extension` skill scaffolds and registers an extension; the
  `surface-view` skill covers ids, wiring, bb's per-view tables and tests.

**Conventions to follow:** view ids `roadmap.explorer`, `roadmap.summary`;
action ids `roadmap.<verb>`; main command `/roadmap`, others `/roadmap:<action>`;
settings via `defineSettings`; root-session publishing like pi-git's ledger;
README with screenshot from `docs-images.mjs`; root README table row and "Who
imports what" update.

**Friction:**

| Friction                                              | Evidence                                                                                            | Blocks                         | Fix cost | Verdict                                                                                      |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------ | -------- | -------------------------------------------------------------------------------------------- |
| Step format is an implicit, drifted convention        | `Depends on` as `—`/`none`/`1 (same files)`; `Size: L. Split …`; ad-hoc `**Status:**` (facts above) | Roadmap structure input        | S        | **Fix first:** pin with a parser + tests over every roadmap; canonical forms in the template |
| Step↔task join is prose and a model-chosen prefix     | `skills/execute-roadmap/SKILL.md:61`, `:63`                                                         | Step ↔ task join               | S        | **Fix first:** `Tasks:` header                                                               |
| Task status is readable only as rendered badges       | `extensions/pi-todo/src/ui/browser.ts:54`                                                           | Task status and links          | S        | **Fix first:** `todo.tasks` action                                                           |
| Explorer items have no URL and no action              | `packages/pi-surface/src/model.ts:162`, `:193`                                                      | Slice 2 (Open PR, Continue)    | M        | **Fix first, for slice 2 only**                                                              |
| Links reach bb through out-of-model widget-row fields | `bb-plugin/ui/row-links.tsx:1`                                                                      | Slice 2 (a second ad-hoc copy) | M        | **Work around in slice 1** (text only); slice 2's `url` span could later absorb it           |
| "dropped" and "split" outcomes have no canonical line | `docs/roadmaps/2026-11-26-attention.md:498`, `…-subagent-work-lifecycle.md:513`, `:655`             | Step outcome                   | S        | **Fix first** with the format step                                                           |

**Noticed, not doing:**

- pi-todo's widget-row `agent`/`links` fields could move into the model once
  spans carry URLs (slice 2); that is a separate cleanup.
- `docs/roadmaps/2026-11-26-attention.html` is a mockup beside its roadmap; the
  parser ignores non-`.md` files.

**Not examined:**

- Whether bb can open a repository file at a line (for **Open step** outside
  the terminal). Not checked; slice 2 needs it or drops the button in bb.
- How the dashboard hub lays out a third explorer, and bb's `EXPLORER_ORDER`
  placement: checked only that both render explorers generically.
- The pi-ui explorer's room for an item action row in the terminal.

## Options

### Option A: Baseline: parse and scrape

**Idea:** Add pi-roadmap with a tolerant parser and the explorer. Join steps to
tasks by scanning `todo.explorer` items for a description line naming the
roadmap path, and read status from their badge text.
**Steps:** 1. pi-roadmap: parser, explorer, summary, `/roadmap` → 2. slice 2 as
a terminal-only command (`/roadmap:continue`).
**What it makes easy:** a first view in one PR.
**What it leaves behind:** a parser that silently mis-reads the next drifted
roadmap; a join that breaks when pi-todo rewords a badge or the description
convention; no actions or links outside the terminal.
**Cost:** S–M, all in one step.
**Risk and reversibility:** low blast radius (one new extension), but wrong
state looks like right state. Revert by unregistering.
**Value timing:** first PR.
**Choose it when:** you want to try the view before deciding it is worth
contracts.

### Option B: Seam first: pin the format, expose task data, then the view (recommended)

**Idea:** Make the roadmap template a tested contract and give pi-todo a
read-only data action, so the cockpit is a thin join of two structured sources
rendered with existing kinds. Slice 2 adds URLs and item actions to pi-surface
once, for every explorer.
**Steps:** 1. parser + characterization over existing roadmaps → 2. canonical
format and `Tasks:` header in the template and skills → 3. `todo.tasks` → 4. the read-only cockpit (slice 1) → 5. URLs and item actions in pi-surface → 6. cockpit actions (slice 2) → 7. docs.
**What it makes easy:** each input arrives through a named contract; the
cockpit has no knowledge of pi-todo's rendering or the model's prose; a
drifting roadmap fails a test, not the view.
**What it leaves behind:** two small contracts (`Tasks:` header, `todo.tasks`)
and, in slice 2, item actions every explorer can use.
**Cost:** M total; slice 1 (steps 1–4) is about S+S+S+M.
**Risk and reversibility:** each step ships and reverts alone; step 5 touches
three renderers (the largest blast radius, and only for slice 2).
**Value timing:** step 1 already finds format drift; step 4 ships the view.
**Choose it when:** the template keeps being used (it is: five roadmaps in two
weeks) and you want the cockpit to be trusted.

### Option C: Todo-centred: tasks carry their source, pi-todo shows roadmaps

**Idea:** Give pi-todo tasks a structured `source: { doc, step }`, written by
execute-roadmap, and add a Roadmaps tab to pi-todo's explorer that groups tasks
by document and reads each document for steps that have no task yet.
**Steps:** 1. `source` on tasks (schema + replay) → 2. execute-roadmap writes it → 3. parser inside pi-todo → 4. Roadmaps tab and summary.
**What it makes easy:** no new extension, no cross-extension read; links are
already there.
**What it leaves behind:** Markdown parsing and file watching inside pi-todo;
a task schema field only one workflow uses; roadmaps that were never executed
in this session show only if pi-todo also scans the directory, which is the
cockpit inside pi-todo.
**Cost:** M, concentrated in pi-todo's schema and replay.
**Risk and reversibility:** a schema change in persisted entries is the hardest
thing here to revert.
**Value timing:** at step 4.
**Choose it when:** you would rather not have another extension and only care
about roadmaps while they run.

### Compare

|                            | A: Baseline   | B: Seam first (rec.)                                                       | C: Todo-centred            |
| -------------------------- | ------------- | -------------------------------------------------------------------------- | -------------------------- |
| Effort to first view       | S–M           | S+S+S+M                                                                    | M                          |
| Total effort               | S–M           | M (+M for slice 2)                                                         | M                          |
| Trust in what it shows     | Low (scraped) | High (tested contracts)                                                    | High for running steps     |
| Useful before execution    | Yes           | Yes                                                                        | Only with a directory scan |
| Reversibility              | High          | High per step                                                              | Low (persisted schema)     |
| Blast radius on other code | None          | pi-todo action; slice 2: renderers                                         | pi-todo schema and replay  |
| Makes later work easy      | No            | Item actions/URLs for every explorer; `roadmap_status` tool is a few lines | Little                     |

### Recommendation

**B.** The goal is a view you trust after a day away; A's scraping can show
wrong state that looks right, and C freezes a schema change into persisted
sessions for one workflow. B's preparation is three S steps, each of which
ships alone, and step 1 pays for itself by catching drift in the template that
both skills already depend on. Ship slice 1 (steps 1–4) and decide slice 2
after using it (question 11).

What would change my mind: if you only want the view while a roadmap is
running, C is simpler to think about; if you want to try the idea before
committing to contracts, A's single PR is the cheaper experiment and steps 1–3
can follow.

## Decision

_Pending your review (questions 7 and 8)._ The roadmap below details option B.

## Roadmap

### Make it easy

### 1. Scaffold pi-roadmap with a parser pinned to every existing roadmap

**Type:** tidy (characterization)
**Eases:** step 4 (the cockpit reads structure, not prose) and step 2 (shows
exactly which forms drifted)
**Does:** Scaffold `extensions/pi-roadmap/` with the `new-extension` skill and
register it, with no views yet. Add `src/parse.ts`: a line parser (no Markdown
dependency) that returns
`{ title, status, updated, tasks?, groups: [{ name, steps: [{ id, title, type, dependsOn, size, landed?, outcome?, line }] }], warnings }`.
It accepts every variant in today's five roadmaps (`—`/`none`, `1 (same files)`,
`Size` with trailing prose, wrapped `Landed:`, `7a`). Tests: one fixture per
variant, and a test that parses every `docs/roadmaps/*.md` and records the
warnings it expects.
**Done when:** every roadmap parses; each warning in the expected list names a
file and line.
**Verification:** `npm run test:workspace -- pi-roadmap`; `npm run verify:bundle`.
**Ships alone:** yes (inert extension). **Rollback:** revert.
**Depends on:** — · **Size:** S

### 2. Make the step format canonical and record the task prefix

**Type:** contract
**Eases:** step 4 (the join and the outcome need no guessing)
**Does:** In `skills/make-it-easy/references/roadmap-template.md`: canonical
`**Depends on:** — | 1, 3`, `**Size:** S|M|L` (prose on its own line), an
optional `**Outcome:** dropped | split into 9a, 9b` line, and the header
`Status: … · Updated: … · Tasks: <prefix>`. In
`skills/execute-roadmap/SKILL.md` step 1: write `Tasks: <prefix>` when it
builds the ledger, read it on resume instead of inferring the prefix, and use
`Outcome:` for dropped and split steps. Retrofit: add `Tasks:` to the one roadmap still
`in progress` (`2026-11-17-subagent-work-lifecycle.md`) if its prefix is known;
finished roadmaps stay as they are (question 13). The parser test from step 1
now fails on a non-canonical form in a roadmap dated after this step.
**Seam or contract:** the `Tasks:` header (see Inputs).
**Done when:** the template and both skills describe the same forms, and the
parser test enforces them for new roadmaps.
**Verification:** pi-roadmap tests; read both skills against the template.
**Ships alone:** yes. **Rollback:** revert; the parser keeps accepting old forms.
**Depends on:** 1 · **Size:** S

### 3. Add a read-only `todo.tasks` action to pi-todo

**Type:** contract
**Eases:** step 4 (task status and links as data)
**Does:** Define `todo.tasks` beside `todo.inspect` in
`extensions/pi-todo/src/surface.ts` and `events.ts`: `{ keys }` → the status,
subject, newest agent and links of each existing key, built from the same
`TodoTaskLinks` the widget uses. Document it in pi-todo's README.
**Seam or contract:** `todo.tasks` (see Inputs).
**Done when:** a test asks for three keys (one missing, one with links) and
gets two entries with the expected statuses and links.
**Verification:** `npm run test:workspace -- pi-todo`.
**Ships alone:** yes (nothing calls it yet). **Rollback:** revert.
**Depends on:** — · **Size:** S

### The change

### 4. Show roadmaps in `/roadmap`, bb and the dashboard (slice 1)

**Type:** the change
**Does:** In pi-roadmap, in a root session only: find roadmaps under
`roadmap.dirs` (default `docs/roadmaps`, at the Git root), parse them, and
publish `roadmap.explorer` (one item per roadmap; tabs Active =
`chosen`/`in progress`, Draft, Done as secondary; badge `4/14`; detail lists
each group and step with its state glyph, deps, size, `Landed:`, and, when the
header has `Tasks:` and `todo.tasks` answers, the task status, agent, worktree
and pull request as text) and `roadmap.summary` (active roadmaps, steps
landed/total, next ready step). A step's state is: landed → done; outcome →
stopped; task `waiting`/`in_progress` → that; all deps landed → ready; else
blocked. Re-read on `session_start`, `/roadmap`, `edit`/`write` results under
a roadmap dir and `agent_end`; re-join on `todo.*` view changes. `/roadmap`
opens the explorer in the terminal. Add the bb per-view tables the
`surface-view` skill lists (explorer order, summary count keys).
**Done when:** the success criteria's first five bullets hold in the terminal,
bb and the dashboard; a subagent session publishes nothing.
**Verification:** pi-roadmap unit tests (state rules, join, root-only); a
bundle scenario in `test/` with pi-todo running a two-step roadmap; `tui-screenshot`
of `/roadmap`; `bb-shot.mjs --expand --check`.
**Ships alone:** yes. **Rollback:** revert; nothing else depends on it.
**Depends on:** 1, 2, 3 · **Size:** M

### Slice 2 (pending question 11)

### 5. Let explorer items carry links and actions

**Type:** contract
**Eases:** step 6 (Open PR, Continue outside the terminal)
**Does:** In `packages/pi-surface/src/model.ts`: an optional https-only `url`
on a span, and `actions?: { label, ref: ActionRef }[]` on an explorer item,
with guards and size limits. Render them in pi-ui's explorer (a key per action,
URL as text), bb's generic explorer and the dashboard hub.
**Done when:** a fixture explorer with a URL span and one item action renders
and dispatches in all three renderers.
**Verification:** pi-surface, pi-ui and bb-plugin tests; `bb-shot.mjs --check`.
**Ships alone:** yes. **Rollback:** revert; producers that set the fields lose
them.
**Depends on:** — · **Size:** M

### 6. Add Continue, Open step and Open PR to the cockpit

**Type:** the change
**Does:** `roadmap.continue { path }` sends a user message asking the session
to continue that roadmap with execute-roadmap (on a roadmap with `Status:`
`chosen` or `in progress`). Step detail shows each pull request as a URL span.
**Open step** opens the file at the step's line in the terminal; in bb only if
bb can open files (not examined).
**Done when:** Continue from bb starts the skill in that thread; a PR opens
from bb and the dashboard.
**Verification:** pi-roadmap tests; bundle scenario; bb check by hand.
**Ships alone:** yes. **Rollback:** revert.
**Depends on:** 4, 5 · **Size:** S

### Clean up

### 7. Document pi-roadmap and update the bundle map

**Type:** cleanup
**Does:** pi-roadmap README (at a glance, screenshot from `docs-images.mjs`),
root README row and "Who imports what" (pi-roadmap → pi-surface,
pi-foundations, pi-session-tree), and a line in both skills pointing at
`/roadmap`.
**Done when:** `npm run verify:bundle` passes and the README image is current.
**Verification:** `npm run precommit`.
**Ships alone:** yes. **Rollback:** revert.
**Depends on:** 4 (and 6 if slice 2 is built) · **Size:** S

**Start with:** step 1. It is safe today, ships alone and changes no behaviour;
step 3 can run in parallel.

## Open questions

All are `open` in the [Answers](#answers) table; nothing below has been
decided.

7. **Goal brief.** Are the success criteria and non-goals right? In
   particular: is "useful before execution starts" (a fresh session sees
   `draft`/`chosen` roadmaps) part of the goal, or only roadmaps in flight?
8. **Option.** A (one PR, scraped join), **B (recommended: three small
   contract steps, then the view)**, or C (pi-todo owns it, schema change)?
9. **What an explorer item is.** **One per roadmap, steps in its detail
   (recommended: the list stays short and the Active tab answers "where were
   we")**, or one per step with a tab per roadmap?
10. **Where roadmaps are found.** **`docs/roadmaps` at the Git root of the
    session's `cwd`, overridable with a `roadmap.dirs` setting
    (recommended)**, or the `cwd` itself? A worktree session sees its branch's
    copy either way.
11. **Slice 2.** **Ship slice 1, use it, then decide (recommended)**, or plan
    steps 5–6 in now? Step 5 is the only change to all three renderers.
12. **A tool for the model.** Should pi-roadmap also give the model a
    read-only `roadmap_status` tool so execute-roadmap's resume reads parsed
    state? **Not now (recommended)**: it is a few lines after step 4 and its
    value is clearer once the view exists.
13. **Finished roadmaps.** **Parse them as written and enforce the canonical
    form only for new ones (recommended)**, or normalise the old lines in a
    `docs` commit so one rule covers every file?
