#!/usr/bin/env node
/**
 * Screenshots and measures Paseo's web UI in a running harness (see
 * paseo-harness.mjs). Opens the web UI the daemon serves in headless
 * Chromium, lets it connect, opens an agent or a path, optionally expands the
 * collapsed tool groups, crops to the named regions and writes a PNG.
 * `--measure` prints the CSS-pixel boxes of the targets and selectors.
 *
 *   paseo-shot.mjs --agent <id> --out agent.png
 *   paseo-shot.mjs --agent <id> --expand --target chat --target composer --out chat.png
 *   paseo-shot.mjs --agent <id> --click '[data-testid=context-window-meter]' --measure
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** Named regions of the agent page (React Native web renders testID as data-testid). */
export const TARGETS = {
  page: [],
  pane: ['[data-testid="workspace-pane-main"]'],
  chat: ['[data-testid="agent-chat-scroll"]'],
  composer: ['[data-testid="message-input-root"]'],
  toolbar: ['[data-testid="agent-controls-toolbar"]'],
  sidebar: [
    '[data-testid="sidebar-nav-scroll"]',
    '[data-testid^="sidebar-project-workspace-list"]',
  ],
};

/** Parses the command line; throws an Error with the reason when it is wrong. */
export function parseShotArgs(argv, env = process.env) {
  const { values } = parseArgs({
    args: argv,
    options: {
      work: {
        type: "string",
        default: env.PI_PASEO_HARNESS ?? join(tmpdir(), "pi-paseo-harness"),
      },
      server: { type: "string" },
      "server-id": { type: "string" },
      agent: { type: "string" },
      path: { type: "string" },
      target: { type: "string", multiple: true },
      selector: { type: "string", multiple: true },
      expand: { type: "boolean", default: false },
      click: { type: "string", multiple: true },
      "wait-for": { type: "string", multiple: true },
      theme: { type: "string", default: "dark" },
      width: { type: "string", default: "1280" },
      height: { type: "string", default: "900" },
      scale: { type: "string", default: "2" },
      pad: { type: "string", default: "8" },
      settle: { type: "string", default: "800" },
      timeout: { type: "string", default: "30000" },
      out: { type: "string" },
      measure: { type: "boolean", default: false },
    },
  });
  for (const name of values.target ?? []) {
    if (!Object.hasOwn(TARGETS, name)) {
      throw new Error(`Unknown --target ${name}; one of ${Object.keys(TARGETS).join(", ")}`);
    }
  }
  if (values.theme !== "dark" && values.theme !== "light") {
    throw new Error(`--theme must be dark or light: ${values.theme}`);
  }
  for (const flag of ["width", "height", "scale", "pad", "settle", "timeout"]) {
    const n = Number(values[flag]);
    if (!Number.isFinite(n) || n < 0)
      throw new Error(`--${flag} must be a number: ${values[flag]}`);
  }
  if (values.agent && values.path) throw new Error("Pass --agent or --path, not both.");
  if (!values.out && !values.measure)
    throw new Error("Nothing to do: pass --out <png> or --measure.");
  return { ...values, work: resolve(values.work) };
}

