/** Capture the real plugin in a private paseo-screenshot harness, after generate.mjs. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
const { values } = parseArgs({
  options: {
    work: { type: "string" },
    playwright: { type: "string" },
    "executable-path": { type: "string" },
    "graph-agent": { type: "string" },
    "table-agent": { type: "string" },
    "pulse-agent": { type: "string" },
  },
});
const here = dirname(fileURLToPath(import.meta.url));
const state = JSON.parse(readFileSync(join(resolve(values.work), "state.json"), "utf8"));
const { chromium } = await import(
  values.playwright ? pathToFileURL(resolve(values.playwright)).href : "playwright"
);
const browser = await chromium.launch(
  values["executable-path"] ? { executablePath: values["executable-path"] } : {},
);
const page = await browser.newPage({
  viewport: { width: 1600, height: 1200 },
  deviceScaleFactor: 1,
  colorScheme: "light",
});
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
async function openAgent(id, title) {
  await page.goto(state.serverUrl, { waitUntil: "networkidle" });
  await page.waitForFunction(
    (serverId) => (localStorage.getItem("@paseo:daemon-registry") ?? "").includes(serverId),
    state.serverId,
  );
  await page.goto(`${state.serverUrl}/h/${state.serverId}/agent/${id}`, {
    waitUntil: "networkidle",
  });
  await page.getByText(title, { exact: true }).first().waitFor();
  await page.waitForTimeout(400);
}
async function screenshot(name) {
  await page.mouse.move(1, 800);
  await page.screenshot({ path: join(here, `${name}.png`) });
}
try {
  await openAgent(values["graph-agent"], "Roadmap / dependency focus");
  await page.getByRole("button", { name: "关闭流动动效", exact: true }).click();
  await page.getByRole("button", { name: "在完整窗口中打开", exact: true }).click();
  await page.waitForTimeout(300);
  await screenshot("graph");
  await page.getByText("9 · Actions & forms", { exact: true }).last().click();
  assert.match(await page.locator("body").innerText(), /Sample evidence/);
  await screenshot("graph-detail");
  await page.getByRole("button", { name: "Independent work", exact: true }).click();
  assert.match(await page.locator("body").innerText(), /Native todos and the Pi panel depend/);

  await openAgent(values["table-agent"], "Roadmap / execution ledger");
  assert.equal(await page.getByRole("button", { name: /^Inspect row / }).count(), 17);
  await page.getByRole("button", { name: "Remaining", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: /^Inspect row / }).count(), 8);
  await screenshot("table");
  await page.getByRole("button", { name: "Inspect row 1", exact: true }).click();
  await screenshot("table-detail");
  await page.getByRole("button", { name: "Needs you", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: /^Inspect row / }).count(), 1);

  await openAgent(values["pulse-agent"], "Roadmap / delivery pulse");
  assert.match(await page.locator("body").innerText(), /9 \/ 17/);
  await screenshot("pulse");

  await page.setViewportSize({ width: 390, height: 844 });
  await openAgent(values["graph-agent"], "Roadmap / dependency focus");
  await page.getByRole("button", { name: "在完整窗口中打开", exact: true }).click();
  await page.waitForTimeout(300);
  await screenshot("graph-phone");
  await page.getByRole("button", { name: "Independent work", exact: true }).click();
  await screenshot("graph-phone-focus");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await openAgent(values["table-agent"], "Roadmap / execution ledger");
  await page.getByRole("button", { name: "Needs you", exact: true }).click();
  await page.getByRole("button", { name: "Inspect row 1", exact: true }).click();
  await screenshot("table-phone");
  assert.deepEqual(errors, []);

  await page.setViewportSize({ width: 2000, height: 1500 });
  await page.goto(pathToFileURL(join(here, "comparison.html")).href);
  for (const name of ["graph", "table", "pulse"]) {
    await page
      .locator(`#${name} img`)
      .evaluateAll((images) => Promise.all(images.map((image) => image.decode())));
    await page.locator(`#${name}`).screenshot({ path: join(here, `${name}-comparison.png`) });
  }
  console.log(
    "Captured actual Graph Tables graph, selection, table, row details, pulse and phone web layout. Verified 17→8→1 filtering, graph walkthrough, selection and no browser errors.",
  );
} finally {
  await browser.close();
}
