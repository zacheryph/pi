#!/usr/bin/env node
/** Real pinned-daemon Ideas regression; uses a new private work directory and no API key. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { PASEO_VERSION } from "./paseo-harness.mjs";
import { assertPortFree, prepareWork, stopHarness } from "./ideas-probe-cleanup.mjs";
const here = dirname(fileURLToPath(import.meta.url)),
  root = resolve(here, "../../../..");
const { values } = parseArgs({
  options: {
    work: { type: "string" },
    "paseo-install": { type: "string" },
    port: { type: "string", default: "38775" },
    out: { type: "string" },
  },
});
const runId = randomUUID(),
  work = resolve(values.work ?? join(tmpdir(), "ideas-launch-" + runId));
const port = values.port,
  address = `tcp://127.0.0.1:${port}`,
  out = resolve(values.out ?? join(work, "ideas-launch.json"));
await assertPortFree(port);
// A probe must never reload or stop an interactive harness or touch its Ideas state.
await prepareWork(work, values["paseo-install"], PASEO_VERSION);
let createHostClient, createHostTransportFactory, createPaseoApi;
const clients = new Set(),
  knownIdeas = new Set(),
  report = { version: 1, runId, paseoVersion: PASEO_VERSION, cases: {} };
const LAUNCH = "ideas.launch",
  RECOVER = "ideas.recover",
  REFRESH = "ideas.refresh";
function harness(...args) {
  return execFileSync(process.execPath, [join(here, "paseo-harness.mjs"), ...args], {
    cwd: root,
    env: {
      ...process.env,
      PI_PASEO_HARNESS: work,
      npm_config_cache: process.env.npm_config_cache ?? join(work, "npm-cache"),
    },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}
async function until(name, fn, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw Error(`Timed out: ${name}`);
}
async function connect(discard = { enabled: false, count: 0 }) {
  const factory = createHostTransportFactory(address);
  const client = createHostClient(address, {
    clientId: `ideas-launch-review-${randomUUID()}`,
    clientType: "cli",
    reconnect: { enabled: false },
    transportFactory(options) {
      const transport = factory(options);
      return {
        ...transport,
        onMessage(handler) {
          return transport.onMessage((data, binary) => {
            if (discard.enabled) {
              discard.count++;
              return;
            }
            return handler(data, binary);
          });
        },
      };
    },
  });
  clients.add(client);
  await client.connect();
  return { client, api: createPaseoApi(client) };
}
async function rpc(client, name, input) {
  return client.invokePluginRpc("ideas", name, input);
}
async function ok(client, name, input) {
  const value = await rpc(client, name, input);
  assert.equal(value.ok, true, JSON.stringify(value));
  return value.value;
}
async function failure(client, name, input) {
  const result = await rpc(client, name, input);
  assert.equal(result.ok, false, JSON.stringify(result));
  return result.error;
}
async function get(client, id) {
  return ok(client, "ideas.get", { id });
}
async function refreshAll(client) {
  for (const id of knownIdeas) await ok(client, REFRESH, { id });
}
async function diskIdea(id) {
  return JSON.parse(await readFile(`${work}/paseo-home/plugin-data/ideas/state.json`, "utf8"))
    .ideas[id];
}
async function make(client, workspace, name) {
  const idea = await ok(client, "ideas.create", {
    text: `${runId} ${name}`,
    placement: { projectId: workspace.projectId, workspaceId: workspace.id },
  });
  knownIdeas.add(idea.id);
  const { revision, updatedAt: _updatedAt, ...draft } = idea.draft;
  const saved = await ok(client, "launch-draft.save", {
    id: idea.id,
    expectedRevision: revision,
    draft: {
      ...draft,
      prompt: `Prove ${runId} ${name}.`,
      title: `${runId} ${name}`,
      workspaceId: workspace.id,
      provider: "pi",
      model: "pi-scripted/scripted-model",
      modeId: null,
      thinkingOptionId: null,
      options: {},
    },
  });
  return { id: idea.id, revision: saved.revision };
}
const startInput = (idea) => ({ id: idea.id, expectedRevision: idea.revision });
// Resolve every identity this run actually claimed; no recent-N listing proves absence.
async function count(api) {
  let present = 0;
  for (const id of knownIdeas) {
    const intent = (await diskIdea(id)).launch;
    if (intent && (await api.agents.ref(intent.request.agentId).refresh())) present++;
  }
  return present;
}
async function checkAgent(api, id) {
  const saved = await diskIdea(id);
  assert.ok(saved.launch);
  const agent = (await api.agents.ref(saved.launch.request.agentId).refresh())?.agent;
  assert.ok(agent);
  assert.equal(agent.id, saved.launch.request.agentId);
  assert.equal(agent.workspaceId, saved.launch.workspaceId);
  for (const [key, value] of Object.entries(saved.launch.request.metadata))
    assert.deepEqual(agent.metadata[key], value);
  assert.equal(agent.cwd, `${work}/demo-repo`);
  return agent;
}
try {
  console.log(harness("up", "--port", String(port), "--plugin", `${root}/paseo/ideas`));
  const sdk = join(work, "paseo/node_modules/@getpaseo/client/dist");
  ({ createHostClient, createHostTransportFactory } = await import(
    pathToFileURL(join(sdk, "node/index.js")).href
  ));
  ({ createPaseoApi } = await import(pathToFileURL(join(sdk, "index.js")).href));
  await writeFile(
    `${work}/scenario`,
    `${root}/.agents/skills/paseo-screenshot/scenarios/ideas-contract.ts`,
  );
  let a = await connect(),
    b = await connect();
  const workspace = await a.api.workspaces.open(`${work}/demo-repo`);
  report.workspace = { id: workspace.id, directory: workspace.directory };
  // Invalid local selections must leave an editable acknowledged draft and no intent.
  const invalid = await make(a.client, workspace, "invalid selections");
  let revision = invalid.revision;
  const invalidCases = [];
  for (const change of [
    { workspaceId: "wks_no_such_workspace" },
    { provider: "no-such-provider" },
    { model: "no-such-model" },
    { prompt: "   " },
    { options: { notARealControl: "invalid" } },
  ]) {
    const current = await ok(a.client, "launch-draft.get", { id: invalid.id });
    const { revision: old, updatedAt: _updatedAt, ...draft } = current;
    const saved = await ok(a.client, "launch-draft.save", {
      id: invalid.id,
      expectedRevision: old,
      draft: {
        ...draft,
        workspaceId: workspace.id,
        provider: "pi",
        model: "pi-scripted/scripted-model",
        prompt: `Valid prompt ${runId}`,
        options: {},
        ...change,
      },
    });
    revision = saved.revision;
    const error = await failure(a.client, LAUNCH, { id: invalid.id, expectedRevision: revision });
    assert.equal((await get(a.client, invalid.id)).launch, null);
    assert.equal((await diskIdea(invalid.id)).launch, null);
    invalidCases.push({ change, error });
  }
  report.cases.validation = { cases: invalidCases.length, editableDraftRetained: true };
  const first = await make(a.client, workspace, "concurrent");
  const before = await count(a.api);
  const [one, two] = await Promise.all([
    ok(a.client, LAUNCH, startInput(first)),
    ok(b.client, LAUNCH, startInput(first)),
  ]);
  const firstState = await get(a.client, first.id);
  assert.equal(firstState.launch.status, "started");
  const firstId = firstState.launch.agentId;
  assert.equal((await get(b.client, first.id)).launch.agentId, firstId);
  await a.api.agents.ref(firstId).waitForFinish(30000);
  await checkAgent(a.api, first.id);
  assert.equal(await count(a.api), before + 1);
  report.cases.concurrent = {
    before,
    after: await count(a.api),
    agentId: firstId,
    results: [one, two],
  };
  const lost = await make(a.client, workspace, "lost response"),
    discard = { enabled: false, count: 0 },
    lossy = await connect(discard);
  const beforeLost = await count(a.api);
  discard.enabled = true;
  const unseen = rpc(lossy.client, LAUNCH, startInput(lost)).then(
    () => "received success",
    () => "closed without success",
  );
  const started = await until("other client sees durable Started", async () => {
    const idea = await get(a.client, lost.id);
    return idea.launch?.status === "started" ? idea : null;
  });
  const lostId = started.launch.agentId;
  await a.api.agents.ref(lostId).waitForFinish(30000);
  // The agent can finish before the reply to its launch arrives.
  await until("the lossy client discarded a reply", async () => discard.count > 0);
  discard.enabled = false;
  await lossy.client.close();
  clients.delete(lossy.client);
  assert.equal(await unseen, "closed without success");
  const recovered = await ok(b.client, RECOVER, { id: lost.id });
  assert.equal((await get(b.client, lost.id)).launch.agentId, lostId);
  assert.equal(await count(a.api), beforeLost + 1);
  report.cases.lostResponse = {
    before: beforeLost,
    after: await count(a.api),
    discardedMessages: discard.count,
    agentId: lostId,
    recovered,
  };
  const beforeRestart = await count(a.api);
  await Promise.all([...clients].map((c) => c.close()));
  clients.clear();
  report.restartCleanup = await stopHarness({ work, port, harness });
  console.log(harness("up", "--port", String(port)));
  a = await connect();
  b = await connect();
  await refreshAll(a.client);
  await ok(a.client, RECOVER, { id: lost.id });
  assert.equal((await get(a.client, lost.id)).launch.agentId, lostId);
  assert.equal(await count(a.api), beforeRestart);
  await checkAgent(a.api, lost.id);
  report.cases.restart = {
    before: beforeRestart,
    after: await count(a.api),
    sameAgentId: lostId,
    gracefulRestartOnly: true,
  };
  await ok(a.client, "ideas.archive", { id: first.id });
  assert.ok(!(await a.api.agents.ref(firstId).refresh()).agent.archivedAt);
  await ok(a.client, "ideas.restore", { id: first.id });
  await refreshAll(a.client);
  assert.equal((await get(a.client, first.id)).archivedAt, null);
  report.cases.manualArchive = { hostUntouched: true };
  await a.api.agents.ref(firstId).archive();
  await until(
    "host archive archives idea",
    async () => (await get(a.client, first.id)).archivedAt !== null,
  );
  await ok(a.client, "ideas.restore", { id: first.id });
  await refreshAll(a.client);
  assert.equal((await get(a.client, first.id)).archivedAt, null);
  assert.equal((await get(a.client, first.id)).launch.agentId, firstId);
  report.cases.agentArchive = { automatic: true, restoreStableAfterRefresh: true };
  const otherDir = `${work}/workspace-archive-${runId}`;
  await mkdir(otherDir, { recursive: true });
  const other = await a.api.workspaces.open(otherDir),
    third = await make(a.client, other, "workspace archive");
  await ok(a.client, LAUNCH, startInput(third));
  const thirdState = await get(a.client, third.id),
    thirdId = thirdState.launch.agentId;
  await a.api.agents.ref(thirdId).waitForFinish(30000);
  const beforeWorkspaceArchive = await count(a.api);
  const archivedWorkspace = await a.api.workspaces.ref(other.id).archive();
  assert.equal(archivedWorkspace.error, null);
  await until(
    "workspace archive archives idea",
    async () => (await get(a.client, third.id)).archivedAt !== null,
  );
  assert.equal(await count(a.api), beforeWorkspaceArchive);
  report.cases.workspaceArchive = {
    automatic: true,
    stableAgentCount: beforeWorkspaceArchive,
    agentId: thirdId,
  };
  await a.client.deleteAgent(lostId);
  await refreshAll(a.client);
  const deleted = await get(a.client, lost.id);
  assert.equal(deleted.launch.agentId, lostId);
  assert.equal(deleted.launch.status, "missing");
  assert.ok(deleted.archivedAt !== null);
  const deletedIntent = (await diskIdea(lost.id)).launch.request;
  await ok(a.client, "ideas.restore", { id: lost.id });
  await refreshAll(a.client);
  assert.equal((await get(a.client, lost.id)).launch.agentId, lostId);
  assert.deepEqual((await diskIdea(lost.id)).launch.request, deletedIntent);
  const beforeStaleRetry = await count(a.api);
  await rpc(a.client, LAUNCH, startInput(lost));
  assert.equal(await count(a.api), beforeStaleRetry);
  report.cases.delete = {
    missing: true,
    archived: true,
    intentRetained: true,
    noReplacementOnRetry: true,
  };
  report.passed = true;
  console.log("PASS product launch race, reply loss, restart, validation and lifecycle");
} catch (error) {
  report.passed = false;
  report.error = error.stack ?? String(error);
  process.exitCode = 1;
  console.error(report.error);
} finally {
  await Promise.all([...clients].map((client) => client.close().catch(() => {})));
  try {
    report.cleanup = await stopHarness({ work, port, harness });
  } catch (error) {
    report.cleanupError = String(error);
    report.passed = false;
    process.exitCode = 1;
    console.error(error);
  }
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  console.log(`Evidence: ${out}`);
}
