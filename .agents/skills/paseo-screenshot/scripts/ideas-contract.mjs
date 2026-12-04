#!/usr/bin/env node
/**
 * Prove the Ideas launch contract against the real pinned daemon, with no API key.
 *
 *   node .agents/skills/paseo-screenshot/scripts/ideas-contract.mjs \
 *     --work /tmp/pi-paseo-ideas-contract --port 38771 --out /tmp/ideas-contract.json
 *
 * Uses the isolated screenshot harness. The work directory, daemon, agents and storage
 * are disposable. The JSON report contains actual agent counts, not mocked requests.
 * This is a probe, not the Ideas plugin or its storage implementation.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { MODEL, PASEO_VERSION } from "./paseo-harness.mjs";
import { assertPortFree, prepareWork, stopHarness } from "./ideas-probe-cleanup.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");
const { values } = parseArgs({
  options: {
    work: { type: "string" },
    "paseo-install": { type: "string" },
    port: { type: "string", default: "38771" },
    out: { type: "string" },
  },
});
const runId = randomUUID();
const work = resolve(values.work ?? join(tmpdir(), `pi-paseo-ideas-contract-${runId}`));
const out = resolve(values.out ?? join(work, "ideas-contract.json"));
const home = join(work, "paseo-home");
const connection = `tcp://127.0.0.1:${values.port}`;
await assertPortFree(values.port);
await prepareWork(work, values["paseo-install"], PASEO_VERSION);
const clients = new Set();
const report = { version: 1, paseoVersion: PASEO_VERSION, runId, cases: {} };

function harness(...args) {
  return execFileSync(process.execPath, [join(here, "paseo-harness.mjs"), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, PI_PASEO_HARNESS: work },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function until(description, check, timeout = 30_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Timed out: ${description}`);
}

/** The intended server-data convention, with fsync before and after atomic replacement. */
async function replace(file, data) {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(data)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, file);
  const directory = await open(dirname(file), "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

try {
  console.log(`Starting isolated Paseo ${PASEO_VERSION} in ${work}`);
  harness("up", "--port", values.port);
  // A real Pi session, but only a short scripted reply and no extension tool calls.
  await writeFile(join(work, "scenario"), resolve(here, "../scenarios/ideas-contract.ts"));
  const sdk = join(work, "paseo/node_modules/@getpaseo/client/dist");
  const { createHostClient, createHostTransportFactory } = await import(
    pathToFileURL(join(sdk, "node/index.js")).href
  );
  const { createPaseoApi } = await import(pathToFileURL(join(sdk, "index.js")).href);

  async function connect({ discard = { enabled: false, count: 0 } } = {}) {
    const underlying = createHostTransportFactory(connection);
    const client = createHostClient(connection, {
      clientId: `ideas-contract-${randomUUID()}`,
      clientType: "cli",
      reconnect: { enabled: false },
      transportFactory(options) {
        const transport = underlying(options);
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

  let primary = await connect();
  const features = primary.client.getLastServerInfoMessage()?.features;
  assert.equal(features?.creationLifecycle, true, "host needs durable creationLifecycle");
  assert.equal(features?.entityMetadata, true, "host needs entityMetadata");
  report.requiredFeatures = { creationLifecycle: true, entityMetadata: true };
  const workspace = await primary.api.workspaces.open(join(work, "demo-repo"));
  const workspaceId = workspace.id;
  assert.equal(workspace.directory, join(work, "demo-repo"));
  report.workspace = {
    id: workspaceId,
    projectId: workspace.projectId,
    directory: workspace.directory,
    kind: workspace.current().workspaceKind,
  };

  const providers = await primary.api.providers.snapshot({ cwd: workspace.directory });
  const models = await primary.api.providers.listModels("pi", { cwd: workspace.directory });
  const modes = await primary.api.providers.listModes("pi", { cwd: workspace.directory });
  const controls = await primary.api.providers.listControls({
    provider: `pi/${MODEL}`,
    cwd: workspace.directory,
  });
  assert.equal(models.error, null);
  assert.ok(models.models.some(({ id }) => id === MODEL));
  assert.equal(controls.error, null);
  report.form = {
    providers: providers.entries.map(({ provider, status, enabled }) => ({
      provider,
      status,
      enabled,
    })),
    models: models.models.map(({ id, thinkingOptions, defaultThinkingOptionId }) => ({
      id,
      thinkingOptions,
      defaultThinkingOptionId,
    })),
    modes: modes.modes,
    controls: controls.controls,
    options: controls.options,
  };

  const intent = (name) => ({
    version: 1,
    workspaceId,
    request: {
      agentId: randomUUID(),
      idempotencyKey: `ideas-contract:${runId}:${name}`,
      config: { provider: `pi/${MODEL}`, options: controls.options },
      title: `Ideas contract: ${name}`,
      prompt: "Prove one durable Ideas launch.",
      metadata: { "ideas.probe": { runId, name } },
    },
  });
  const create = (api, saved) => api.workspaces.ref(saved.workspaceId).agents.create(saved.request);
  // Exhaust every page: a recent-N list never proves a resource absent.
  const probeAgents = async (api) => {
    const all = [];
    let cursor;
    const cursors = new Set();
    do {
      const page = await api.agents.list({
        filter: { includeArchived: true, includeInternal: true, includeBackground: true },
        // Two created agents force a second page and verify the SDK cursor path.
        page: { limit: 1, ...(cursor ? { cursor } : {}) },
      });
      all.push(...page.entries.map(({ agent }) => agent));
      cursor = page.pageInfo.nextCursor;
      if (cursor) {
        assert.ok(!cursors.has(cursor), "agent pagination must advance");
        cursors.add(cursor);
      }
    } while (cursor);
    return all.filter((agent) => agent.metadata?.["ideas.probe"]?.runId === runId);
  };
  const count = async () => (await probeAgents(primary.api)).length;
  const checkAgent = async (api, saved) => {
    const found = await api.agents.ref(saved.request.agentId).refresh();
    assert.ok(found, "explicit known-id lookup finds the created agent");
    assert.equal(found.agent.id, saved.request.agentId);
    assert.equal(found.agent.workspaceId, saved.workspaceId);
    assert.equal(found.agent.cwd, workspace.directory);
    assert.deepEqual(found.agent.metadata["ideas.probe"], saved.request.metadata["ideas.probe"]);
    return found.agent;
  };

  const concurrent = intent("concurrent");
  const second = await connect();
  const beforeConcurrent = await count();
  const [one, two] = await Promise.all([
    create(primary.api, concurrent),
    create(second.api, concurrent),
  ]);
  assert.equal(one.id, concurrent.request.agentId);
  assert.equal(two.id, one.id);
  await one.waitForFinish(30_000);
  await checkAgent(primary.api, concurrent);
  const afterConcurrent = await count();
  assert.equal(afterConcurrent, beforeConcurrent + 1);
  report.cases.concurrent = { before: beforeConcurrent, after: afterConcurrent, agentId: one.id };

  // A fresh SDK has no local creation-operation cache: the daemon must refuse this.
  const conflicting = await connect();
  await assert.rejects(
    create(conflicting.api, {
      ...concurrent,
      request: { ...concurrent.request, prompt: "A changed request must be refused." },
    }),
    /agent_request_key_conflict/,
  );
  assert.equal(await count(), afterConcurrent);
  report.cases.changedRequest = { rejected: true, freshClient: true, after: await count() };

  // Durably persist the exact request, then suppress every incoming response on its socket.
  // Another client confirms completion, so the initiating client genuinely never sees success.
  const lost = intent("lost-response");
  const savedFile = join(home, "plugin-data/ideas/contract-probe", `${runId}.json`);
  await replace(savedFile, { version: 1, previous: true });
  await replace(savedFile, lost);
  const discard = { enabled: false, count: 0 };
  const lossy = await connect({ discard });
  const lossyWorkspace = lossy.api.workspaces.ref(workspaceId);
  await lossyWorkspace.refresh();
  const beforeLost = await count();
  discard.enabled = true;
  const unseen = lossyWorkspace.agents.create(lost.request).then(
    () => "unexpectedly received success",
    () => "connection closed without a response",
  );
  await until("created agent after discarding replies", () =>
    primary.api.agents.ref(lost.request.agentId).refresh(),
  );
  await primary.api.agents.ref(lost.request.agentId).waitForFinish(30_000);
  assert.ok(discard.count > 0, "the initiating client discarded actual daemon messages");
  discard.enabled = false;
  await lossy.client.close();
  clients.delete(lossy.client);
  assert.equal(await unseen, "connection closed without a response");
  const retry = await create(primary.api, JSON.parse(await readFile(savedFile, "utf8")));
  assert.equal(retry.id, lost.request.agentId);
  const afterLost = await count();
  assert.equal(afterLost, beforeLost + 1);
  report.cases.lostResponse = {
    before: beforeLost,
    after: afterLost,
    discardedMessages: discard.count,
    retryAgentId: retry.id,
  };

  // Demonstrate that a writer exiting after staging a new file leaves the acknowledged
  // canonical version intact. The product repository still needs its own failure tests.
  const staged = `${savedFile}.interrupted.tmp`;
  execFileSync(process.execPath, [
    "--input-type=module",
    "-e",
    "import{openSync,writeFileSync,fsyncSync,closeSync}from'node:fs';const f=openSync(process.argv[1],'wx',0o600);writeFileSync(f,process.argv[2]);fsyncSync(f);closeSync(f);",
    staged,
    '{"version":1,"incompleteReplacement":true}',
  ]);
  assert.deepEqual(JSON.parse(await readFile(savedFile, "utf8")), lost);
  await unlink(staged);
  report.cases.atomicFile = {
    location: savedFile,
    replacedExistingRecord: true,
    stagedExitPreservesCanonical: true,
  };

  const beforeRestart = await count();
  await Promise.all([...clients].map((client) => client.close()));
  clients.clear();
  report.restartCleanup = await stopHarness({ work, port: values.port, harness });
  harness("up", "--port", values.port);
  primary = await connect();
  const restored = JSON.parse(await readFile(savedFile, "utf8"));
  assert.deepEqual(restored, lost);
  const restartedRetry = await create(primary.api, restored);
  assert.equal(restartedRetry.id, lost.request.agentId);
  await checkAgent(primary.api, lost);
  assert.equal(await count(), beforeRestart);
  report.cases.restart = {
    before: beforeRestart,
    after: await count(),
    retryAgentId: restartedRetry.id,
    serverOwnedIntentRestored: true,
  };

  await primary.api.agents.ref(concurrent.request.agentId).archive();
  const archived = await checkAgent(primary.api, concurrent);
  assert.ok(archived.archivedAt);
  report.cases.archive = { knownIdStillFound: true, archivedAt: archived.archivedAt };
  // Delete is deliberately observed through explicit lookup; plugin lifecycle has no delete hook.
  await primary.client.deleteAgent(concurrent.request.agentId);
  assert.equal(await primary.api.agents.ref(concurrent.request.agentId).refresh(), null);
  await assert.rejects(create(primary.api, concurrent), /no longer exists/);
  report.cases.disappearance = { knownIdReturnsNull: true, retryRefused: true };

  report.passed = true;
  console.log(
    "PASS: concurrent launch, lost responses, restart, placement, metadata and lifecycle",
  );
} catch (error) {
  report.passed = false;
  report.error = error instanceof Error ? error.stack : String(error);
  process.exitCode = 1;
  console.error(report.error);
} finally {
  await Promise.all([...clients].map((client) => client.close().catch(() => undefined)));
  try {
    report.cleanup = await stopHarness({ work, port: values.port, harness });
  } catch (error) {
    report.passed = false;
    report.cleanupError = String(error);
    console.error(`Could not stop isolated probe daemon: ${error.message}`);
    process.exitCode = 1;
  }
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Evidence: ${out}`);
}
