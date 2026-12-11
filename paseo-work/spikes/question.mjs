#!/usr/bin/env node
/**
 * Spike (a): one `question` permission request carrying a whole questionnaire.
 *
 *   node paseo-work/spikes/question.mjs [--mode plugin|client|ui|all] [--out <dir>]
 *
 * For each mode it creates an agent on the spike provider, prompts "ask", waits for the
 * pending request, then answers it:
 *   plugin  from a plugin server: `context.paseo.agents.ref(id).respondToPermission(...)`
 *           inside the spike plugin's RPC handler (what Work's server would do)
 *   client  from another SDK client: `api.agents.ref(id).respondToPermission(...)`
 *   ui      in Paseo's own web UI (headless Chromium): picks options, types answers, submits
 * Both API modes send extra fields (`notes`, `note`, `extra`) to see whether they survive.
 * It records what the provider received, what an agent-list subscriber saw (pendingPermissions,
 * requiresAttention, attentionReason) and every `agent_attention_required` event, and writes
 * `question.json` plus screenshots of the card to `--out` (default <harness work>/spike-out).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { WORK, connect, pluginRpc, spikeAgent, until, up } from "./lib.mjs";

const { values } = parseArgs({
  options: {
    mode: { type: "string", default: "all" },
    out: { type: "string", default: join(WORK, "spike-out") },
  },
});
const out = resolve(values.out);
mkdirSync(out, { recursive: true });
const modes = values.mode === "all" ? ["plugin", "client", "ui"] : [values.mode];

const { repo } = up();
const observer = await connect("observer");
const attentionEvents = [];
// Paseo sends these only to a client that asked for them (session.events.set_subscription).
const events = observer.api.observeEvents(
  ["agent_attention_required", "agent_permission_request", "agent_permission_resolved"],
  { notifications: true },
);
await events.ready;
observer.client.subscribeRawMessages((message) => {
  if (
    message.type === "agent_attention_required" ||
    message.type === "agent_permission_request" ||
    message.type === "agent_permission_resolved"
  ) {
    attentionEvents.push({ type: message.type, ...message.payload });
  }
});
const listUpdates = [];
const listed = await observer.api.agents.list({ subscribe: {} });
listed.subscription.subscribe({
  snapshot() {},
  update(message) {
    listUpdates.push(message);
  },
});
const { client, api } = await connect("asker");

const API_ANSWER = (input) => ({
  behavior: "allow",
  updatedInput: {
    ...input,
    answers: { Queue: "dead-letter", Environments: "staging, prod", Details: "typed by the API" },
    notes: { Queue: "note on q1 from Work", Environments: "note on q2 from Work" },
    note: "global note from Work",
    extra: { nested: [1, 2, 3] },
  },
});

async function answerInUi(agentId, mode) {
  const state = JSON.parse(
    (await import("node:fs")).readFileSync(join(WORK, "state.json"), "utf8"),
  );
  const require = createRequire(join(process.cwd(), "noop.js"));
  let playwright;
  try {
    playwright = require("playwright");
  } catch {
    const { execSync } = await import("node:child_process");
    const global = execSync("npm root -g", { encoding: "utf8" }).trim();
    playwright = createRequire(join(global, "noop.js"))("playwright");
  }
  const browser = await playwright.chromium.launch();
  const shots = [];
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: "dark",
    });
    for (let attempt = 0; ; attempt++) {
      await page.goto(state.serverUrl, { waitUntil: "networkidle" });
      try {
        await page.waitForFunction(
          (id) => (localStorage.getItem("@paseo:daemon-registry") ?? "").includes(id),
          state.serverId,
          { timeout: 10_000 },
        );
        break;
      } catch (error) {
        if (attempt >= 4) throw error;
      }
    }
    const url = new URL(
      `/h/${encodeURIComponent(state.serverId)}/agent/${encodeURIComponent(agentId)}`,
      state.serverUrl,
    );
    await page.goto(url.toString(), { waitUntil: "networkidle" });
    const card = page.getByText("Which queue should the retries move to?");
    await card.first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(800);
    const shot = async (name) => {
      const file = join(out, `question-${mode}-${name}.png`);
      await page.mouse.move(0, 0);
      await page.screenshot({ path: file });
      shots.push(file);
    };
    await shot("1-queue");
    // Q1: single select with allowOther. Choose an option.
    await page.getByText("dead-letter", { exact: true }).first().click();
    await shot("2-queue-picked");
    await page
      .getByText(/^Next$/)
      .first()
      .click();
    await page.getByText("Which environments should get it first?").first().waitFor();
    // Q2: multi-select.
    await page.getByText("staging", { exact: true }).first().click();
    await page.getByText("prod", { exact: true }).first().click();
    await shot("3-environments");
    await page
      .getByText(/^Next$/)
      .first()
      .click();
    await page.getByText("Anything the agent should know?").first().waitFor();
    // Q3: free text.
    const box = page.getByPlaceholder("Type an answer");
    await box.first().fill("typed in the Paseo UI");
    await shot("4-details");
    await page
      .getByText(/^Submit$/)
      .first()
      .click();
    await page.waitForTimeout(1500);
    await shot("5-after");
  } finally {
    await browser.close();
  }
  return shots;
}

const report = { paseoVersion: observer.serverInfo?.version, modes: {} };
for (const mode of modes) {
  const { handle } = await spikeAgent(api, repo, { title: `Questionnaire (${mode})` });
  const agentId = handle.id;
  const attentionBefore = attentionEvents.length;
  const updatesBefore = listUpdates.length;
  await handle.send("ask me the questions");
  const pending = await until("the pending question", async () => {
    const found = await handle.refresh();
    return found?.agent.pendingPermissions?.length ? found.agent : null;
  });
  const request = pending.pendingPermissions[0];
  const entry = {
    agentId,
    pendingAsSeenByClient: request,
    agentWhilePending: {
      status: pending.status,
      requiresAttention: pending.requiresAttention,
      attentionReason: pending.attentionReason,
    },
  };
  // What an agent-list subscriber received for this agent while it waited.
  await new Promise((done) => setTimeout(done, 500));
  entry.listUpdatesWhilePending = listUpdates
    .slice(updatesBefore)
    .map((m) => JSON.stringify(m))
    .filter((s) => s.includes(agentId))
    .map((s) => JSON.parse(s))
    .map((m) => ({
      type: m.type,
      kind: m.payload?.kind,
      status: m.payload?.agent?.status,
      requiresAttention: m.payload?.agent?.requiresAttention,
      attentionReason: m.payload?.agent?.attentionReason,
      pendingPermissionIds: m.payload?.agent?.pendingPermissions?.map((p) => p.id),
    }));
  if (mode === "plugin") {
    entry.respond = await pluginRpc(client, "spike.respond", {
      agentId,
      requestId: request.id,
      response: API_ANSWER(request.input),
    });
  } else if (mode === "client") {
    await api.agents
      .ref(agentId)
      .respondToPermission({ requestId: request.id, response: API_ANSWER(request.input) });
    entry.respond = { ok: true };
  } else {
    entry.screenshots = await answerInUi(agentId, mode);
  }
  await handle.waitForFinish(30_000);
  const state = await pluginRpc(client, "spike.state", {});
  entry.providerReceived = state.responses.find((r) => r.permissionId === request.id)?.response;
  entry.attentionEvents = attentionEvents
    .slice(attentionBefore)
    .filter((e) => e.agentId === agentId)
    .map((e) =>
      e.type === "agent_attention_required"
        ? {
            type: e.type,
            reason: e.reason,
            shouldNotify: e.shouldNotify,
            notification: e.notification,
          }
        : { type: e.type, requestId: e.request?.id ?? e.requestId, kind: e.request?.kind },
    );
  const after = (await handle.refresh()).agent;
  entry.agentAfter = {
    status: after.status,
    requiresAttention: after.requiresAttention,
    attentionReason: after.attentionReason,
    pendingPermissions: after.pendingPermissions?.length ?? 0,
  };
  report.modes[mode] = entry;
  console.log(`\n=== ${mode} ===`);
  console.log(JSON.stringify(entry, null, 2));
}
writeFileSync(join(out, "question.json"), JSON.stringify(report, null, 2));
console.log(`\nwrote ${join(out, "question.json")}`);
process.exit(0);