/** The web UI's route for an agent; it opens the agent's tab in its workspace. */
export function agentPath(serverId, agentId) {
  return `/h/${encodeURIComponent(serverId)}/agent/${encodeURIComponent(agentId)}`;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function harnessState(values) {
  const state = join(values.work, "state.json");
  if (!existsSync(state)) {
    if (values.server && (values["server-id"] || !values.agent)) return {};
    fail(`No harness state at ${state}; pass --server <url> (and --server-id for --agent).`);
  }
  return JSON.parse(readFileSync(state, "utf8"));
}

async function loadPlaywright() {
  for (const base of [process.cwd(), import.meta.dirname]) {
    try {
      return createRequire(join(base, "noop.js"))("playwright");
    } catch {}
  }
  try {
    const { execSync } = await import("node:child_process");
    const global = execSync("npm root -g", { encoding: "utf8" }).trim();
    return createRequire(join(global, "noop.js"))("playwright");
  } catch {
    fail("Playwright is not installed. npm install -g playwright, or run where it resolves.");
  }
}

/** How many plugins the harness daemon runs; 0 without a harness config (`--server`). */
function enabledPlugins(work) {
  const config = join(work, "paseo-home", "config.json");
  if (!existsSync(config)) return 0;
  const { plugins = {} } = JSON.parse(readFileSync(config, "utf8"));
  return Object.values(plugins).filter((plugin) => plugin.enabled !== false).length;
}

/**
 * Paseo asks each new browser before it runs a plugin's app code, one modal per
 * plugin, which covers the page until answered. Every plugin here has app code.
 */
export async function allowPluginCode(page, count, timeout = 30_000) {
  const modal = page.locator('[data-testid="plugin-execution-approval"]');
  for (let i = 0; i < count; i++) {
    await page.click('[data-testid="plugin-execution-approval-allow"]', { timeout });
  }
  if (count) await modal.waitFor({ state: "hidden", timeout });
}

async function main(values) {
  const state = harnessState(values);
  const server = values.server ?? state.serverUrl;
  const serverId = values["server-id"] ?? state.serverId;
  const path = values.path ?? (values.agent ? agentPath(serverId, values.agent) : "/");
  const timeout = Number(values.timeout);
  const playwright = await loadPlaywright();
  const browser = await playwright.chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: Number(values.width), height: Number(values.height) },
      deviceScaleFactor: Number(values.scale),
      colorScheme: values.theme,
    });
    // The web UI registers the daemon that served it on first load; a deep
    // link opened before that lands on "Open a project" instead.
    // It sometimes never connects on a load (seen right after a plugin
    // install), so load it again until it does.
    for (let attempt = 0; ; attempt++) {
      await page.goto(new URL("/", server).toString(), { waitUntil: "networkidle", timeout });
      if (!serverId) break;
      try {
        await page.waitForFunction(
          (id) => (localStorage.getItem("@paseo:daemon-registry") ?? "").includes(id),
          serverId,
          { timeout: 10_000 },
        );
        break;
      } catch (error) {
        if (attempt >= 4)
          throw new Error(`The web UI never connected to ${server}`, { cause: error });
      }
    }
    await allowPluginCode(page, enabledPlugins(values.work), timeout);
    const url = new URL(path, server).toString();
    const agentTab = values.agent ? `[data-testid="workspace-tab-agent_${values.agent}"]` : null;
    for (let attempt = 0; ; attempt++) {
      await page.goto(url, { waitUntil: "networkidle", timeout });
      if (!agentTab) break;
      try {
        await page.waitForSelector(agentTab, { timeout: 5000 });
        await page.waitForSelector(TARGETS.composer[0], { timeout });
        break;
      } catch (error) {
        if (attempt >= 4)
          throw new Error(`The agent page did not open (now at ${page.url()})`, { cause: error });
      }
    }
    for (const selector of values["wait-for"] ?? []) {
      await page.waitForSelector(selector, { timeout });
    }
    if (values.expand) {
      // "Used N other tools": open each collapsed group in the timeline.
      for (const summary of await page.$$('[data-testid="turn-summary"]')) {
        await summary.click();
      }
    }
    for (const selector of values.click ?? []) await page.click(selector, { timeout });
    // Move the pointer away so hover styles and focus rings stay out.
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.activeElement?.blur?.());
    await page.waitForTimeout(Number(values.settle));

    const selectors = [
      ...(values.target ?? []).flatMap((name) => TARGETS[name]),
      ...(values.selector ?? []),
    ];
    const boxes = [];
    for (const selector of selectors) {
      for (const handle of await page.$$(selector)) {
        const box = await handle.boundingBox();
        if (box && box.width && box.height) boxes.push({ selector, ...box });
      }
    }
    if (values.measure) console.log(JSON.stringify({ url: page.url(), boxes }, null, 2));

    if (values.out) {
      let clip;
      if (selectors.length) {
        if (!boxes.length) fail(`Nothing matched: ${selectors.join(", ")}`);
        const pad = Number(values.pad);
        const left = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad);
        const top = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad);
        const right = Math.max(...boxes.map((b) => b.x + b.width)) + pad;
        const bottom = Math.max(...boxes.map((b) => b.y + b.height)) + pad;
        clip = { x: left, y: top, width: right - left, height: bottom - top };
      }
      await page.screenshot({ path: values.out, ...(clip ? { clip } : {}) });
      console.error(`wrote ${values.out}`);
    }
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let values;
  try {
    values = parseShotArgs(process.argv.slice(2));
  } catch (error) {
    fail(error.message);
  }
  await main(values);
}
