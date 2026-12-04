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
    port: { type: "string", default: "38774" },
    out: { type: "string" },
  },
});
const runId = randomUUID(),
  work = resolve(values.work ?? join(tmpdir(), "ideas-server-" + runId));
const port = values.port,
  address = `tcp://127.0.0.1:${port}`,
  out = resolve(values.out ?? join(work, "ideas-server.json"));
await assertPortFree(port);
// A probe must never reload or stop an interactive harness or touch its Ideas state.
await prepareWork(work, values["paseo-install"], PASEO_VERSION);
let createHostClient, createHostTransportFactory, createPaseoApi;
const clients = new Set(),
  subscriptions = new Set();
const report = { version: 1, runId, paseoVersion: PASEO_VERSION, cases: {} };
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
async function until(name, fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw Error(`Timed out: ${name}`);
}
async function connect() {
  const client = createHostClient(address, {
    clientId: `ideas-review-${randomUUID()}`,
    clientType: "cli",
    reconnect: { enabled: false },
    transportFactory: createHostTransportFactory(address),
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
async function invalid(client, name, input, expected) {
  let value;
  try {
    value = await rpc(client, name, input);
  } catch (error) {
    if (expected) throw error;
    assert.match(String(error), /invalid|4000|4,000|input|character|small|big/i);
    return String(error);
  }
  assert.equal(value.ok, false, `Invalid input accepted: ${name}`);
  if (expected) assert.equal(value.error.code, expected);
  return value.error;
}
function watch(client, name, input, signal) {
  const events = [],
    errors = [];
  const handle = client.observePluginRpc("ideas", name, input, { signal });
  subscriptions.add(handle);
  handle.subscribe({
    snapshot() {},
    update(message) {
      if (message.type === "plugin.rpc.event") events.push(message.payload.event);
      else if (message.type === "plugin.rpc.closed") errors.push(message.payload);
    },
    error(error) {
      errors.push(String(error));
    },
  });
  return {
    handle,
    events,
    errors,
    async snapshot() {
      await handle.ready;
      await until(`${name} snapshot`, () => events.some((e) => e.type === "snapshot"));
      return events.find((e) => e.type === "snapshot");
    },
  };
}
async function registrations(client) {
  const text = (await client.collectDiagnostics()).diagnostic;
  const value = text.match(/Registrations\s*[:|]\s*(\d+)/);
  return {
    count: value ? Number(value[1]) : null,
    text: text
      .split("\n")
      .filter((x) => /registrations|observations/i.test(x))
      .join("\n"),
  };
}
try {
  console.log(harness("up", "--port", String(port), "--plugin", `${root}/paseo-ideas`));
  const sdk = join(work, "paseo/node_modules/@getpaseo/client/dist");
  ({ createHostClient, createHostTransportFactory } = await import(
    pathToFileURL(join(sdk, "node/index.js")).href
  ));
  ({ createPaseoApi } = await import(pathToFileURL(join(sdk, "index.js")).href));

  const a = await connect(),
    b = await connect();
  const workspace = await a.api.workspaces.open(`${work}/demo-repo`);
  const placement = { projectId: workspace.projectId, workspaceId: workspace.id };
  report.workspace = placement;
  const baseRegs = await registrations(a.client);
  const one = watch(a.client, "ideas.watch", { state: "not-started", limit: 10 });
  const two = watch(b.client, "ideas.watch", { state: "not-started", limit: 10 });
  const [initialA, initialB] = await Promise.all([one.snapshot(), two.snapshot()]);
  assert.equal(initialA.revision, initialB.revision);
  assert.ok(initialA.ideas.length <= 10);
  const created = await ok(a.client, "ideas.create", { text: `${runId} saved idea`, placement });
  await until("both clients observe create", () =>
    [one, two].every((w) =>
      w.events.some((e) => e.type === "snapshot" && e.ideas.some((x) => x.id === created.id)),
    ),
  );
  const onDisk = JSON.parse(
    await readFile(`${work}/paseo-home/plugin-data/ideas/state.json`, "utf8"),
  );
  assert.equal(onDisk.ideas[created.id].text, created.text);
  const createRevisions = [one, two].map((w) => w.events.at(-1).revision);
  assert.equal(createRevisions[0], createRevisions[1]);
  for (const item of [one, two].flatMap((w) =>
    w.events.filter((e) => e.type === "snapshot").flatMap((e) => e.ideas),
  )) {
    assert.equal("draft" in item, false);
    assert.equal("request" in (item.launch ?? {}), false);
  }
  await ok(b.client, "ideas.archive", { id: created.id });
  await until("both observe archive", () =>
    [one, two].every(
      (w) =>
        w.events.at(-1)?.type === "snapshot" &&
        !w.events.at(-1).ideas.some((x) => x.id === created.id),
    ),
  );
  await ok(a.client, "ideas.restore", { id: created.id });
  await until("both observe restore", () =>
    [one, two].every((w) => w.events.at(-1)?.ideas?.some((x) => x.id === created.id)),
  );
  report.cases.twoClients = {
    initialRevision: initialA.revision,
    createRevisions,
    durableBeforeAcknowledged: true,
    archiveRestore: true,
    boundedSummary: true,
  };
  const capture = await ok(a.client, "capture.get", { key: "global" });
  const savedCapture = await ok(a.client, "capture.save", {
    key: "global",
    expectedRevision: capture.revision,
    draft: { text: `${runId} unfinished capture`, placement },
  });
  const captureConflict = await invalid(
    b.client,
    "capture.save",
    {
      key: "global",
      expectedRevision: capture.revision,
      draft: { text: "Another device", placement },
    },
    "conflict",
  );
  assert.equal(captureConflict.currentRevision, savedCapture.revision);
  assert.equal((await ok(b.client, "capture.get", { key: "global" })).text, savedCapture.text);
  const launch = await ok(a.client, "launch-draft.get", { id: created.id });
  const { revision, updatedAt: _updatedAt, ...draft } = launch;
  const savedLaunch = await ok(a.client, "launch-draft.save", {
    id: created.id,
    expectedRevision: revision,
    draft: { ...draft, prompt: `${runId} edited server prompt`, workspaceId: workspace.id },
  });
  const launchConflict = await invalid(
    b.client,
    "launch-draft.save",
    {
      id: created.id,
      expectedRevision: revision,
      draft: { ...draft, prompt: "Conflicting draft" },
    },
    "conflict",
  );
  assert.equal(launchConflict.currentRevision, savedLaunch.revision);
  assert.equal(
    (await ok(b.client, "launch-draft.get", { id: created.id })).prompt,
    savedLaunch.prompt,
  );
  report.cases.drafts = {
    captureRevision: savedCapture.revision,
    launchRevision: savedLaunch.revision,
    captureConflict: true,
    launchConflict: true,
  };
  report.cases.invalid = [
    await invalid(a.client, "ideas.create", { text: "   " }),
    await invalid(a.client, "ideas.create", { text: "x".repeat(4001) }),
    await invalid(a.client, "ideas.get", { id: randomUUID() }, "not_found"),
  ];
  const archived = [];
  for (let i = 0; i < 12; i++) {
    const x = await ok(a.client, "ideas.create", { text: `${runId} archived ${i}` });
    await ok(a.client, "ideas.archive", { id: x.id });
    archived.push(x.id);
  }
  const pages = [];
  let cursor;
  const archivedIds = [];
  do {
    const page = await ok(b.client, "ideas.list", {
      state: "archived",
      limit: 10,
      ...(cursor ? { cursor } : {}),
    });
    assert.ok(page.ideas.length <= 10);
    pages.push(page.ideas.length);
    archivedIds.push(...page.ideas.map((x) => x.id));
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(new Set(archivedIds).size, archivedIds.length);
  assert.ok(archived.every((id) => archivedIds.includes(id)));
  assert.equal(pages[0], 10);
  report.cases.pagination = { pageSizes: pages, newArchivedCount: archived.length };
  const choices = await ok(a.client, "choices.workspaces", { limit: 30 });
  assert.ok(choices.workspaces.some((x) => x.id === workspace.id));
  const providers = await ok(a.client, "choices.provider", { workspaceId: workspace.id });
  assert.ok(providers.providers.some((x) => x.id === "pi"));
  const models = await ok(a.client, "choices.provider", {
    workspaceId: workspace.id,
    provider: "pi",
    model: "pi-scripted/scripted-model",
  });
  assert.ok(models.models.some((x) => x.id === "pi-scripted/scripted-model"));
  report.cases.choices = {
    workspaceCount: choices.workspaces.length,
    providers: providers.providers,
    modelCount: models.models.length,
    controlCount: models.controls.length,
  };
  const activeRegs = await registrations(a.client);
  await one.handle.release();
  subscriptions.delete(one.handle);
  const aborted = new AbortController();
  const abortWatch = watch(
    a.client,
    "ideas.watch",
    { state: "not-started", limit: 10 },
    aborted.signal,
  );
  await abortWatch.snapshot();
  aborted.abort();
  await abortWatch.handle.release();
  subscriptions.delete(abortWatch.handle);
  const releasedEvents = one.events.length,
    abortedEvents = abortWatch.events.length;
  const afterRelease = await ok(a.client, "ideas.create", { text: `${runId} after release` });
  await until("remaining client sees change", () =>
    two.events.at(-1)?.ideas?.some((x) => x.id === afterRelease.id),
  );
  assert.equal(one.events.length, releasedEvents);
  assert.equal(abortWatch.events.length, abortedEvents);
  const finalRegs = await registrations(a.client);
  if (baseRegs.count !== null && activeRegs.count !== null && finalRegs.count !== null) {
    assert.equal(activeRegs.count, baseRegs.count + 1);
    assert.equal(finalRegs.count, baseRegs.count);
  }
  report.cases.cleanup = {
    baseline: baseRegs,
    active: activeRegs,
    after: finalRegs,
    releasedNoEvents: true,
    abortedNoEvents: true,
  };
  await b.client.close();
  clients.delete(b.client);
  subscriptions.delete(two.handle);
  const offline = await ok(a.client, "ideas.create", {
    text: `${runId} while other client offline`,
  });
  const reconnected = await connect();
  const resub = watch(reconnected.client, "ideas.watch", { state: "not-started", limit: 10 });
  const reconnectSnapshot = await resub.snapshot();
  assert.ok(reconnectSnapshot.ideas.some((x) => x.id === offline.id));
  assert.equal(
    (await ok(reconnected.client, "capture.get", { key: "global" })).text,
    savedCapture.text,
  );
  assert.equal(
    (await ok(reconnected.client, "launch-draft.get", { id: created.id })).prompt,
    savedLaunch.prompt,
  );
  report.cases.reconnect = {
    revision: reconnectSnapshot.revision,
    includesOfflineMutation: true,
    acknowledgedDraftsRestored: true,
  };
  report.passed = true;
  console.log(
    "PASS two clients, durable updates, conflicts, validation, pagination, choices, cleanup, reconnect",
  );
} catch (error) {
  report.passed = false;
  report.error = error.stack ?? String(error);
  process.exitCode = 1;
  console.error(report.error);
} finally {
  await Promise.all([...subscriptions].map((handle) => handle.release().catch(() => {})));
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
