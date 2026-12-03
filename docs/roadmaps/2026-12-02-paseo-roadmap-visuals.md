# Visual roadmaps in Paseo

Status: draft · Updated: 2026-12-02

## Goal brief

**Stated request:** A few options for visualizing a roadmap in Paseo, with a
graph of steps, status and implementation progress; mockups in a PR.
**True goal:** Open a roadmap and immediately see what has landed, what is
happening, what needs you, and what the remaining dependencies prevent.
**Consumers:** You in Paseo on desktop and phone, using Personal Pi.
**Success criteria:** Three comparable visual directions, the same source
roadmap and sample state in each, a desktop preview of each and a phone
preview of the recommended direction, and a clear explanation of progress.
**Non-goals:** Implementing the provider, executing the source roadmap,
editing tasks from the mockup, or selecting a design on the user's behalf.
**Constraints:** Follow the chosen [Personal Pi for Paseo plan](2026-12-02-paseo-pi.md),
including its per-view channel and native clients. Its Pi panel is planned,
not already implemented. HTML here is a design artifact; production UI must
use Paseo's React Native plugin API.
**Open to change:** This proposal and its mockups. Later implementation may
change the roadmap skills, pi-todo's read contract, a roadmap producer and
the planned `paseo-pi/` panel. **Off limits:** Paseo core, the selected provider
migration strategy and current task state.
**Appetite:** Explore alternatives first. Use make-it-easy phases 1–4; stop
before detailing or implementing a chosen option.

## Answers

| #   | Question                                      | Recommended                             | Answer                                                   | Source                                  | Status   |
| --- | --------------------------------------------- | --------------------------------------- | -------------------------------------------------------- | --------------------------------------- | -------- |
| 1   | Which roadmap is the example?                 | —                                       | `docs/roadmaps/2026-12-02-paseo-pi.md`                   | user: “Docs roadmaps paseo-pi.”         | resolved |
| 2   | How many executable steps exist?              | —                                       | 17; `6a`/`6b` and `11a`/`11b`/`11c` are individual steps | source roadmap, steps 1–14              | resolved |
| 3   | Is numeric implementation progress available? | —                                       | No: todo has four statuses and no percentage             | `extensions/pi-todo/src/state.ts:21–48` | resolved |
| 4   | Which visual direction should ship?           | B: dependency atlas                     | —                                                        | design review                           | open     |
| 5   | What should a percentage mean?                | Steps landed, with its fraction visible | —                                                        | design review                           | open     |

The source roadmap is **chosen**, with **no `Landed:` entries**: its document
records **0 / 17 landed**, not the state illustrated below. Every mockup uses
an explicitly fictional later moment: **9 / 17 landed → 53%**, two in
progress, one needing the user, one ready and four blocked. This is neither
live telemetry nor a claim about implementation already delivered.

## Inputs

| Input                                            | Today's source / owner                                              | Recommended supply                                                                                        | Tradeoff                                                                               |
| ------------------------------------------------ | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Roadmap scope, step IDs, phases and dependencies | make-it-easy Markdown template; source roadmap                      | Parse the chosen roadmap, preserve string IDs such as `6a`; use repository-relative path + ID as identity | Tolerant parsing is necessary for existing prose and wrapped fields                    |
| Durable completion and exclusions                | execute-roadmap's `Landed:`; document outcomes                      | The document owns scope and landed evidence; retain dropped/split outcomes visibly                        | Avoids losing completed work when todo archives tasks                                  |
| Execution state and links                        | pi-todo state, holders and linked Git records                       | A bounded structured read action, keyed by an explicit roadmap→task join                                  | `todo.inspect` currently returns presentation blocks; do not scrape them               |
| Acceptance criteria                              | `Done when`, `Verification`, `Ships alone`, `Rollback` in each step | Step detail shared by all three designs                                                                   | Criteria are prose today; a checklist percentage needs an additional evidence contract |
| Live updates / process state                     | pi-surface views; planned provider steps 7–8                        | Produce a host-neutral roadmap model in Pi; send changed views through the existing planned channel       | Requires a producer/read model, not a second snapshot transport                        |
| Placement and interaction                        | planned Pi panel, source roadmap step 13                            | B and C render inside the panel; A uses the native todo timeline entry plus detail                        | A can get lost in history; B needs graph layout; C adds grouping decisions             |
| Stopped sessions and branch                      | document revision + session/provider identity                       | Show source branch and last-observed time; settle runtime indicators; refresh when reopened               | Saved `in_progress` is not proof of a running process                                  |

