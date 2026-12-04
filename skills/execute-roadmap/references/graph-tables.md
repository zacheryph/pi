# Roadmap graphs and tables (when paseo-graph-tables is present)

## When to read this

Only when the Paseo host running this session has the
[paseo-graph-tables](https://paseo.sh/plugins/zminds/graph-tables) plugin
installed and enabled (see _Is it present?_ below). Otherwise ignore this
file: execute-roadmap tracks progress in the roadmap document (`Status:`,
`Landed:`) and the `todo` ledger, and that stays the plan of record either way.

When it is present, use it to show the roadmap — **dependency graph for
shape, table for scale, stats for the pulse**. Generate every payload with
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
2. A `paseo-view` / `paseo-graph` fence in the conversation renders as an
   interactive view, or the `show_view` tool is available.

If neither holds, do not emit fences and do not install it just for this.
The roadmap document and todos are the ledger; the graph is a view of them.

## When each view earns its place

| View              | Use it when                                                                                                                                                                                                                                                 |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **graph**         | The question is shape: what depends on what, what a step unlocks, where the tail is. Default for roadmaps of **~6+ steps**, or whenever dependencies branch (a step with several dependents, parallel ready steps).                                         |
| **table**         | A step (or a multi-step batch) touches **hundreds of items across several pull requests** — one PR per package, per file, per port — and the run needs to scan, filter and search them. This is the execution ledger; rows carry the verification evidence. |
| **stats + chart** | Always alongside: _how much has landed?_ One number, one phase chart.                                                                                                                                                                                       |

Roadmaps under ~6 linear steps get a table alone (or nothing); the graph
adds nothing over the steps themselves. A graph collapsed anchor (below)
keeps a mostly-landed roadmap readable.

## Generate, don't transcribe

```bash
node skills/execute-roadmap/references/roadmap-graph.mjs \
  --roadmap docs/roadmaps/<yyyy-mm-dd>-<slug>.md \
  --out ./roadmap-graph/<slug> [--status ./status.json]
```

The script parses the document (step headings, `**Depends on:**`, phase
headings, `**Landed:**` / `**Prepared:**` / `**Integrated:**` /
`**Canceled by user:**` evidence lines) and writes `graph.json`,
`table.json`, `stats.json`, `phase-chart.json`, asserting the counts agree.
Paste a payload in a reply as a `paseo-view` fence to show it.

Live state the document does not carry — `in_progress`, PR review,
`waiting` (needs you) — goes in a small `--status` file:

```json
{ "11b": "in_progress", "11c": "review", "10": "waiting" }
```

States: `landed | prepared | in_progress | review | waiting | canceled | dropped`.
Anything unlisted defaults from the document, else `ready` when its
dependencies are landed, else `blocked`. Re-run and re-paste the fence
after a step lands, is prepared, or starts waiting on the user. A fence is
a **snapshot**; tool-backed views live in plugin memory and expire on
restart, so they must never become the durable ledger.

## Templates

The generator emits these shapes; they are recorded here so a host without
the plugin still shows the contract, and so the generator can be ported.

### Graph node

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

### Table row

Columns: `step`, `title`, `status` (badge), `depends`, `phase` (badge),
plus hidden `landed` for the `Remaining` filter and `details` for the row
preview. Controls: scope buttons (`All N` / `Remaining` / `Needs you` — the
last filters on the literal `Needs you` status), phase select, search.
`pageSize: 25`.

This is the view that absorbs multi-PR steps: one row per roadmap step,
evidence in `details`, and the filter answers "what is left?" and "what
needs you?" without re-reading the document.

### Stats and phase chart

`stats` items: `Steps landed` (`"13 / 17"`), `Delivery completion` (percent,
unweighted), `In progress`, `Needs you`. `phase-chart`: stacked bar of
landed vs remaining per phase. The plugin calculates nothing — you supply
every number, so the generator asserts they sum to the step count.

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

- The roadmap document owns scope; the graph never adds or drops a step.
  Canceled and dropped steps stay visible with their reason.
- `details` (`Status`, `Depends on`, `Unlocks`, evidence line, source path)
  is how row preview and node inspection show the acceptance evidence the
  plugin hides by default. Put evidence there, or make it a column.
- Gates are `items` (checkboxes) on the node when a step names one, e.g.
  step 14's parity criteria and go-ahead. Dependency completion is not
  approval; say that in the details.
- One snapshot per reply is enough: graph + table + stats is the full set.
  On a phone-width host the graph is tiny; offer the table as the
  inspectable alternative.

## Examples

Hand-checked snapshots of this repository's roadmaps at their real,
mid-implementation states (regenerate, don't quote, when they move):

| Roadmap               | State                                         | Files                                            |
| --------------------- | --------------------------------------------- | ------------------------------------------------ |
| Personal Pi for Paseo | 13/17 landed, 2 prepared, 1 ready, 1 canceled | [`examples/paseo-pi/`](examples/paseo-pi/)       |
| Ideas for Paseo       | 1/7 landed, combined-PR delivery, 6 prepared  | [`examples/paseo-ideas/`](examples/paseo-ideas/) |

Each example directory holds the four payloads plus the `--status` file
used, so re-running the command reproduces it exactly.
