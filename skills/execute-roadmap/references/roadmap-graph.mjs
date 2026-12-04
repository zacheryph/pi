#!/usr/bin/env node
/**
 * Generate Graph & Tables (paseo-plugin-graph-tables) payloads from a
 * make-it-easy roadmap document, so execute-roadmap never hand-writes JSON.
 *
 * Reads: step headings, `**Depends on:**` lines, phase headings
 * (Make it easy / The change / Clean up) and the `**Landed:**`,
 * `**Prepared:**`, `**Integrated:**`, `**Canceled by user:**` evidence lines.
 * Writes: graph.json, table.json, stats.json, phase-chart.json.
 *
 * Live state (todo status, PR review, waiting-on-you) is passed in as a
 * small status override file; the document supplies scope, deps and evidence:
 *
 *   node roadmap-graph.mjs --roadmap docs/roadmaps/2026-12-02-paseo-pi.md \
 *     --status /tmp/status.json --out /tmp/paseo-pi-graph
 *
 * status.json: { "<step id>": "<state>" } where state is one of
 * landed | prepared | in_progress | review | waiting | canceled | dropped.
 * Steps left out default to: landed from `**Landed:**`, prepared from
 * `**Prepared:**`/`**Integrated:**`, canceled/dropped from their lines,
 * else ready (deps met) or blocked (deps unmet).
 *
 * graph.json, stats.json and phase-chart.json are snapshots. live-view.json
 * is different: it is the spec for the run's one explorer view. It is a
 * source-backed table (title `Roadmap / <slug>`, `refresh: 30`) that reads
 * its rows from table.json, so re-running this generator into the same
 * --out directory updates that single view in place — the agent never
 * calls show_view again for the same run. See graph-tables.md, "The single
 * explorer view".
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    roadmap: { type: "string" },
    status: { type: "string" },
    out: { type: "string" },
    title: { type: "string" },
    "collapse-landed": { type: "string" },
    "inline-fences": { type: "boolean" },
  },
});
assert.ok(values.roadmap, "--roadmap is required (docs/roadmaps/<yyyy-mm-dd>-<slug>.md)");
const roadmapPath = resolve(values.roadmap);
const source = readFileSync(roadmapPath, "utf8");
const overrides = values.status ? JSON.parse(readFileSync(resolve(values.status), "utf8")) : {};
if (values.status) {
  for (const [id, state] of Object.entries(overrides)) {
    assert.match(
      state,
      /^(landed|prepared|in_progress|review|waiting|canceled|dropped)$/,
      `--status value for "${id}" must be landed|prepared|in_progress|review|waiting|canceled|dropped, got ${JSON.stringify(state)}`,
    );
  }
}
const collapseLanded =
  values["collapse-landed"] === undefined ? 6 : Number(values["collapse-landed"]);
assert.ok(
  Number.isInteger(collapseLanded) && collapseLanded >= 1,
  "--collapse-landed must be a positive integer",
);

// --- Parse -----------------------------------------------------------------

const PHASES = ["Make it easy", "The change", "Clean up"];
/** Expand "1–3", "1-3", "8, 9", "None", "—" into step ids. */
function parseDeps(raw) {
  const text = raw
    .split("·")[0]
    .replace(/\*\*.*$/, "")
    .trim();
  if (/^(none|—|-)$/i.test(text)) return [];
  const ids = new Set();
  for (const part of text.split(",")) {
    const token = part.trim();
    const range = token.match(/^(\d+)([a-z]?)\s*[–-]\s*(\d+)([a-z]?)$/);
    if (range) {
      const [, a, aSuffix, b] = range;
      for (let n = Number(a); n <= Number(b); n += 1) ids.add(`${n}${aSuffix}`);
      continue;
    }
    const id = token.match(/^(\d+[a-z]?)(\s.*)?$/);
    if (id) ids.add(id[1]);
  }
  return [...ids];
}

