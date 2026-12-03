/** Generate deterministic Graph & Tables inputs and scripted-model scenarios. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { bundle: { type: "string" }, scenarios: { type: "string" } },
});
const here = dirname(fileURLToPath(import.meta.url));
const phases = ["Prepare", "Provider", "Channel", "Native UI", "Retire"];
/** @type {Array<[string, string, string[], number, string?]>} */
const source = [
  ["1", "Host-neutral registry", [], 0],
  ["2", "Paseo import mode", ["1"], 0],
  ["3", "Paseo harness", [], 0],
  ["4", "Import provider", ["2"], 1],
  ["5", "Remove adapters", ["4"], 1],
  ["6a", "Sessions & timeline", ["1", "3", "5"], 1],
  ["6b", "Provider parity", ["6a"], 1],
  ["7", "Private channel", ["6a"], 2],
  ["8", "Per-view events", ["7"], 2],
  ["9", "Actions & forms", ["8"], 2, "In progress / PR review"],
  ["10", "Session lifecycle", ["8"], 2, "Needs you"],
  ["11a", "Native todos & counts", ["8"], 3, "Ready"],
  ["11b", "Subagent sessions", ["8", "9"], 3, "Blocked"],
  ["11c", "Profiles & questions", ["9"], 3, "Blocked"],
  ["12", "Attention & push", ["9", "10"], 3, "Blocked"],
  ["13", "Pi panel", ["8"], 3, "In progress"],
  ["14", "Retire bb", ["12"], 4, "Blocked / approval gate"],
];
const steps = source.map(([id, title, deps, phase, status = "Landed"]) => ({
  id,
  title,
  deps,
  phase,
  status,
}));
assert.equal(steps.length, 17);
assert.equal(steps.filter((step) => step.status === "Landed").length, 9);
assert.equal(
  steps.reduce((total, step) => total + step.deps.length, 0),
  19,
);
const summary =
  "Fictional comparison snapshot: 9 / 17 steps landed (53%). Not live progress. Unweighted delivery completion.";
const details = (step) =>
  [
    `### ${step.id}. ${step.title}`,
    `**Status:** ${step.status}`,
    `**Depends on:** ${step.deps.join(", ") || "No prerequisites"}`,
    `**Unlocks:** ${
      steps
        .filter((candidate) => candidate.deps.includes(step.id))
        .map((candidate) => candidate.id)
        .join(", ") || "None"
    }`,
    step.id === "9"
      ? "**Sample evidence:** dismiss and reply verified; questionnaire round-trip remains in review. PR review is still in progress."
      : "",
    step.id === "10"
      ? "**Sample question:** confirm stopped-session behavior. This is illustrative, not a real pending request."
      : "",
    step.id === "14"
      ? "**Gate:** parity acceptance criteria for 6–12 and your explicit go-ahead. Dependency completion is not approval."
      : "",
    "**Source:** docs/roadmaps/2026-12-02-paseo-pi.md",
  ]
    .filter(Boolean)
    .join("\n\n");
const pluginStatus = (step) =>
  step.status === "Landed"
    ? "done"
    : step.id === "9"
      ? "review"
      : step.id === "13"
        ? "active"
        : step.id === "11a"
          ? "todo"
          : "blocked";
