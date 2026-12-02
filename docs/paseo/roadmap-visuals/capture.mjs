/** Browser-only mockup captures; pass --playwright /path/to/playwright/index.mjs if needed. */
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import assert from "node:assert/strict";

const { values } = parseArgs({
  options: { playwright: { type: "string" }, "executable-path": { type: "string" } },
});
const here = dirname(fileURLToPath(import.meta.url));
const playwright = values.playwright
  ? await import(pathToFileURL(resolve(values.playwright)).href)
  : createRequire(import.meta.url)("playwright");
const browser = await playwright.chromium.launch({
  headless: true,
  ...(values["executable-path"] ? { executablePath: resolve(values["executable-path"]) } : {}),
});
try {
  const page = await browser.newPage({
    viewport: { width: 1600, height: 1060 },
    deviceScaleFactor: 1,
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(pathToFileURL(join(here, "index.html")).href);
  for (const concept of ["trail", "atlas", "stations"]) {
    await page.locator(`[data-concept="${concept}"]`).click();
    await page.screenshot({ path: join(here, `${concept}.png`), fullPage: true });
  }
  await page.locator('[data-concept="atlas"]').click();
  await page.locator('#graph [data-step="10"]').focus();
  await page.keyboard.press("Enter");
  assert.match(await page.locator("#atlas-detail").innerText(), /Session lifecycle/);
  assert.equal(await page.evaluate(() => document.activeElement.dataset.step), "10");
  assert.equal(await page.locator("#graph .edge.highlight").count(), 2);
  await page.locator('#graph [data-step="9"]').click();
  await page.locator("#list-toggle").click();
  assert.equal(await page.locator("#mobile-rows").isVisible(), true);
  await page.locator("#list-toggle").click();
  await page.locator("#graph-toggle").click();
  assert.equal(await page.locator("#graph .node").count(), 17);
  assert.equal(await page.locator("#graph .edge").count(), 19);
  await page.locator("#graph-toggle").click();
  await page.locator('[data-concept="stations"]').click();
  await page.locator('[data-phase="4"]').click();
  assert.match(await page.locator("#phase-rows").innerText(), /Retire bb/);
  await page.locator('[data-phase="2"]').click();
  await page.locator('[data-concept="atlas"]').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => scrollTo(0, 0));
  // Capture the phone's first screen: full list and detail remain available below the fold.
  await page.screenshot({ path: join(here, "atlas-phone.png") });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator('#mobile-rows [data-step="14"]').click();
  assert.match(await page.locator("#atlas-detail").innerText(), /explicit go-ahead/);
  assert.match(await page.locator(".focusbox").innerText(), /step 14/i);
  await page.locator("#graph-toggle").click();
  assert.equal(await page.locator("#mobile-rows .trailrow").count(), 17);
  for (const concept of ["trail", "stations"]) {
    await page.locator(`[data-concept="${concept}"]`).click();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
  }
  assert.deepEqual(errors, []);
  console.log(
    "Captured three desktop concepts and atlas at 390px. Selection, phase drill-down, 17 nodes / 19 edges, phone overflow and browser errors checked.",
  );
} finally {
  await browser.close();
}