/** @type {Array<{id:string,title:string,phase:string,deps:string[],evidence:string[],line:number}>} */
const steps = [];
let phase = "Steps";
const lines = source.split("\n");
for (let i = 0; i < lines.length; i += 1) {
  const heading = lines[i].match(/^### (.+)$/);
  if (heading) {
    const title = heading[1].trim();
    if (PHASES.includes(title)) {
      phase = title;
      continue;
    }
    const stepHeading = title.match(/^(\d+[a-z]?)\.\s+(.+)$/i);
    if (!stepHeading) continue; // A./B./C. option cards are not steps
    const body = [];
    for (let j = i + 1; j < lines.length && !/^#{2,3} /.test(lines[j]); j += 1) {
      body.push(lines[j]);
    }
    const stepText = body.join("\n");
    const depsLine = stepText.match(/\*\*Depends on:\*\*\s*([^\n]+)/);
    const evidence = [
      ...stepText.matchAll(
        /^\*\*(Landed|Prepared|Integrated|Canceled by user|Status):\*\*\s*(.+)$/gm,
      ),
    ].map((m) => `**${m[1]}:** ${m[2].trim()}`);
    steps.push({
      id: stepHeading[1],
      title: stepHeading[2].trim(),
      phase,
      deps: depsLine ? parseDeps(depsLine[1]) : [],
      evidence,
      line: i + 1,
    });
  }
}
assert.ok(steps.length > 0, `no roadmap steps found in ${roadmapPath}`);
assert.equal(new Set(steps.map((s) => s.id)).size, steps.length, "duplicate step ids in roadmap");
const known = new Set(steps.map((s) => s.id));
for (const step of steps) {
  for (const dep of step.deps) {
    assert.ok(known.has(dep), `step ${step.id} depends on unknown step ${dep}`);
  }
}

// --- Derive status ---------------------------------------------------------

function documentState(step) {
  if (overrides[step.id]) return overrides[step.id];
  if (step.evidence.some((e) => e.startsWith("**Landed:**"))) return "landed";
  if (step.evidence.some((e) => /^\*\*(Prepared|Integrated):\*\*/.test(e))) return "prepared";
  if (step.evidence.some((e) => e.startsWith("**Canceled by user:**"))) return "canceled";
  if (step.evidence.some((e) => /^\*\*Status:\*\*\s*(dropped|not run)/i.test(e))) return "dropped";
  return null;
}

const statusOf = (step) => {
  const state = documentState(step);
  if (state) return state;
  const depsMet = step.deps.every((d) => statusOf(byId(d)) === "landed");
  return depsMet ? "ready" : "blocked";
};
const byId = (id) => steps.find((s) => s.id === id);

const LANDED = new Set(steps.filter((s) => statusOf(s) === "landed").map((s) => s.id));
const labelOf = (step) => {
  switch (statusOf(step)) {
    case "landed":
      return "Landed";
    case "prepared":
      return "Prepared — awaiting merge";
    case "in_progress":
      return "In progress";
    case "review":
      return "In progress / PR review";
    case "waiting":
      return "Needs you";
    case "canceled":
      return "Canceled by user";
    case "dropped":
      return "Dropped";
    case "ready":
      return "Ready";
    default:
      return "Blocked";
  }
};
const pluginStatusOf = (step) => {
  switch (statusOf(step)) {
    case "landed":
      return "done";
    case "in_progress":
      return "active";
    case "review":
    case "prepared":
      return "review";
    case "waiting":
      return "blocked";
    case "ready":
      return "todo";
    default:
      return "blocked";
  }
};
const unlocksOf = (step) => steps.filter((s) => s.deps.includes(step.id)).map((s) => s.id);
const detailsOf = (step) =>
  [
    `### ${step.id}. ${step.title}`,
    `**Status:** ${labelOf(step)}`,
    `**Depends on:** ${step.deps.join(", ") || "No prerequisites"}`,
    `**Unlocks:** ${unlocksOf(step).join(", ") || "None"}`,
    ...step.evidence,
    `**Source:** ${values.roadmap} (step ${step.id})`,
  ].join("\n\n");
const phases = [...new Set(steps.map((s) => s.phase))];
const slug = roadmapPath
  .split("/")
  .pop()
  .replace(/^\d{4}-\d{2}-\d{2}-/, "")
  .replace(/\.md$/, "");
const title = values.title ?? `Roadmap / ${slug}`;
const landedCount = LANDED.size;
const completion = Math.round((landedCount / steps.length) * 100);
const summary =
  `${landedCount} / ${steps.length} steps landed (${completion}%). ` +
  "Unweighted delivery completion. Snapshot from the roadmap document; " +
  "re-generate after a step lands, is prepared, or waits on the user.";
const outDir = resolve(values.out ?? join(process.cwd(), "roadmap-graph", slug));
mkdirSync(outDir, { recursive: true });

// --- Graph (collapse the landed path into one display anchor) ---------------

const collapse = landedCount > collapseLanded;
const remaining = steps.filter((s) => !LANDED.has(s.id));
const groupIdOf = (p) => `g-${phases.indexOf(p)}`;
const graphNodes = phases.map((p) => ({ id: groupIdOf(p), type: "group", label: p }));
if (collapse) {
  graphNodes.push({
    id: "landed",
    type: "milestone",
    label: `${landedCount} steps landed`,
    sublabel: "Completed path",
    status: "done",
    details:
      `The ${landedCount} landed leaf steps are ${[...LANDED].join(", ")}. ` +
      "This display anchor represents them; it is not a new step.",
  });
}
const visible = collapse ? remaining : steps;
for (const step of visible) {
  if (LANDED.has(step.id) && collapse) continue;
  graphNodes.push({
    id: step.id,
    type: "task",
    label: `${step.id} · ${step.title}`,
    sublabel: labelOf(step),
    status: pluginStatusOf(step),
    group: groupIdOf(step.phase),
    emphasis: statusOf(step) === "review" || statusOf(step) === "waiting",
    details: detailsOf(step),
  });
}
const edgeList = remaining.flatMap((step) =>
  step.deps.map((dep) => ({
    from: LANDED.has(dep) && collapse ? "landed" : dep,
    to: step.id,
    kind: "depends",
  })),
);
const edges = [...new Map(edgeList.map((e) => [`${e.from}->${e.to}`, e])).values()];
const edgeKeys = new Set(edges.map((e) => `${e.from}->${e.to}`));
const focus = (ids) => ids.filter((id) => visible.some((s) => s.id === id) || id === "landed");
const walkSteps = [];
const frontier = remaining.find((s) => ["review", "prepared", "in_progress"].includes(statusOf(s)));
if (frontier) {
  walkSteps.push({
    title: `Finish step ${frontier.id} first`,
    text: `Step ${frontier.id} (${frontier.title}) unlocks ${unlocksOf(frontier).join(", ") || "nothing"}.`,
    focus: focus([frontier.id, ...unlocksOf(frontier)]),
  });
}
const independent = remaining.filter((s) => s.deps.every((d) => LANDED.has(d)));
if (independent.length > 1) {
  walkSteps.push({
    title: "Independent work",
    text: `${independent.map((s) => s.id).join(" and ")} do not depend on each other; they can run in parallel.`,
    focus: focus(independent.map((s) => s.id)),
  });
}
const sinks = remaining.filter((s) => unlocksOf(s).length === 0);
if (sinks.length) {
  walkSteps.push({
    title: "The tail of the roadmap",
    text: `Steps ${sinks.map((s) => s.id).join(", ")} are not depended on by any other step.`,
    focus: focus(sinks.map((s) => s.id)),
  });
}
const graph = { type: "graph", title, summary, nodes: graphNodes, edges, steps: walkSteps };

// --- Table (the execution ledger; use when a step opens many PRs) -----------

const table = {
  type: "table",
  title: "Roadmap / execution ledger",
  summary,
  columns: [
    { key: "step", label: "Step", width: 65 },
    { key: "title", label: "Deliverable", width: 260 },
    { key: "status", label: "Status", type: "badge", width: 220 },
    { key: "depends", label: "Needs", width: 95 },
    { key: "phase", label: "Phase", type: "badge", width: 130 },
  ],
  initial: { pageSize: 25 },
  controls: [
    {
      id: "scope",
      type: "buttons",
      options: [
        { label: `All ${steps.length}` },
        { label: "Remaining", where: [{ key: "landed", op: "eq", value: false }] },
        {
          label: "Needs you",
          where: [{ key: "status", op: "eq", value: "Needs you" }],
        },
      ],
    },
    { id: "phase", type: "select", column: "phase", label: "Phase" },
    { id: "search", type: "search", placeholder: "Find a step or blocker" },
  ],
  data: steps.map((step) => ({
    step: step.id,
    title: step.title,
    status: labelOf(step),
    depends: step.deps.join(", ") || "—",
    phase: step.phase,
    landed: LANDED.has(step.id),
    details: detailsOf(step),
  })),
};

// --- Pulse (stats + phase chart) --------------------------------------------

const stats = {
  type: "stats",
  title: "Roadmap / delivery pulse",
  summary,
  items: [
    { label: "Steps landed", value: `${landedCount} / ${steps.length}` },
    { label: "Delivery completion", value: completion, unit: "%" },
    {
      label: "In progress",
      value: steps.filter((s) => ["in_progress", "review", "prepared"].includes(statusOf(s)))
        .length,
    },
    { label: "Needs you", value: steps.filter((s) => statusOf(s) === "waiting").length },
  ],
};
const phaseChart = {
  type: "chart",
  chart: "bar",
  title: "Landed steps by phase",
  summary: "Unweighted landed counts; phases are display groups, not a serial schedule.",
  x: "phase",
  y: ["landed", "remaining"],
  stacked: true,
  colors: ["#5b9c7b", "#d9d7e3"],
  data: phases.map((p) => {
    const scoped = steps.filter((s) => s.phase === p);
    const landed = scoped.filter((s) => LANDED.has(s.id)).length;
    return { phase: p, landed, remaining: scoped.length - landed };
  }),
};

// --- The single explorer view (source-backed; the agent updates the file) ---

// show_view creates a new store entry on every call and has no update or
// delete, so a static payload would pile up in Live Views on each progress
// update. A file source re-executes on refresh under the same view id:
// the agent re-runs this generator and the explorer view just moves.
// Only rows refresh — the stored spec (title, columns, controls) does not —
// so the title is the stable canonical one and the summary carries no
// counts, which would go stale in the stored spec.
const tablePath = join(outDir, "table.json");
const relativeTablePath = relative(process.cwd(), tablePath);
const liveView = {
  type: "table",
  title,
  summary: `Live view of ${values.roadmap}. The agent regenerates table.json as steps move and this view refreshes from that file; the roadmap document and todos stay the ledger.`,
  columns: table.columns,
  initial: table.initial,
  controls: table.controls,
  refresh: 30,
  source: {
    kind: "file",
    path: relativeTablePath.startsWith("..") ? tablePath : relativeTablePath,
    format: "json",
    rows: "data",
  },
};

// --- Write + verify ----------------------------------------------------------

for (const [name, payload] of Object.entries({
  graph,
  table,
  stats,
  "phase-chart": phaseChart,
  "live-view": liveView,
})) {
  writeFileSync(join(outDir, `${name}.json`), `${JSON.stringify(payload, null, 2)}\n`);
}
assert.equal(table.data.length, steps.length);
assert.equal(table.data.filter((r) => r.landed).length, landedCount);
assert.equal(edgeKeys.size, edges.length);
assert.equal(
  phaseChart.data.reduce((n, p) => n + p.landed + p.remaining, 0),
  steps.length,
);
console.log(
  `Generated from ${values.roadmap}: ${steps.length} steps, ${landedCount} landed ` +
    `(${completion}%), ${remaining.length} remaining, ${edges.length} edges, ` +
    `${graphNodes.length} graph nodes (collapsed: ${collapse}) -> ${outDir}`,
);
if (values["inline-fences"]) {
  for (const [name, payload] of Object.entries({
    graph,
    table,
    stats,
    "phase-chart": phaseChart,
  })) {
    console.log(`\n\`\`\`paseo-view\n${JSON.stringify(payload)}\n\`\`\` // ${name}`);
  }
}
