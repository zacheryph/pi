# Roadmaps with Graph & Tables

Three side-by-side comparisons of the earlier concepts with **actual
[Graph & Tables](https://paseo.sh/plugins/zminds/graph-tables) rendering in
Paseo**, using the same fictional 17-step roadmap snapshot: **9 / 17 landed,
53%**. The left side is the earlier HTML mockup; the right side is the real
plugin on a scripted Pi session. These are comparison artifacts, not a live
roadmap integration.

## Dependency map

![Earlier dependency atlas beside the actual Graph Tables grouped roadmap graph](graph-comparison.png)

The plugin already gives us layered layout, groups, node status, Markdown
details, prerequisite highlighting and guided walkthroughs. The example
collapses nine landed leaf steps into one display anchor, then shows the
eight remaining steps and ten dependency edges. Three containers are display
groups, not additional roadmap steps. The input preserves the source plan's
`6a`/`6b` and `11a`/`11b`/`11c` IDs in the full fixture.

The custom atlas keeps a completion summary and inspector in predictable
places. Graph & Tables puts selected-node details below the graph:

![Actual plugin after selecting Actions and forms, with dependency highlighting and Markdown details](graph-detail.png)

**What we supply:** `nodes`, `edges`, `group`, `status`, `details`, and
optional walkthrough `steps` in a `paseo-view` or `paseo-graph` JSON fence.
The renderer supplies interaction and layout. [Exact graph input](graph.json).

Graph & Tables has no `waiting` or `ready` status enum. This example maps
Needs you to `blocked` and Ready to `todo`, while retaining the precise
meaning in `sublabel` and details. PR review maps to `review`, with its label
explicitly saying it is still in progress. Preserve these labels rather than
depending on plugin colors. The graph's corner percentage is **zoom**, not
delivery completion. Step 14 retains the parity and approval checklist.

## Execution ledger

![Earlier conversation trail beside the actual interactive roadmap table](table-comparison.png)

The table gets us usable filters, sorting, search, column badges and row
inspection without a new UI component. The capture shows **Remaining**:
eight rows out of the original seventeen. **Needs you** narrows it to the
single sample waiting task. Filtering does not change roadmap completion.
[Exact table input](table.json).

![Actual plugin table with an inline row preview](table-detail.png)

In this version, row previews show the declared table columns. The hidden
`details` value in this fixture is not displayed in that preview. To expose
acceptance evidence there, make it a column or use graph node details; a
custom inspector would still be separate work. The plugin's generic badge
color heuristic also colors “Needs you” green here. Text remains accurate,
but a dedicated waiting color would need renderer support or a different
presentation.

## Delivery pulse

![Earlier phase stations beside actual KPI tiles and a stacked phase chart](pulse-comparison.png)

Stats tiles show the numerator, denominator, percentage and active counts.
A stacked bar chart shows landed and remaining steps per display phase:
Prepare 3/3, Provider 4/4, Channel 2/4, Native UI 0/5, Retire 0/1.
[Stats input](stats.json) · [phase-chart input](phase-chart.json).

This answers “how much has landed?” with very little UI work. It does not
reproduce the custom station-to-step drill-down. We supply all calculations;
the plugin does not infer them from todo status or task size. A Gantt view
is available in the plugin, but this roadmap has no schedule dates, so this
comparison does not invent any.

## Phone comparison

| Earlier focused atlas mockup                                                               | Actual plugin: whole graph                                      | Actual plugin: focused walkthrough                                                               |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| ![Earlier phone concept with a local dependency neighborhood and list](../atlas-phone.png) | ![Actual full plugin graph at 390px web width](graph-phone.png) | ![Actual plugin walkthrough focusing independent work at 390px web width](graph-phone-focus.png) |

The whole graph is tiny at phone width; the custom concept deliberately
replaces it with an ordered list. The plugin offers pan/zoom and walkthrough
focus, while the table supplies another way to inspect rows:

<img src="table-phone.png" width="390" alt="Actual Graph Tables table on phone width, filtered to the waiting task and expanded into a row preview" />

These are **390px web captures**, not an iOS/Android native-device test.
Horizontal table columns and native graph gestures still need real-device
evaluation before choosing a phone experience.

## Recommendation

**Try the existing plugin's graph + table first**, with stats as an overview.
It covers much of the rendering work the earlier dependency-atlas proposal
would have built. Keep the custom panel as an option if a stable inspector,
precise semantic colors, integrated user actions or the phone list are worth
owning.

The remaining work is the same data problem in either approach: parse the
plan, join it to todos, derive readiness, attach verified delivery evidence,
and calculate progress. For an initial snapshot, emit a small JSON fence
from that read model. Inline views in this comparison remain part of a reply;
they do not subscribe to pi-surface changes. A genuinely live view requires
a separately designed update/read path.

The plugin also supports tool-backed `show_view` queries and a Views panel,
but those were **not used** for these captures. Tool-backed views live in
plugin memory and expire on restart/reload; they must not become the durable
roadmap ledger. This observation follows the plugin's
[documented cache lifecycle](https://paseo.sh/plugins/zminds/graph-tables).

No visual direction is selected by this comparison, and no plugin is added
to the user's normal Paseo setup.

## Reproduce and verify

Captured with:

- Paseo **0.18.2**, via this repository's `paseo-screenshot` skill.
- Graph & Tables at
  [`ec28bcd2b0b3a7b3347ed17909b1519d438b4e20`](https://github.com/zminds/paseo-plugin-graph-tables/tree/ec28bcd2b0b3a7b3347ed17909b1519d438b4e20),
  the registry listing's source revision. No plugin rendering code was modified.
- The bundle on scripted Pi at `219e67729abf92c5f66e186dd67dde55e45019a4`.
- Chromium: desktop 1600×1200 and phone 390×844; comparison sheets at 2000px.

The private daemon, Pi agents, plugin checkout, exports and generated global
skills were confined to temporary directories. The daemon ran with a private
home for the plugin's automatic skill synchronization. File, HTTP, command
and script data sources were not enabled; every payload was inline fixture
data. No real model API was called.

1. Use the `paseo-screenshot` skill to start a private harness with the pinned
   plugin directory. Run the daemon with an isolated home as well as a private
   `PASEO_HOME`, because this plugin synchronizes global agent skills.
2. Generate inputs and three scenario files:

   ```bash
   node docs/paseo/roadmap-visuals/graph-tables/generate.mjs \
     --bundle /path/to/pi-personal --scenarios /tmp/roadmap-scenarios
   ```

3. Create one harness agent per scenario (`graph.ts`, `table.ts`, `pulse.ts`)
   using `paseo-harness.mjs agent --scenario ... --prompt ...`. Record the IDs.
4. Capture the plugin views and assemble the comparison sheets:

   ```bash
   node docs/paseo/roadmap-visuals/graph-tables/capture.mjs \
     --work /tmp/private-paseo-harness \
     --graph-agent <id> --table-agent <id> --pulse-agent <id>
   ```

Pass `--playwright /path/to/playwright/index.mjs` and optionally
`--executable-path /path/to/chromium` when using an existing installation
outside this checkout. [comparison.html](comparison.html) can also be opened
locally to view the side-by-side sheets without running Paseo.

Browser checks verified all 17 table rows, filters to eight remaining and
one waiting task, graph selection and walkthrough focus, and no page errors.
The generator asserts the full fixture's 17 leaf steps, nine landed steps
and 19 dependencies. Repository precommit checks are recorded in the PR.