The smallest useful contract is one bounded model passed to the Paseo panel:
roadmap path, title, revision, ordered string step IDs, phase, dependency IDs,
document outcome/evidence, nullable task status, task/PR links and observation
time. Separate **derived readiness**, **task status** and **PR state**. A new
generic graph kind in pi-surface is not a prerequisite: graph layout belongs
to the renderer. Decide the structured representation after choosing the UI;
an existing explorer model alone does not supply dependency edges as data.

## What exists

**Prior art and conventions:**

- The [Paseo evaluation](../paseo/evaluation.md#spike-results) establishes
  native todo items, metrics and the proposed `addAgentPanel` home. The
  composer is a toolbar, not a banner slot. None of these options adds a
  stack card above it.
- The make-it-easy [step template](../../skills/make-it-easy/references/roadmap-template.md#step-format)
  already contains the graph's nodes, edges and inspectable criteria.
- `extensions/pi-todo/src/state.ts:110–113` derives blocking from dependencies;
  `src/links.ts:5–10` and `:73–118` supply agents, worktrees and PRs.
- `skills/execute-roadmap/SKILL.md:61–68` creates `<prefix>-<id>` tasks and
  a separate `<prefix>-done` orchestration task. The latter is not a roadmap
  step. `:75–82` keeps PR review `in_progress`; `waiting` means the user must
  act. `:176–178` records `Landed:`.
- The earlier [cockpit proposal](https://github.com/zacheryph/pi/pull/285)
  recommends a recorded `Tasks:` join and `todo.tasks` action. Those are
  proposals, not existing APIs. Reuse that investigation rather than invent
  a different join for Paseo.
- The earlier [JSON roadmap prototype](https://github.com/zacheryph/pi/pull/189)
  explores a DAG and board. These options keep the current Markdown planning
  workflow; moving plans to JSON is a separate decision.

| Friction                                                | Evidence                                                                           | Blocks                                 | Verdict                                                                                                       |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| No machine-readable join or task read API               | `skills/execute-roadmap/SKILL.md:61–64`; `extensions/pi-todo/src/surface.ts:34–47` | All live visualizations                | **Fix first:** record the task prefix and expose structured reads before a live view                          |
| Archiving removes old completed tasks                   | `extensions/pi-todo/src/archive.ts:4–36`                                           | Stable denominator and honest progress | **Fix first:** derive scope/completion from the plan, then overlay task activity                              |
| Split IDs and human gates resist a simple numbered list | source roadmap steps 6a/b, 11a/b/c, 14                                             | Accurate graph and readiness           | **Fix first:** preserve IDs; represent gates separately from dependency edges                                 |
| Full dependency map is wide                             | source roadmap's 17 nodes and forks after 8                                        | Phone use                              | **Work around:** focused neighborhood plus equivalent ordered list; never shrink a whole graph to phone width |
| Native integration is still planned                     | source roadmap steps 7–8, 11a, 13                                                  | Live rendering in Paseo                | **Work around:** review static designs now; build on the chosen channel when available                        |

**Noticed, not doing:** No new transport, portfolio index, calendar dates,
Gantt estimates, task editing, or dependency dragging. The provider migration
does not need to wait for this design.
**Not examined:** No real Paseo panel or phone was run for this PR. Browser
captures verify these mockups only. Graph library/native SVG compatibility,
panel registration and the task-read contract require implementation spikes.

## Options

The previews below are browser-rendered concepts in simplified Paseo chrome.
Download [the self-contained mockup](../paseo/roadmap-visuals/index.html) and
open it locally to switch concepts, select steps, inspect dependencies and
toggle the complete graph. No installation, network or real session is used.

### A. Conversation trail — baseline

![Conversation trail: a compact progress summary and ordered next steps beside the conversation](../paseo/roadmap-visuals/trail.png)

**Idea:** Keep the native todo timeline as the entry point. Add a small
roadmap summary with a vertical sequence of remaining steps and dependency
labels. Open a step for its criteria and evidence. It reads like a trail,
not a spatial canvas.
**Steps:** 1. Pin parser behavior over the 17 source steps → 2. record the
step↔task join and add a bounded read action → 3. map a compact roadmap
summary and ordered details onto the native todo timeline.
**What it makes easy:** Seeing progress without leaving chat, especially on
a phone. The first useful slice can show document-only progress.
**What it leaves behind:** Branching is conveyed in text. History can bury
the latest view; the full roadmap needs reopening from the Pi panel later.
**Cost:** S–M after the shared data work; no layout engine.
**Risk and reversibility:** Repeated timeline updates can create noise;
update one entry where supported, otherwise keep a panel as the stable home.
Remove the renderer to revert; the plan and todos survive.
**Value timing:** Earliest read-only value; native todo mapping already has
a home in migration step 11a.
**Choose it when:** The frequent question is “what happens next?” and most
roadmaps are nearly linear.

### B. Dependency atlas — recommended

![Dependency atlas: completed prerequisites feed parallel steps and a selected step's detail](../paseo/roadmap-visuals/atlas.png)

**Idea:** A Roadmap view in the planned Pi panel, with a left-to-right DAG
and an inspector. Default to unfinished work with the nine landed steps
collapsed into a source anchor; expand the full graph on demand. Selecting
a node shows what it needs and what it unlocks.
**Steps:** 1. The same parser/join/read work as A → 2. publish explicit edges,
outcomes and observation metadata through the planned view channel → 3.
deliver the accessible ordered list in the Pi panel → 4. add a DAG projection,
selection and prerequisite highlighting on top of that same model.
**What it makes easy:** Seeing parallel work, shared blockers and the
consequences of finishing a step. Step 9 visibly unlocks three branches.
**What it leaves behind:** A structured roadmap read model and a native
layout/interaction component. More UI work than a list.
**Cost:** M; concentrated in native graph rendering and phone selection.
**Risk and reversibility:** Dense maps become hard to use; collapse landed
nodes, group only visually and offer the list at every width. Remove the
graph projection to return to the list without changing the producer.
**Value timing:** An accurate list ships before graph layout. Needs migration
steps 8 and 13; new clickable actions additionally need step 9.
**Choose it when:** Dependency structure is the reason to open the roadmap.

![Phone dependency atlas: an ordered focus list and a selected step's immediate dependencies](../paseo/roadmap-visuals/atlas-phone.png)

On a phone, the graph becomes a local neighborhood and an ordered list.
The percentage and “Needs you” remain visible. Tapping a step opens its
detail below the list; production should use a native sheet with back
navigation. Do not require pinching or edge-only navigation.

### C. Phase stations — overview first

![Phase stations: five delivery phases with progress segments and an expandable step list](../paseo/roadmap-visuals/stations.png)

**Idea:** Start with a metro-like line of delivery phases: Prepare → Provider
→ Channel → Native UI → Retire. Each station shows landed/total, plus status
segments. Choose a station for its steps and cross-phase blockers. These
are display groups, not new task IDs or an imposed serial execution order.
**Steps:** 1. The same shared parser/join/read work → 2. define an explicit
display grouping (or use the template's three headings by default) → 3.
render per-phase counts and drill-down in the Pi panel → 4. add dependency
breadcrumbs when a phase is held by another phase.
**What it makes easy:** Checking delivery shape quickly; keeping completed
preparation visible; folding a large plan into a few meaningful sections.
**What it leaves behind:** Optional grouping metadata. Without it the
template's “The change” phase can dwarf the other two.
**Cost:** M; less graph engineering, more information-architecture work.
**Risk and reversibility:** Grouping can conceal parallelism. Show actual
dependency labels in the drill-down and do not treat station order as edges.
Remove grouping metadata to fall back to the template headings.
**Value timing:** Counts and drill-down deliver value without a graph engine;
uses the same panel/channel milestones as B.
**Choose it when:** Plans are long and the question is “which part of delivery
are we in?” rather than “which exact step unblocks this one?”

### Comparison and recommendation

| Dimension          | A: conversation trail                      | B: dependency atlas                 | C: phase stations            |
| ------------------ | ------------------------------------------ | ----------------------------------- | ---------------------------- |
| Primary question   | What next?                                 | What unlocks what?                  | Which phase is moving?       |
| Placement          | Native todo timeline + detail              | Pi panel                            | Pi panel                     |
| Graph              | Vertical trail, explicit dependency labels | Actual directed dependencies        | Phase line, step drill-down  |
| Before first value | Lowest                                     | Shared model + list                 | Shared model + grouping      |
| Phone              | Natural list                               | Focus list + local graph            | Stacked phase cards          |
| Main failure mode  | Buried in conversation                     | Too many edges                      | Hidden parallelism           |
| Reuse              | Native todo presentation                   | Model and list serve every renderer | Phase counts serve summaries |

**Recommend B**, beginning with its list. The example plan has independent
tooling work, a fork at 6a, a fan-out after 8 and a join at 12; a graph earns
its space here. Its list is already useful while the graph is being built.
Use C's phase counts as a later overview if needed. Choose A if minimal
preparation and staying in chat matter more than seeing dependencies.

## Progress and status rules

- Label the headline **“53% · 9 / 17 steps landed.”** This is unweighted
  delivery completion, not time elapsed, code coverage or estimated effort.
  S/M/L are review-size hints, not weights. A running step gets a status and
  evidence, never an invented partial percentage.
- A per-step bar is justified only if explicit acceptance checks have
  independently recorded evidence. Label it “2 / 3 checks verified,” not
  “67% implemented.” The current prose does not provide those check records.
- A phase bar uses the same formula. The example's display groups are
  Prepare `3/3`, Provider `4/4`, Channel `2/4`, Native UI `0/5`, Retire `0/1`.
- Count actual leaf steps. Exclude the synthetic `<prefix>-done` task.
  When a step splits, count its leaf replacements once. Keep dropped steps
  visible as excluded scope, report the denominator change, and never award
  completion for dropping work. With no eligible steps, show “No scoped
  steps,” not 100%.
- **Landed:** durable verification/delivery evidence from the plan. A task
  marked completed without that evidence shows a reconciliation warning,
  rather than silently increasing landed completion.
- **In progress:** task state; PR review is a secondary badge, not “Needs
  you.” **Needs you:** todo `waiting`, with the user's requested action.
  **Ready:** pending with all prerequisites landed and no manual gate.
  **Blocked:** unresolved dependencies or a named gate. Missing task data is
  **Not observed**; missing dependency IDs and cycles are warnings, never
  implied readiness.
- Step 14 needs both its declared dependency on 12 and **user approval / the
  stated parity acceptance criteria for 6–12**. Approval is a gate, not a
  fake numbered node and never implied by a high percentage.
- Encode state with a label and symbol as well as color. Keyboard selection
  and the complete ordered list must work without following graph edges.
  Opening a saved view shows its observation time; only an observed process
  may animate as running. Conflicting task/document revisions show a warning.

## Decision

### Follow-up: compare an existing renderer

[Graph & Tables comparisons](../paseo/roadmap-visuals/graph-tables/README.md)
put these concepts beside actual plugin screenshots using the same fictional
9/17 fixture: grouped DAG, interactive execution table, and stats plus phase
counts. Desktop, row/node inspection and phone web captures are included.

This lowers the preparation cost: try the existing plugin for B's graph and
list/table before building a renderer. It does not remove the need to parse
the plan, join todos, calculate readiness and supply updates. The detailed
comparison records its status-mapping, row-preview and phone limitations.
The earlier custom atlas remains a design option; selection stays open.

**Open.** B is a recommendation, not a selected implementation strategy.
The source Paseo migration remains chosen and unchanged. There is no
implementation roadmap here yet because the user requested options.

## Handoff

After a direction is chosen, detail its steps with the make-it-easy template
(`Done when`, `Verification`, dependencies and rollback), then offer to make
todos and execute it. Start with parser characterization over this 17-step
document and an explicit progress/join fixture. It can ship alone as shared
preparation. Do not make the provider migration depend on the visualizer.

## Open questions

1. A, B, C, or a combination? Recommendation: B's graph/list, C's phase counts later.
2. Confirm “steps landed” as the headline percentage. Acceptance-check
   progress would need evidence the current todo model does not record.
3. Which roadmap producer should own the read model: the proposed
   `pi-roadmap` or another host-neutral producer? Keep parsing out of the
   Paseo renderer whichever is chosen.
4. Should optional display groups be stored in Markdown, or use only the
   template headings? Only C needs a decision before its overview is built.

## Preview verification

Browser-inspected all three desktop previews (1600px) and the phone preview
(390px). The capture script checked step selection, preserved keyboard focus,
dependency highlighting, desktop list mode, phase drill-down, the full graph's
17 nodes / 19 edges, phone overflow and absence of browser errors.

`npm run precommit` passed: formatting, lint, type checks, 101 script tests
and commit subjects. Documentation changes select no workspace tests. These
local checks ran on Node 26; CI uses the repository's Node 24. Native Paseo
and real-device verification remain outside this mockup PR.

To reproduce with Playwright and its Chromium already available:

```bash
node docs/paseo/roadmap-visuals/capture.mjs
```

If Playwright is installed outside this checkout, pass `--playwright` with
its `index.mjs` path. `--executable-path` can select an existing Chromium
binary. [capture.mjs](../paseo/roadmap-visuals/capture.mjs) writes the four
PNG previews beside the HTML. No repository dependency changes are needed.
