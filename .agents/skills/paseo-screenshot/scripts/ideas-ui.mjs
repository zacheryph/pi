#!/usr/bin/env node
/** Real native Ideas UI regression and documentation images, on a new no-key daemon. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { MODEL, PASEO_VERSION } from "./paseo-harness.mjs";
import { allowPluginCode } from "./paseo-shot.mjs";
import { assertPortFree, prepareWork, stopHarness } from "./ideas-probe-cleanup.mjs";
const here = dirname(fileURLToPath(import.meta.url)),
  root = resolve(here, "../../../..");
const { values } = parseArgs({
  options: {
    work: { type: "string" },
    "paseo-install": { type: "string" },
    port: { type: "string", default: "38774" },
    out: { type: "string" },
    theme: { type: "string", default: "dark" },
    browser: { type: "string" },
  },
});
assert.ok(["dark", "light"].includes(values.theme), "--theme must be dark or light");
const runId = randomUUID(),
  work = resolve(values.work ?? join(tmpdir(), "ideas-ui-" + runId)),
  port = values.port,
  out = resolve(values.out ?? join(work, "ideas-ui.json"));
await assertPortFree(port);
await prepareWork(work, values["paseo-install"], PASEO_VERSION);
await mkdir(dirname(out), { recursive: true });
const report = {
  version: 1,
  run: runId,
  paseoVersion: PASEO_VERSION,
  checks: [],
  errors: [],
  screenshots: [],
};
let state, browser, client, api, createHostClient, createPaseoApi;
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
async function loadPlaywright() {
  for (const base of [process.cwd(), import.meta.dirname]) {
    try {
      return createRequire(join(base, "noop.js"))("playwright");
    } catch {}
  }
  const global = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
  return createRequire(join(global, "noop.js"))("playwright");
}
async function connect() {
  client = createHostClient(`tcp://127.0.0.1:${port}`, {
    clientId: `ideas-ui-${randomUUID()}`,
    clientType: "cli",
    reconnect: { enabled: false },
  });
  await client.connect();
  api = createPaseoApi(client);
}
async function command(page, workspace = false) {
  await page.waitForTimeout(300);
  await page.keyboard.press("Control+k");
  const label = workspace
    ? "Ideas: New idea for this workspace"
    : "Ideas: New idea without a workspace";
  await page.getByPlaceholder("Search workspaces and actions...").fill(label);
  await page.getByText(label, { exact: true }).click();
  await page.getByTestId("ideas-capture-text").waitFor();
}
const rpc = async (method, input) => {
  const result = await client.invokePluginRpc("ideas", method, input);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
};
// Read every SDK page before proving absence or a single linked agent.
async function countAgents(ideaId) {
  let cursor;
  let count = 0;
  const cursors = new Set();
  do {
    const page = await api.agents.list({
      filter: { includeArchived: true, includeInternal: true, includeBackground: true },
      // The baseline agent plus the launched agent exercise real pagination.
      page: { limit: 1, ...(cursor ? { cursor } : {}) },
    });
    count += page.entries.filter(
      ({ agent }) => agent.metadata?.["ideas.launch"]?.ideaId === ideaId,
    ).length;
    cursor = page.pageInfo.nextCursor;
    if (cursor) {
      assert.ok(!cursors.has(cursor), "agent pagination must advance");
      cursors.add(cursor);
    }
  } while (cursor);
  return count;
}
const until = async (label, check, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw Error(`Timeout: ${label}`);
};
const snap = async (page, name) => {
  const file = join(dirname(out), `${basename(out, ".json")}-${name}.png`);
  const viewport = page.viewportSize();
  if (name === "desktop-launch") await page.setViewportSize({ width: 1280, height: 1250 });
  await page.waitForTimeout(600);
  await page.screenshot({ path: file, fullPage: true });
  if (name === "desktop-launch" && viewport) await page.setViewportSize(viewport);
  report.screenshots.push(file);
};
async function pageFor(viewport) {
  const context = await browser.newContext({ viewport, colorScheme: values.theme });
  const page = await context.newPage();
  await page.addInitScript(() => {
    const Base = window.WebSocket;
    window.__ideasTestSockets = new Set();
    window.WebSocket = class extends Base {
      constructor(...args) {
        super(...args);
        window.__ideasTestSockets.add(this);
      }
    };
  });
  const rawTestId = page.getByTestId.bind(page);
  page.getByTestId = (id) => rawTestId(id).filter({ visible: true });
  page.on("pageerror", (e) => report.errors.push(e.message));
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.goto(state.serverUrl, { waitUntil: "networkidle" });
    try {
      await page.waitForFunction(
        (id) => (localStorage.getItem("@paseo:daemon-registry") ?? "").includes(id),
        state.serverId,
        { timeout: 7000 },
      );
      break;
    } catch (e) {
      if (attempt === 2) throw e;
    }
  }
  await allowPluginCode(page, 1);
  return { context, page };
}
async function list(page) {
  if (await page.getByTestId("ideas-launch").count())
    await page.getByTestId("ideas-launch-back").click();
  else {
    if (!(await page.getByTestId("plugin-sidebar-ideas-ideas").isVisible()))
      await page.getByTestId("menu-button").click();
    await page.getByTestId("plugin-sidebar-ideas-ideas").click();
  }
  await page.getByTestId("ideas-screen").waitFor();
  await page.getByTestId("ideas-tab-not-started").click();
}
async function review(page, id) {
  await list(page);
  const target = page.getByTestId(`ideas-review-${id}`);
  const more = page.getByTestId("ideas-show-more");
  for (let pages = 0; pages < 10; pages++) {
    await until(
      "idea review row or next list page",
      async () => (await target.isVisible()) || (await more.isVisible()),
    );
    if (await target.isVisible()) break;
    await more.click();
  }
  await target.click();
  await page.getByTestId("ideas-launch").waitFor();
  await until(
    "launch draft ready",
    async () => (await page.getByTestId("ideas-launch-prompt").inputValue()) !== "",
  );
}
async function saved(page) {
  await until(
    "draft saved",
    async () =>
      (await page.getByTestId("ideas-draft-status").textContent()) === "Draft saved on server",
  );
}

try {
  console.log(harness("up", "--port", port, "--plugin", join(root, "paseo/ideas")));
  await writeFile(join(work, "scenario"), join(here, "../scenarios/ideas-contract.ts"));
  state = JSON.parse(await readFile(join(work, "state.json"), "utf8"));
  const sdk = join(work, "paseo/node_modules/@getpaseo/client/dist");
  ({ createHostClient } = await import(pathToFileURL(join(sdk, "node/index.js")).href));
  ({ createPaseoApi } = await import(pathToFileURL(join(sdk, "index.js")).href));
  await connect();
  const workspace = await api.workspaces.open(join(work, "demo-repo"));
  state.workspaceId = workspace.id;
  const baseline = await workspace.agents.create({
    config: { provider: `pi/${MODEL}` },
    title: "Review the welcome screen",
    prompt: "Summarize the first-run experience.",
  });
  await baseline.waitForFinish(30000);
  const { chromium } = await loadPlaywright();
  const executablePath =
    values.browser ??
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ??
    (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined);
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    args: ["--no-sandbox"],
  });
  const a = await pageFor({ width: 1280, height: 900 }),
    b = await pageFor({ width: 1280, height: 900 });
  const mobile = await pageFor({ width: 390, height: 844 });
  await list(b.page);
  for (const item of [a, mobile]) {
    await item.page.goto(`${state.serverUrl}/h/${state.serverId}/agent/${baseline.id}`, {
      waitUntil: "networkidle",
    });
    const composer = item.page.getByTestId("message-input-root").locator("[data-prompt-editor]");
    await composer.fill("Compare the onboarding paths before changing the welcome screen.");
    const before = item.page.url();
    await command(item.page, true);
    const text =
      item === a
        ? "Explain the first project with one useful example"
        : "Make the next step clear on a phone";
    await item.page.getByTestId("ideas-capture-text").fill(text);
    await saved(item.page);
    await snap(item.page, item === a ? "desktop-capture" : "phone-capture");
    if (item === a) {
      await item.page.getByTestId("ideas-capture-close").click();
      await item.page.getByTestId("ideas-capture").waitFor({ state: "hidden" });
      assert.equal(item.page.url(), before);
      assert.equal(
        await composer.innerText(),
        "Compare the onboarding paths before changing the welcome screen.",
      );
      await command(item.page, true);
      assert.equal(await item.page.getByTestId("ideas-capture-text").inputValue(), text);
    }
    await item.page.getByTestId("ideas-capture-save").click();
    await item.page.getByTestId("ideas-capture").waitFor({ state: "hidden" });
    assert.equal(
      await composer.innerText(),
      "Compare the onboarding paths before changing the welcome screen.",
    );
    await until("second client sees capture", async () =>
      (await b.page.getByTestId("ideas-screen").innerText()).includes(text),
    );
  }
  report.checks.push(
    "desktop capture closes/reopens and phone capture saves without losing the active composer; second client updates",
  );
  await rpc("ideas.create", { text: "Help teammates find their next useful action" });
  await snap(b.page, "desktop-list");

  await list(a.page);
  await a.page.getByTestId("ideas-new").click();
  await a.page.getByTestId("ideas-capture-text").fill("Plan a calmer first-run experience");
  await a.page.getByTestId("ideas-workspace-picker").click();
  await a.page.getByTestId(`ideas-workspace-${state.workspaceId}`).click();
  await a.page.getByTestId("ideas-capture-review").click();
  await a.page.getByTestId("ideas-launch").waitFor();
  await until(
    "host defaults resolve",
    async () => await a.page.getByTestId("ideas-launch-submit").isEnabled(),
  );
  const rows = await rpc("ideas.list", { state: "not-started", limit: 30 });
  const idea = rows.ideas.find((x) => x.text === "Plan a calmer first-run experience");
  assert.ok(idea);
  report.ideaId = idea.id;
  await a.page
    .getByTestId("ideas-launch-prompt")
    .fill(
      "Review the first-run experience. Suggest three small improvements and a way to measure each one.",
    );
  await a.page.getByTestId("ideas-launch-title").fill("Improve the first-run experience");
  await saved(a.page);
  assert.equal((await rpc("ideas.get", { id: idea.id })).launch, null);
  await snap(a.page, "desktop-launch");
  console.log("CHECK", report.checks.length + 1);
  report.checks.push(
    "capture Save and review seeds native form; edits and host defaults save without creating an agent",
  );
  await a.page.getByTestId("ideas-launch-back").click();
  const other = await rpc("ideas.create", {
    text: "Make project search easier to scan",
    placement: { projectId: null, workspaceId: state.workspaceId },
  });
  await review(a.page, other.id);
  await a.page.getByTestId("ideas-launch-title").fill("Other idea title");
  await saved(a.page);
  await review(a.page, idea.id);
  assert.equal(
    await a.page.getByTestId("ideas-launch-prompt").inputValue(),
    "Review the first-run experience. Suggest three small improvements and a way to measure each one.",
  );
  await a.page.reload({ waitUntil: "networkidle" });
  await a.page.getByTestId("ideas-launch").waitFor();
  await until(
    "reload acknowledged prompt",
    async () =>
      (await a.page.getByTestId("ideas-launch-prompt").inputValue()) ===
      "Review the first-run experience. Suggest three small improvements and a way to measure each one.",
  );
  await review(b.page, idea.id);
  assert.equal(
    await b.page.getByTestId("ideas-launch-title").inputValue(),
    "Improve the first-run experience",
  );
  console.log("CHECK", report.checks.length + 1);
  report.checks.push(
    "switching ideas, reopening, page reload and second client restore acknowledged server draft",
  );
  await a.page
    .getByTestId("ideas-launch-prompt")
    .fill("Review the first-run experience from a new teammate’s perspective.");
  await a.page.waitForTimeout(200);
  await b.page
    .getByTestId("ideas-launch-prompt")
    .fill("Map the first-run steps and suggest clearer labels.");
  await saved(a.page);
  await b.page.getByTestId("ideas-draft-reapply").waitFor();
  assert.equal(
    await b.page.getByTestId("ideas-launch-prompt").inputValue(),
    "Map the first-run steps and suggest clearer labels.",
  );
  await snap(b.page, "conflict");
  await b.page.getByTestId("ideas-draft-reload").click();
  await saved(b.page);
  assert.equal(
    await b.page.getByTestId("ideas-launch-prompt").inputValue(),
    "Review the first-run experience from a new teammate’s perspective.",
  );
  await a.page
    .getByTestId("ideas-launch-prompt")
    .fill("Suggest three improvements to creating a first project.");
  await a.page.waitForTimeout(200);
  await b.page
    .getByTestId("ideas-launch-prompt")
    .fill(
      "Review the first-run experience. Suggest three small improvements and a simple way to measure each one.",
    );
  await saved(a.page);
  await b.page.getByTestId("ideas-draft-reapply").waitFor();
  await b.page.getByTestId("ideas-draft-reapply").click();
  await saved(b.page);
  await until(
    "both clients converged",
    async () =>
      (await a.page.getByTestId("ideas-launch-prompt").inputValue()) ===
      "Review the first-run experience. Suggest three small improvements and a simple way to measure each one.",
  );
  console.log("CHECK", report.checks.length + 1);
  report.checks.push(
    "two-device conflict retains exact local prompt; explicit Reload and Reapply each converge",
  );
  await b.context.setOffline(true);
  await b.page.evaluate(() => {
    for (const socket of window.__ideasTestSockets) socket.close(4001, "offline test");
  });
  await b.page.waitForTimeout(250);
  await b.page.getByTestId("ideas-launch-title").fill("Make the first project easier");
  await until(
    "save error while disconnected",
    async () =>
      (await b.page.getByRole("button", { name: "Retry saving", exact: true }).count()) > 0,
    45000,
  );
  assert.equal(
    await b.page.getByTestId("ideas-launch-title").inputValue(),
    "Make the first project easier",
  );
  await snap(b.page, "offline-save");
  await b.context.setOffline(false);
  await until(
    "transport reconnect",
    async () =>
      await b.page.evaluate(() =>
        [...window.__ideasTestSockets].some((socket) => socket.readyState === 1),
      ),
    45000,
  );
  await b.page.getByRole("button", { name: "Retry saving", exact: true }).click();
  await saved(b.page);
  console.log("CHECK", report.checks.length + 1);
  report.checks.push(
    "offline closed-transport save failure keeps local title and explicit retry acknowledges it after reconnect",
  );
  const beforeBoot = JSON.parse(await readFile(`${work}/paseo-home/paseo.pid`, "utf8"));
  await client.close();
  report.restartCleanup = await stopHarness({ work, port, harness });
  harness("up", "--port", port);
  const afterBoot = JSON.parse(await readFile(`${work}/paseo-home/paseo.pid`, "utf8"));
  assert.notEqual(afterBoot.pid, beforeBoot.pid);
  report.restart = { before: beforeBoot.pid, after: afterBoot.pid };
  await connect();
  await until("daemon-restart draft restored", async () => {
    const row = await rpc("ideas.get", { id: idea.id });
    return row.draft.title === "Make the first project easier";
  });
  await b.page.reload({ waitUntil: "networkidle" });
  await b.page.getByTestId("ideas-launch").waitFor();
  await until(
    "browser reads restart draft",
    async () =>
      (await b.page.getByTestId("ideas-launch-title").inputValue()) ===
      "Make the first project easier",
  );
  await until(
    "choices ready after restart",
    async () => await b.page.getByTestId("ideas-launch-submit").isEnabled(),
  );
  console.log("CHECK", report.checks.length + 1);
  report.checks.push(
    "acknowledged launch draft survives actual daemon process restart and browser reload",
  );
  const unassigned = await rpc("ideas.create", { text: "Explore a weekly project digest" });
  await review(a.page, unassigned.id);
  assert.equal(await a.page.getByTestId("ideas-launch-submit").isEnabled(), false);
  assert.match(
    await a.page.getByTestId("ideas-launch").innerText(),
    /Choose a workspace before starting/,
  );
  const stale = await rpc("ideas.create", {
    text: "Keep project links when a workspace moves",
    placement: { workspaceId: "deleted-workspace", projectId: null },
  });
  await review(a.page, stale.id);
  await a.page.getByTestId("ideas-launch-choice-error").waitFor();
  assert.equal(await a.page.getByTestId("ideas-launch-submit").isEnabled(), false);
  await a.page.getByTestId("ideas-workspace-picker").click();
  await a.page.getByTestId(`ideas-workspace-${state.workspaceId}`).click();
  await until(
    "explicit replacement enables launch",
    async () => await a.page.getByTestId("ideas-launch-submit").isEnabled(),
  );
  console.log("CHECK", report.checks.length + 1);
  report.checks.push(
    "unassigned and deleted placement block submit until explicit workspace choice",
  );
  await review(mobile.page, idea.id);
  await until(
    "phone form choices ready",
    async () => await mobile.page.getByTestId("ideas-launch-submit").isEnabled(),
  );
  await snap(mobile.page, "phone-launch");
  assert.equal(
    await mobile.page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
  );
  console.log("CHECK", report.checks.length + 1);
  report.checks.push("phone native launch form renders without horizontal overflow");
  const initialRecord = await rpc("ideas.get", { id: idea.id });
  assert.equal(initialRecord.launch, null);
  assert.equal(await countAgents(idea.id), 0);
  await b.page.getByTestId("ideas-launch-submit").click({ clickCount: 2 });
  await until(
    "started host navigation",
    async () => !(await b.page.getByTestId("ideas-launch").count()),
    30000,
  );
  await b.page.getByTestId("message-input-root").waitFor({ timeout: 30000 });
  const started = await rpc("ideas.get", { id: idea.id });
  assert.equal(started.launch.status, "started");
  report.agentId = started.launch.agentId;
  assert.equal(
    started.draft.prompt,
    "Review the first-run experience. Suggest three small improvements and a simple way to measure each one.",
  );
  const found = await api.agents.ref(started.launch.agentId).refresh();
  assert.ok(found);
  const agent = found.agent;
  assert.equal(agent.workspaceId, state.workspaceId);
  assert.equal(agent.title, "Make the first project easier");
  await until(
    "scripted prompt visible in real host",
    async () =>
      (await b.page.locator("body").innerText()).includes(
        "Review the first-run experience. Suggest three small improvements and a simple way to measure each one.",
      ),
    30000,
  );
  await snap(b.page, "started-agent");
  const repeated = await rpc("ideas.launch", {
    id: idea.id,
    expectedRevision: started.draft.revision,
  });
  assert.equal(repeated.launch.agentId, started.launch.agentId);
  assert.equal(await countAgents(idea.id), 1);
  report.agentCount = { before: 0, after: 1 };
  await until(
    "other device form read-only",
    async () => (await mobile.page.getByTestId("ideas-launch-open").count()) > 0,
  );
  assert.equal(await mobile.page.getByTestId("ideas-launch-prompt").isEditable(), false);
  assert.equal(await mobile.page.getByTestId("ideas-launch-submit").count(), 0);
  console.log("CHECK", report.checks.length + 1);
  report.checks.push(
    "double submit opens only confirmed server agent; second client becomes read-only; repeat endpoint returns same identity",
  );
  await list(b.page);
  await b.page.getByTestId("ideas-tab-started").click();
  await b.page.getByTestId(`ideas-row-${idea.id}`).waitFor();
  await b.page.getByTestId(`ideas-archive-${idea.id}`).click();
  await b.page.getByTestId("ideas-tab-archived").click();
  await b.page.getByTestId(`ideas-restore-${idea.id}`).waitFor();
  await b.page.getByTestId(`ideas-restore-${idea.id}`).click();
  await b.page.getByTestId("ideas-tab-started").click();
  await b.page.getByTestId(`ideas-open-${idea.id}`).waitFor();
  await b.page.getByTestId(`ideas-open-${idea.id}`).click();
  await b.page.getByTestId("message-input-root").waitFor();
  assert.equal((await rpc("ideas.get", { id: idea.id })).launch.agentId, started.launch.agentId);
  console.log("CHECK", report.checks.length + 1);
  report.checks.push(
    "capture → edit → submit → Started → archive → restore → Open agent retains one linked identity",
  );
  assert.deepEqual(report.errors, []);
  report.passed = true;
  console.log("PASS Ideas native capture, drafts, conflicts, offline recovery, restart and launch");
} catch (error) {
  report.passed = false;
  report.failure = error.stack ?? String(error);
  console.error(error);
  process.exitCode = 1;
  if (browser)
    for (const [i, context] of browser.contexts().entries())
      for (const page of context.pages()) {
        await page
          .screenshot({ path: join(dirname(out), `${basename(out, ".json")}-failed-${i}.png`) })
          .catch(() => {});
      }
} finally {
  for (const close of [() => browser?.close(), () => client?.close()])
    try {
      await close();
    } catch (error) {
      report.cleanupError = String(error);
      report.passed = false;
      process.exitCode = 1;
    }
  try {
    report.cleanup = await stopHarness({ work, port, harness });
  } catch (error) {
    report.cleanupError = String(error);
    report.passed = false;
    console.error(error);
    process.exitCode = 1;
  }
  await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  console.log(`Evidence: ${out}`);
}
