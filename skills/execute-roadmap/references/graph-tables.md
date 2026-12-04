# Roadmap graphs and tables (when paseo-graph-tables is present)

## When to read this

Only when the Paseo host running this session has the
[paseo-graph-tables](https://paseo.sh/plugins/zminds/graph-tables) plugin
installed and enabled (see _Is it present?_ below). Otherwise ignore this
file: execute-roadmap tracks progress in the roadmap document (`Status:`,
`Landed:`) and the `todo` ledger, and that stays the plan of record either way.

When it is present, the run gets **one** roadmap view in the explorer, and
the agent updates that one view as steps move. Generate every payload with
[`roadmap-graph.mjs`](roadmap-graph.mjs); never hand-write the JSON.

## Is it present?

Yes — in the Paseo host this repository's author uses. The plugin
`agent-graph-tables` (registry `zminds/graph-tables`, at the same revision
the prototype compared, `ec28bcd2`) is enabled in
`~/.paseo/config.json` and its skill is synced to
`~/.agents/skills/paseo-graph-tables/` and
`~/.claude/skills/paseo-graph-tables/`. Paseo 0.19.1 satisfies the
plugin's `>=0.14.0` requirement. The comparison prototype that introduced
this reference lives on the `docs/paseo-roadmap-visuals` branch
(`docs/paseo/roadmap-visuals/graph-tables/`); it is not needed again.

Detect it in any Paseo host, in this order:

1. The host's plugin config (`~/.paseo/config.json`) enables
   `agent-graph-tables`, or the synced skill exists at
   `~/.agents/skills/paseo-graph-tables/SKILL.md`.
2. The `show_view` tool is available to this session. If only inline
   `paseo-view` / `paseo-graph` fences render, the run cannot have an
   updating explorer view; do not register anything and do not install the
   plugin just for this.

If neither holds, do not emit views. The roadmap document and todos are the
ledger; the view is a lens on them.

## The single explorer view

### Why one, and why a source-backed table

`show_view` has no update and no delete: every call creates a new entry
(random `v_…` id) in the daemon's view store, and the explorer's Live Views
panel lists every entry, newest first. Calling it again when a step lands
would leave the old snapshot beside the new one — a pile of stale roadmaps
that nothing can remove short of a plugin reload. So a run registers its
roadmap **exactly once**.

The register-once view is a **table with a `file` source**, because of what
the plugin refreshes:

- A source-backed view re-executes its source when it is stale (the spec's
  `refresh` seconds) or when the user hits Refresh, and writes the fresh
  rows back under the **same view id**. The explorer chip and the timeline
  token do not change; the rows move.
- Only **rows** refresh. The stored spec — title, columns, controls, and
  for a graph, every node and edge — is fixed at registration. A graph
  therefore cannot be updated in place at all, and a static table's counts
  would go stale in its summary. The canonical view's title is stable
  (`Roadmap / <slug>`, no counts) and its summary says no numbers.

The table is also the view that answers the run's standing questions —
what is left, what needs you, what landed — and it absorbs multi-PR steps
(see _Templates_). Dependency shape is answered from the rows and the
document; a graph is only for an explicit shape question, inline in that
reply (never via `show_view`, which would strand a second, frozen entry in
Live Views). Stats and phase charts are not separate views anymore: the
generator still writes them for examples and count-checking, and the agent
states the counts in prose.

### Register once

```bash
node skills/execute-roadmap/references/roadmap-graph.mjs \
  --roadmap docs/roadmaps/<yyyy-mm-dd>-<slug>.md \
  --status ./status.json --out ./roadmap-graph/<slug>
```

The generator writes `live-view.json` next to `table.json`: the canonical
`show_view` spec — `type: "table"`, title `Roadmap / <slug>`, the table's
columns/controls, `refresh: 30`, and
`source: { kind: "file", path: "<out>/table.json", format: "json", rows: "data" }`
(the file source finds the `data` array in the generator's `table.json`).
Pass that spec to `show_view` **once**, keep the returned
`<<paseo-view:…>>` token, and re-emit that same token in later replies.

The `--out` directory is the run's, and it must be stable and inside the
agent's working directory: the source path is resolved against it, and the
view only tracks the roadmap while the file it points at is the one the
agent regenerates. Keep the directory out of commits unless the run is
meant to be reproducible from the tree (the examples are).

### The agent updates it (by updating the file)

After a step lands, is prepared, or waits on the user:

1. Update the `--status` file with the new live state.
2. Re-run the generator into the **same** `--out`. It asserts the counts
   agree and overwrites `table.json` (and the other payloads) in place.
3. Do **not** call `show_view` again. Within `refresh` seconds (or on the
   user's Refresh) the explorer view re-reads `table.json` under the same
   id and shows the moved state.
4. Say what moved in prose, with the counts: "11b landed — 14/17." The
   stored summary carries no counts precisely because it cannot change.

The roadmap document and the `todo` ledger stay the plan of record; the
view expires on daemon restart or plugin reload (the store is memory), and
then the token is dead. After such a restart, register the same
`live-view.json` once more and say the view was re-created.

### If file sources are disabled

File (and command) sources are off until enabled in Settings → Graph &
Tables — verified in the author's host, where both are still disabled.
Without them the single view cannot refresh, and there is no honest way to
update it in place: a static re-registration is exactly the pile this
design exists to avoid. Tell the user to enable file sources and register
once thereafter. Do not fall back to a static `show_view` per update, and
do not substitute a graph or stats view: one roadmap, one entry, or none.

## Generate, don't transcribe

```bash
node skills/execute-roadmap/references/roadmap-graph.mjs \
  --roadmap docs/roadmaps/<yyyy-mm-dd>-<slug>.md \
  --out ./roadmap-graph/<slug> [--status ./status.json]
```

The script parses the document (step headings, `**Depends on:**`, phase
headings, `**Landed:**` / `**Prepared:**` / `**Integrated:**` /
`**Canceled by user:**` evidence lines) and writes `graph.json`,
`table.json`, `stats.json`, `phase-chart.json` and `live-view.json`,
asserting the counts agree.

Live state the document does not carry — `in_progress`, PR review,
`waiting` (needs you) — goes in a small `--status` file:

```json
{ "11b": "in_progress", "11c": "review", "10": "waiting" }
```

States: `landed | prepared | in_progress | review | waiting | canceled | dropped`.
Anything unlisted defaults from the document, else `ready` when its
dependencies are landed, else `blocked`. The agent owns this file for the
run and updates it on every move; it is what makes the single view move.

## Templates

The generator emits these shapes; they are recorded here so a host without
the plugin still shows the contract, and so the generator can be ported.

### The live view (the only `show_view` of the run)

```json
{
  "type": "table",
  "title": "Roadmap / paseo-pi",
  "refresh": 30,
  "source": {
    "kind": "file",
    "path": "roadmap-graph/paseo-pi/table.json",
    "format": "json",
    "rows": "data"
  }
}
```

Plus the table's `columns`, `initial` and `controls` (below). Title is the
canonical `Roadmap / <slug>` for every state of the run — never the current
count, which would make each update a different-looking view. No `data`:
the rows come from the source.

### Table row (the live view's rows)

Columns: `step`, `title`, `status` (badge), `depends`, `phase` (badge),
plus hidden `landed` for the `Remaining` filter and `details` for the row
preview. Controls: scope buttons (`All N` / `Remaining` / `Needs you` — the
last filters on the literal `Needs you` status), phase select, search.
`pageSize: 25`.

This is the view that absorbs multi-PR steps: one row per roadmap step,
evidence in `details`, and the filter answers "what is left?" and "what
needs you?" without re-reading the document.

### Graph node (inline only, on an explicit shape question)

```json
{
  "id": "11b",
  "type": "task",
  "label": "11b · Subagent sessions",
  "sublabel": "Ready",
  "status": "todo",
  "group": "g-1",
  "emphasis": false,
  "details": "### 11b. Subagent sessions\n\n**Status:** Ready\n\n**Depends on:** 8, 9\n\n**Unlocks:** None\n\n**Source:** docs/roadmaps/<yyyy-mm-dd>-<slug>.md (step 11b)"
}
```

- Groups are the roadmap's phase headings (`Make it easy`, `The change`,
  `Clean up`), never extra pseudo-steps.
- When more than six steps have landed, collapse them into one display
  anchor (`type: "milestone"`, `label: "13 steps landed"`). It is not a
  step; say so in its details and list the leaf ids there.
- Keep string ids (`6a`, `11b`) verbatim. Never renumber.
- `edges` are `depends`: `{ "from": "8", "to": "11b", "kind": "depends" }`.
  Range deps (`1–3`) are expanded to one edge per step.
- `steps` is a guided walkthrough: finish-the-frontier first, independent
  work second, the tail last. Focus lists node ids, not prose.
- Emit it as an inline `paseo-graph` fence in the reply that asked, from
  the current `graph.json`. It does not enter Live Views and does not
  replace the table.

### Stats and phase chart (generator output, not views)

`stats` items: `Steps landed` (`"13 / 17"`), `Delivery completion`
(percent, unweighted), `In progress`, `Needs you`. `phase-chart`: stacked
bar of landed vs remaining per phase. The plugin calculates nothing — you
supply every number, so the generator asserts they sum to the step count.
Quote the numbers in prose; do not register these as views.

## Status mapping (the plugin has no `waiting` or `ready`)

| Roadmap / todo state                | Plugin `status` | `sublabel` (the truth)     |
| ----------------------------------- | --------------- | -------------------------- |
| landed                              | `done`          | Landed                     |
| prepared (verified, awaiting merge) | `review`        | Prepared — awaiting merge  |
| in progress                         | `active`        | In progress                |
| PR review                           | `review`        | In progress / PR review    |
| waiting (needs you)                 | `blocked`       | Needs you                  |
| ready (deps met)                    | `todo`          | Ready                      |
| blocked (deps unmet)                | `blocked`       | Blocked                    |
| canceled / dropped                  | `blocked`       | Canceled by user / Dropped |

Always keep the precise meaning in `sublabel` and `details`. The graph's
corner percentage is zoom, not completion; the table's generic badge colors
can paint "Needs you" green — text is the contract, not color.

## Rules

- One roadmap, one explorer entry: exactly one `show_view` per run (plus
  one re-registration after the store is cleared). A second call for the
  same roadmap is a bug, not an update.
- The agent updates the view by regenerating `table.json`; it never
  hand-writes JSON and never calls `show_view` to move the state.
- The roadmap document owns scope; the view never adds or drops a step.
  Canceled and dropped steps stay visible with their reason.
- `details` (`Status`, `Depends on`, `Unlocks`, evidence line, source path)
  is how row preview and node inspection show the acceptance evidence the
  plugin hides by default. Put evidence there, or make it a column.
- Gates are `items` (checkboxes) on the node when a step names one, e.g.
  step 14's parity criteria and go-ahead. Dependency completion is not
  approval; say that in the details.
- The summary carries no counts, and neither does the title: only rows
  refresh, so anything else would lie after the first move. Counts live in
  the agent's prose.

## Examples

Hand-checked snapshots of this repository's roadmaps at their real,
mid-implementation states (regenerate, don't quote, when they move):

| Roadmap               | State                                        | Files                                            |
| --------------------- | -------------------------------------------- | ------------------------------------------------ |
| Personal Pi for Paseo | 13/17 landed, 3 prepared, 1 canceled         | [`examples/paseo-pi/`](examples/paseo-pi/)       |
| Ideas for Paseo       | 1/7 landed, combined-PR delivery, 6 prepared | [`examples/paseo-ideas/`](examples/paseo-ideas/) |

Each example directory holds the five payloads plus the `--status` file
used, so re-running the command reproduces it exactly. `live-view.json`'s
`source.path` points at that directory's own `table.json`: registering it
from this repository root shows the same single view the run would.