const remaining = steps.filter((step) => step.status !== "Landed");
const graph = {
  type: "graph",
  title: "Roadmap / dependency focus",
  summary,
  nodes: [
    { id: "channel", type: "group", label: "Channel & lifecycle" },
    { id: "native", type: "group", label: "Native UI" },
    { id: "retire", type: "group", label: "Retirement gate" },
    {
      id: "8",
      type: "milestone",
      label: "9 steps landed",
      sublabel: "Completed path through step 8",
      status: "done",
      details:
        "The nine completed leaf steps are 1, 2, 3, 4, 5, 6a, 6b, 7 and 8. This display anchor represents them; it is not a new step.",
    },
    ...remaining.map((step) => ({
      id: step.id,
      type: "task",
      label: `${step.id} · ${step.title}`,
      sublabel: step.status,
      status: pluginStatus(step),
      group: step.phase === 2 ? "channel" : step.phase === 3 ? "native" : "retire",
      emphasis: step.id === "9",
      details: details(step),
      ...(step.id === "14"
        ? {
            items: [
              { label: "Parity criteria", status: "todo" },
              { label: "Your go-ahead", status: "todo" },
            ],
          }
        : {}),
    })),
  ],
  edges: remaining.flatMap((step) =>
    step.deps.map((from) => ({ from, to: step.id, kind: "depends" })),
  ),
  steps: [
    {
      title: "Actions unlock three branches",
      text: "Finishing step 9 unlocks 11b and 11c and removes one dependency of 12.",
      focus: ["8", "9", "11b", "11c", "12"],
    },
    {
      title: "Independent work",
      text: "Native todos and the Pi panel depend on landed view events, not actions.",
      focus: ["8", "11a", "13"],
    },
    {
      title: "Retirement stays gated",
      text: "Step 14 requires Attention plus parity and explicit user approval.",
      focus: ["10", "12", "14"],
    },
  ],
};
const table = {
  type: "table",
  title: "Roadmap / execution ledger",
  summary,
  columns: [
    { key: "step", label: "Step", width: 65 },
    { key: "title", label: "Deliverable", width: 230 },
    { key: "status", label: "Status", type: "badge", width: 190 },
    { key: "depends", label: "Needs", width: 95 },
    { key: "phase", label: "Phase", type: "badge", width: 110 },
  ],
  initial: { pageSize: 25 },
  controls: [
    {
      id: "scope",
      type: "buttons",
      options: [
        { label: "All 17" },
        { label: "Remaining", where: [{ key: "landed", op: "eq", value: false }] },
        { label: "Needs you", where: [{ key: "step", op: "eq", value: "10" }] },
      ],
    },
    { id: "phase", type: "select", column: "phase", label: "Phase" },
    { id: "search", type: "search", placeholder: "Find a step or blocker" },
  ],
  data: steps.map((step) => ({
    step: step.id,
    title: step.title,
    status: step.status,
    depends: step.deps.join(", ") || "—",
    phase: phases[step.phase],
    landed: step.status === "Landed",
    details: details(step),
  })),
};
const stats = {
  type: "stats",
  title: "Roadmap / delivery pulse",
  summary,
  items: [
    { label: "Steps landed", value: "9 / 17" },
    { label: "Delivery completion", value: 53, unit: "%" },
    { label: "In progress", value: 2 },
    { label: "Needs you", value: 1 },
  ],
};
const phaseChart = {
  type: "chart",
  chart: "bar",
  title: "Landed steps by delivery phase",
  summary: "Unweighted landed counts; phases are display groups, not a serial schedule.",
  x: "phase",
  y: ["landed", "remaining"],
  stacked: true,
  colors: ["#5b9c7b", "#d9d7e3"],
  data: phases.map((phase, index) => {
    const scoped = steps.filter((step) => step.phase === index);
    const landed = scoped.filter((step) => step.status === "Landed").length;
    return { phase, landed, remaining: scoped.length - landed };
  }),
};
mkdirSync(here, { recursive: true });
for (const [name, payload] of Object.entries({ graph, table, stats, "phase-chart": phaseChart })) {
  writeFileSync(join(here, `${name}.json`), `${JSON.stringify(payload, null, 2)}\n`);
}
if (values.scenarios && values.bundle) {
  const scenarioDir = resolve(values.scenarios);
  mkdirSync(scenarioDir, { recursive: true });
  const scenarioModule = join(resolve(values.bundle), "packages/pi-scripted-model/src/scenario.ts");
  const fence = (payload) => `\`\`\`paseo-view\n${JSON.stringify(payload)}\n\`\`\``;
  for (const [name, payloads] of Object.entries({
    graph: [graph],
    table: [table],
    pulse: [stats, phaseChart],
  })) {
    const reply = `## ${name === "graph" ? "Dependency map" : name === "table" ? "Execution ledger" : "Delivery pulse"}\n\n${summary}\n\n${payloads.map(fence).join("\n\n")}`;
    writeFileSync(
      join(scenarioDir, `${name}.ts`),
      `import { defineScenario } from ${JSON.stringify(scenarioModule)};\nexport default defineScenario({ title: ${JSON.stringify(`roadmap-${name}`)}, replies: [[${JSON.stringify(reply)}]] });\n`,
    );
  }
}
console.log("Generated 17-step comparison fixtures: graph, table, stats and phase chart.");
