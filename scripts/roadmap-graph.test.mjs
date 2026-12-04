import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Black-box tests for skills/execute-roadmap/references/roadmap-graph.mjs:
// the generator is a CLI, so each test runs it in a temp directory against
// a synthetic roadmap and asserts on the payloads it writes. This file is
// covered by CI through the `scripts/*.test.mjs` glob (extensions.yml) and
// by `npm run precommit`, which always runs the script tests.

const script = fileURLToPath(
  new URL("../skills/execute-roadmap/references/roadmap-graph.mjs", import.meta.url),
);
const ROADMAP = "2026-01-01-widget.md";

const SMALL = `# Roadmap: widget

## Roadmap

### Make it easy

### 1. First step

**Depends on:** No prerequisites

**Landed:** abc123 · 2026-01-01

### 2. Second step

**Depends on:** 1

### 3. Third step

**Depends on:** 1

**Prepared:** PR #1

### The change

### 4. Fourth step

**Depends on:** 2, 3

### 5. Fifth step

**Depends on:** 4

**Canceled by user:** not now

### 6a. Sixth step

**Depends on:** 4
`;

const MANY_LANDED = [
  "# Roadmap: widget\n\n## Roadmap\n\n### Make it easy\n",
  ...[1, 2, 3, 4, 5, 6, 7].map(
    (n) =>
      `### ${n}. Step ${n}\n\n**Depends on:** ${n === 1 ? "No prerequisites" : n - 1}\n\n**Landed:** abc${n} · 2026-01-01\n`,
  ),
  "### The change\n\n### 8. Eighth step\n\n**Depends on:** 1–7\n\n### 9. Ninth step\n\n**Depends on:** 8\n",
].join("\n");

