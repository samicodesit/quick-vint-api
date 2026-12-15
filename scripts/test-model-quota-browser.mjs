import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const base = process.env.DRAFT_BROWSER_URL || "http://127.0.0.1:4331";
assert.ok(["localhost", "127.0.0.1"].includes(new URL(base).hostname));
const engine = process.env.DRAFT_BROWSER_WEBKIT === "1" ? "webkit" : "chromium";
const output = process.env.DRAFT_BROWSER_OUTPUT || "/tmp/model-quota-browser";
if (process.env.MODEL_QUOTA_MATRIX_CHILD !== "1") {
  // Match a fresh emulated screen to each viewport before loading the app.
  for (const [width, height, desktop] of [
    [390, 844, false],
    [320, 740, false],
    [1366, 950, true],
  ]) {
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(import.meta.url)],
      {
        stdio: "inherit",
        env: {
          ...process.env,
          MODEL_QUOTA_MATRIX_CHILD: "1",
          DRAFT_BROWSER_WIDTH: String(width),
          DRAFT_BROWSER_HEIGHT: String(height),
          DRAFT_BROWSER_DESKTOP: desktop ? "1" : "0",
        },
      },
    );
    assert.equal(result.status, 0, `${engine} ${width}px browser check failed`);
  }
} else {
  process.env.DRAFT_BROWSER_HARNESS_ONLY = "1";
  const { reviewJourney: h } = await import("./test-local-browser-drafts.mjs");
  const { page, context, browser } = h;
  const width = Number(process.env.DRAFT_BROWSER_WIDTH);
  await mkdir(output, { recursive: true });
  let creates = 0;
  await context.route(`${base}/api/user/model`, (route) => {
    if (route.request().postDataJSON()?.action === "create") {
      creates++;
      return route.fulfill({
        status: 429,
        json: {
          code: "free_lifetime_limit",
          error:
            "Free listing limit reached. Upgrade your plan or buy a one-time credit pack.",
        },
      });
    }
    return route.fulfill({
      json: { enabled: false, invitationState: "dismissed", model: null },
    });
  });
  async function deny() {
    await page.locator("[data-model-compact]").click();
    await page.locator("dialog.um-modal[open] form").waitFor();
    const labels = await page.evaluate(() =>
      ["Female", "Brown", "Average", "Medium tan", "Create and enable"].map(
        (key) => AutoListerModelCopy.text(key),
      ),
    );
    for (const name of labels.slice(0, 4))
      await page.getByRole("radio", { name, exact: true }).check();
    await page.getByRole("button", { name: labels[4], exact: true }).click();
    const expected = await page.evaluate(
      () =>
        AutoListerSharedUiCopy.billing[
          AutoListerSharedUiCopy.normalizeLocale(
            AutoListerModelCopy.getLocale(),
          )
        ].freeLimitMessage,
    );
    await page.waitForFunction(
      (text) => document.querySelector(".um-error")?.textContent === text,
      expected,
      { timeout: 10000 },
    );
    await page.locator(".um-error").scrollIntoViewIfNeeded();
    const bounds = await page
      .locator(".um-error")
      .evaluate((el) => ({
        width: el.clientWidth,
        scrollWidth: el.scrollWidth,
      }));
    assert.ok(
      bounds.width > 200 && bounds.scrollWidth <= bounds.width,
      JSON.stringify(bounds),
    );
    return expected;
  }
  const results = [];
  try {
    await page.goto(`${base}/app`, { waitUntil: "domcontentloaded" });
    const drafts = page.locator('[data-draft-items][aria-busy="false"]');
    await drafts.waitFor({ state: "attached" });
    const back = page.locator('[data-draft-action="back"]:visible');
    if (await back.count()) await back.first().click();
    await drafts.waitFor();
    assert.equal(
      await page.evaluate(() => innerWidth),
      width,
      "Requested viewport was not applied",
    );
    for (let round = 1; round <= 3; round++) {
      results.push({ round, width, text: await deny() });
      if (round === 1)
        await page.screenshot({
          path: `${output}/model-quota-${engine}-${width}.png`,
          fullPage: true,
        });
      await page.keyboard.press("Escape");
      await page.locator("dialog.um-modal").waitFor({ state: "detached" });
    }
    if (width === 320) {
      const locales = await page.evaluate(() =>
        Object.keys(AutoListerModelCopy.copy),
      );
      for (const locale of locales) {
        await page.evaluate(
          (code) => AutoListerModelCopy.setLocale(code),
          locale,
        );
        results.push({ locale, width, text: await deny() });
        await page.keyboard.press("Escape");
        await page.locator("dialog.um-modal").waitFor({ state: "detached" });
      }
    }
    assert.equal(creates, results.length);
    assert.equal(h.stats().generations, 0);
    await writeFile(
      `${output}/model-quota-${engine}-${width}.json`,
      JSON.stringify({ results, creates, providerCalls: 0 }, null, 2),
    );
    console.log(
      `Model quota guidance passed in ${engine} at ${width}px. Local fixtures only.`,
    );
  } finally {
    await browser.close();
  }
}
