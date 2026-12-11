#!/usr/bin/env node
/**
 * Spike (b): agent metadata size and write rate, and what an agent-list subscriber receives.
 *
 *   node paseo-work/spikes/metadata.mjs [--seconds 60] [--sizes 2048,16384,65536,262144,1048576]
 *                                       [--out <dir>]
 *
 * Creates an agent on the spike provider, subscribes a second client to
 * `agents.list({ subscribe: {} })`, then from a third client:
 *   1. writes one `pi.attention` value of each size and records success, latency, and the
 *      size of the update the subscriber got;
 *   2. writes a ~2 KB value once a second for `--seconds` and counts the updates that reached
 *      the subscriber and the lag from write to update;
 *   3. detaches the agent (its runtime closes; it is not archived), writes once more and checks that the key is still there
 *      in a fresh list snapshot.
 * Writes `metadata.json` to `--out`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { WORK, bytesOf, connect, sleep, spikeAgent, until, up } from "./lib.mjs";

const { values } = parseArgs({
  options: {
    seconds: { type: "string", default: "60" },
    sizes: { type: "string", default: "2048,16384,65536,262144,1048576" },
    out: { type: "string", default: join(WORK, "spike-out") },
  },
});
const out = resolve(values.out);
mkdirSync(out, { recursive: true });

/** A `pi.attention`-shaped value of about `bytes` bytes of JSON. */
function attentionOf(bytes, seq = 0) {
  const items = [];
  let i = 0;
  const value = () => ({ version: 1, seq, total: items.length, items });
  while (bytesOf(value()) < bytes) {
    items.push({
      id: `item-${i}`,
      category: "review",
      title: `Review pull request #${i} in some/repository`,
      reason: "review requested",
      state: "open",
      since: "2026-12-11T00:00:00.000Z",
      link: `https://github.com/some/repository/pull/${i}`,
    });
    i++;
  }
  return value();
}

const { repo } = up();
const writer = await connect("writer");
const { handle } = await spikeAgent(writer.api, repo, { title: "Metadata limits" });
const agentId = handle.id;

const subscriber = await connect("subscriber");
const updates = [];
const listed = await subscriber.api.agents.list({ subscribe: {} });
const initialEntry = listed.entries.find((e) => (e.agent ?? e).id === agentId);
listed.subscription.subscribe({
  snapshot(snapshot) {
    updates.push({ at: Date.now(), kind: "snapshot", bytes: bytesOf(snapshot) });
  },
  update(message) {
    const agent = message.payload?.agent;
    if (agent?.id !== agentId) return;
    updates.push({
      at: Date.now(),
      kind: message.payload?.kind,
      bytes: bytesOf(message),
      seq: agent.metadata?.["pi.attention"]?.seq,
      metadataBytes: agent.metadata ? bytesOf(agent.metadata) : 0,
    });
  },
});
const report = {
  paseoVersion: writer.serverInfo?.version,
  listEntryShape: initialEntry ? Object.keys(initialEntry) : null,
  initialEntryHasMetadata: Boolean((initialEntry?.agent ?? initialEntry)?.metadata),
  sizes: [],
};

// 1. Sizes.
for (const size of values.sizes.split(",").map(Number)) {
  const value = attentionOf(size, -size);
  const before = updates.length;
  const started = Date.now();
  let result;
  try {
    await writer.api.agents.ref(agentId).setMetadata({ "pi.attention": value });
    result = { ok: true, ms: Date.now() - started };
  } catch (error) {
    result = { ok: false, ms: Date.now() - started, error: String(error?.message ?? error) };
  }
  await sleep(1000);
  const seen = updates.slice(before).filter((u) => u.seq === -size);
  const readBack = (await writer.api.agents.ref(agentId).refresh())?.agent.metadata?.[
    "pi.attention"
  ];
  report.sizes.push({
    requestedBytes: size,
    valueBytes: bytesOf(value),
    items: value.items.length,
    ...result,
    subscriberUpdates: seen.length,
    subscriberUpdateBytes: seen.map((u) => u.bytes),
    subscriberLagMs: seen.map((u) => u.at - started),
    readBackEqual: JSON.stringify(readBack) === JSON.stringify(value),
  });
  console.log(JSON.stringify(report.sizes.at(-1)));
}

// 2. Rate: one ~2 KB write a second.
const seconds = Number(values.seconds);
const writes = [];
const rateStart = updates.length;
for (let seq = 1; seq <= seconds; seq++) {
  const started = Date.now();
  try {
    await writer.api.agents.ref(agentId).setMetadata({ "pi.attention": attentionOf(2048, seq) });
    writes.push({ seq, ok: true, at: started, ms: Date.now() - started });
  } catch (error) {
    writes.push({ seq, ok: false, at: started, error: String(error?.message ?? error) });
  }
  await sleep(Math.max(0, 1000 - (Date.now() - started)));
}
await sleep(1500);
const rateUpdates = updates.slice(rateStart).filter((u) => typeof u.seq === "number" && u.seq > 0);
const lags = rateUpdates
  .map((u) => u.at - (writes.find((w) => w.seq === u.seq)?.at ?? u.at))
  .sort((a, b) => a - b);
report.rate = {
  writes: writes.length,
  failed: writes.filter((w) => !w.ok),
  writeMs: {
    max: Math.max(...writes.map((w) => w.ms ?? 0)),
    median: writes.map((w) => w.ms ?? 0).sort((a, b) => a - b)[writes.length >> 1],
  },
  subscriberUpdates: rateUpdates.length,
  distinctSeqSeen: new Set(rateUpdates.map((u) => u.seq)).size,
  lagMs: { median: lags[lags.length >> 1], max: lags.at(-1) },
  inOrder: rateUpdates.every((u, i) => i === 0 || u.seq >= rateUpdates[i - 1].seq),
};
console.log(JSON.stringify(report.rate));

// 3. After the runtime stops, the key stays and a fresh subscriber sees it.
try {
  await writer.client.detachAgent(agentId);
} catch {}
await until(
  "the agent to close",
  async () => {
    const agent = (await writer.api.agents.ref(agentId).refresh())?.agent;
    return agent && agent.status === "closed" ? agent : null;
  },
  15_000,
).catch(() => null);
await writer.api.agents.ref(agentId).setMetadata({ "pi.attention": attentionOf(2048, 999) });
const fresh = await connect("fresh");
const freshList = await fresh.api.agents.list({});
const freshEntry = freshList.entries.find((e) => (e.agent ?? e).id === agentId);
const freshAgent = freshEntry?.agent ?? freshEntry;
report.afterStop = {
  status: freshAgent?.status,
  seq: freshAgent?.metadata?.["pi.attention"]?.seq,
  keys: Object.keys(freshAgent?.metadata ?? {}),
};
console.log(JSON.stringify(report.afterStop));

writeFileSync(join(out, "metadata.json"), JSON.stringify(report, null, 2));
console.log(`wrote ${join(out, "metadata.json")}`);
process.exit(0);