function run(t, roadmap, { status, args = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "roadmap-graph-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, ROADMAP), roadmap);
  const runArgs = ["--roadmap", ROADMAP, "--out", "out", ...args];
  if (status !== undefined) {
    writeFileSync(join(dir, "status.json"), JSON.stringify(status));
    runArgs.push("--status", "status.json");
  }
  const result = spawnSync(process.execPath, [script, ...runArgs], {
    cwd: dir,
    encoding: "utf8",
  });
  const read = (name) => JSON.parse(readFileSync(join(dir, "out", `${name}.json`), "utf8"));
  return { dir, result, read };
}

function ok(t, roadmap, options) {
  const { result, read, dir } = run(t, roadmap, options);
  assert.equal(result.status, 0, result.stderr);
  return { read, dir };
}

const row = (table, step) => table.data.find((r) => r.step === step);

void test("parses steps, phases and deps into table, graph, stats and phase chart", (t) => {
  const { read } = ok(t, SMALL);
  const table = read("table");
  assert.equal(table.data.length, 6);
  assert.deepEqual(
    table.data.map((r) => r.step),
    ["1", "2", "3", "4", "5", "6a"],
  );
  // Document-derived states: landed evidence, ready (deps met), prepared,
  // blocked (deps unmet), canceled.
  assert.equal(row(table, "1").status, "Landed");
  assert.equal(row(table, "1").landed, true);
  assert.equal(row(table, "2").status, "Ready");
  assert.equal(row(table, "3").status, "Prepared — awaiting merge");
  assert.equal(row(table, "4").status, "Blocked");
  assert.equal(row(table, "5").status, "Canceled by user");
  assert.equal(row(table, "6a").phase, "The change");
  assert.match(row(table, "3").details, /\*\*Prepared:\*\* PR #1/);

  const stats = read("stats");
  assert.deepEqual(stats.items, [
    { label: "Steps landed", value: "1 / 6" },
    { label: "Delivery completion", value: 17, unit: "%" },
    { label: "In progress", value: 1 },
    { label: "Needs you", value: 0 },
  ]);

  const phaseChart = read("phase-chart");
  assert.deepEqual(phaseChart.data, [
    { phase: "Make it easy", landed: 1, remaining: 2 },
    { phase: "The change", landed: 0, remaining: 3 },
  ]);

  const graph = read("graph");
  assert.equal(graph.type, "graph");
  assert.deepEqual(
    graph.nodes.filter((n) => n.type === "group").map((n) => n.label),
    ["Make it easy", "The change"],
  );
  // No collapse with one landed step: every step is a node.
  assert.equal(graph.nodes.filter((n) => n.type === "task").length, 6);
  assert.deepEqual(
    graph.edges.map((e) => `${e.from}->${e.to}`),
    ["1->2", "1->3", "2->4", "3->4", "4->5", "4->6a"],
  );
  assert.ok(graph.edges.every((e) => e.kind === "depends"));
});

void test("status overrides win over the document, incl. waiting", (t) => {
  const { read } = ok(t, SMALL, { status: { 2: "in_progress", 4: "waiting" } });
  const table = read("table");
  assert.equal(row(table, "2").status, "In progress");
  assert.equal(row(table, "4").status, "Needs you");
  const graph = read("graph");
  const node4 = graph.nodes.find((n) => n.id === "4");
  assert.equal(node4.status, "blocked");
  assert.equal(node4.sublabel, "Needs you");
  assert.equal(node4.emphasis, true);
  assert.deepEqual(read("stats").items[3], { label: "Needs you", value: 1 });
});

void test("collapses many landed steps into one anchor and expands range deps", (t) => {
  const { read } = ok(t, MANY_LANDED, { status: { 8: "waiting" } });
  const graph = read("graph");
  const anchor = graph.nodes.find((n) => n.id === "landed");
  assert.equal(anchor.type, "milestone");
  assert.equal(anchor.label, "7 steps landed");
  assert.match(anchor.details, /1, 2, 3, 4, 5, 6, 7/);
  // Landed steps are not nodes of their own; the tail is.
  assert.deepEqual(
    graph.nodes.filter((n) => n.type === "task").map((n) => n.id),
    ["8", "9"],
  );
  // Range dep 1–7 folds into the anchor as a single edge.
  assert.deepEqual(graph.edges, [
    { from: "landed", to: "8", kind: "depends" },
    { from: "8", to: "9", kind: "depends" },
  ]);
  assert.deepEqual(read("stats").items[0], { label: "Steps landed", value: "7 / 9" });
  assert.deepEqual(read("stats").items[1], { label: "Delivery completion", value: 78, unit: "%" });
});

void test("live-view is the single source-backed explorer view", (t) => {
  const { read } = ok(t, SMALL);
  const live = read("live-view");
  assert.equal(live.type, "table");
  assert.equal(live.title, "Roadmap / widget");
  assert.equal(live.refresh, 30);
  assert.deepEqual(live.source, {
    kind: "file",
    path: "out/table.json",
    format: "json",
    rows: "data",
  });
  // No static rows and no counts: only rows refresh from the source, so
  // anything the stored spec carries must stay true as steps move.
  assert.equal("data" in live, false);
  assert.doesNotMatch(live.summary, /\d+ \/ \d+/);
  assert.deepEqual(live.columns, read("table").columns);
  assert.deepEqual(live.controls, read("table").controls);
});

void test("re-running into the same out updates the one view in place", (t) => {
  const first = run(t, SMALL);
  assert.equal(first.result.status, 0, first.result.stderr);
  const liveBefore = first.read("live-view");
  const filesBefore = readdirSync(join(first.dir, "out")).sort();

  writeFileSync(
    join(first.dir, "status.json"),
    JSON.stringify({ 2: "landed", 3: "landed", 4: "landed" }),
  );
  const rerun = spawnSync(
    process.execPath,
    [script, "--roadmap", ROADMAP, "--out", "out", "--status", "status.json"],
    {
      cwd: first.dir,
      encoding: "utf8",
    },
  );
  assert.equal(rerun.status, 0, rerun.stderr);

  // Same registration, same file set: the agent updates the file and the
  // explorer view moves, instead of a new show_view entry per update.
  assert.deepEqual(first.read("live-view"), liveBefore);
  assert.deepEqual(readdirSync(join(first.dir, "out")).sort(), filesBefore);
  assert.equal(row(first.read("table"), "4").status, "Landed");
  assert.deepEqual(first.read("stats").items[0], { label: "Steps landed", value: "4 / 6" });
});

void test("rejects a missing roadmap, unknown deps, bad status values and duplicates", (t) => {
  const missing = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr + missing.stdout, /--roadmap is required/);

  const cases = [
    { roadmap: "### 1. Only\n\n**Depends on:** 9\n", pattern: /depends on unknown step 9/ },
    { roadmap: SMALL, status: { 1: "done" }, pattern: /--status value/ },
    { roadmap: "### 1. Dup\n\n### 1. Dup again\n", pattern: /duplicate step ids/ },
    { roadmap: "# No steps here\n", pattern: /no roadmap steps found/ },
    { roadmap: SMALL, args: ["--collapse-landed", "0"], pattern: /positive integer/ },
  ];
  for (const { roadmap, status, args, pattern } of cases) {
    const { result } = run(t, roadmap, { status, args });
    assert.notEqual(result.status, 0, roadmap);
    assert.match(result.stderr + result.stdout, pattern);
  }
});
