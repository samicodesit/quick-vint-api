import { signInFixture } from "./billing-browser-fixture.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const base = process.env.BILLING_QA_URL || "http://127.0.0.1:4331";
assert(
  ["127.0.0.1", "localhost"].includes(new URL(base).hostname),
  "Billing fixtures must only run locally",
);
const output = process.env.BILLING_QA_OUTPUT || "/tmp/autolister-billing-qa";
await mkdir(output, { recursive: true });
const copy = JSON.parse(
  await readFile(
    new URL("../src/data/billingCopy.json", import.meta.url),
    "utf8",
  ),
);
const browser = await chromium.launch({ headless: true });
const results = [];
try {
  for (const locale of ["en", "fr", "de", "nl", "pl", "es", "it", "pt"]) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.route("https://autolister.app/api/**", (route) => route.abort());
    await page.goto(
      base + (locale === "en" ? "/pricing" : "/" + locale + "/pricing"),
    );
    const wall = page.locator("[data-seller-plans]");
    const rows = wall.locator(".al-row");
    await rows.first().waitFor();
    for (const [mode, ids] of [
      ["monthly", ["starter", "pro"]],
      ["annual", ["starter", "pro"]],
      ["once", ["credits_10", "credits_30"]],
    ]) {
      await wall.locator(`[value="${mode}"]`).click();
      assert.deepEqual(
        await rows.evaluateAll((items) => items.map((item) => item.value)),
        ids,
      );
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        locale,
      );
    }
    await wall.locator('[value="once"]').press("Home");
    assert.equal(
      await wall.locator('[value="monthly"]').getAttribute("aria-pressed"),
      "true",
    );
    results.push("pricing:" + locale);
    if (locale === "en") {
      await page.route("**/api/stripe/create-checkout", (route) =>
        route.fulfill({ status: 503, json: { error: "Fixture" } }),
      );
      const checkout = page.waitForRequest(
        (request) =>
          request.url().endsWith("/api/stripe/create-checkout") &&
          request.method() === "POST",
      );
      await page.goto(
        base +
          "/pricing?source=extension&signed_in=true&email=fixture%40example.test&plan=free&checkout_plan=pro&interval=annual",
      );
      const { tier, interval, catalog } = (await checkout).postDataJSON();
      assert.deepEqual(
        [tier, interval, catalog],
        ["pro", "annual", "seller_v2"],
      );
      assert.equal(
        await wall.locator('[value="annual"]').getAttribute("aria-pressed"),
        "true",
      );
      assert.equal(
        await wall.locator('[value="pro"]').getAttribute("aria-pressed"),
        "true",
      );
      results.push("annual deep link");
    }
    await context.close();
  }
  for (const language of ["en", "de"]) {
    const locale = language === "cz" ? "cs" : language;
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale,
    });
    await signInFixture(context);
    await context.route("https://drafts-test.supabase.co/**", (route) =>
      route.fulfill({ json: {} }),
    );
    await context.route("https://autolister.app/api/**", (route) =>
      route.abort(),
    );
    const purchases = [];
    await context.route(base + "/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/user/usage")
        return route.fulfill({
          json: {
            plan: { tier: "free", status: "free", isPaid: false },
            hasCompletedDraft: true,
            canGenerate: false,
            limits: { freeLifetime: 1 },
            remaining: { freeLifetime: 0, packCredits: 0 },
          },
        });
      if (path === "/api/drafts")
        return route.fulfill({
          json: { drafts: [], imports: [], nextCursor: null },
        });
      if (path.startsWith("/api/stripe/")) {
        purchases.push({
          path,
          body: route.request().postDataJSON(),
          headers: route.request().headers(),
        });
        return route.fulfill({
          status: 503,
          json: { error: "Fixture checkout failure" },
        });
      }
      return route.fulfill({ json: {} });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(base + "/app/");
    await page.locator('[data-mobile-web="profile-menu-trigger"]').click();
    await page.locator('[data-mobile-web="upgrade"]').click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert.equal(
      await dialog.locator("h2").textContent(),
      copy[language].sellerTitle,
    );
    for (const mode of ["monthly", "annual", "once"]) {
      await dialog.locator(`[value="${mode}"]`).click();
      const ids =
        mode === "once" ? ["credits_10", "credits_30"] : ["starter", "pro"];
      for (const id of ids) {
        const before = purchases.length;
        await dialog.locator(`[value="${id}"]`).click();
        assert.equal(purchases.length, before);
        await dialog.locator("[data-plan-submit]").press("Enter");
        await dialog.locator("[data-paywall-status]:visible").waitFor();
        const { body, headers } = purchases.at(-1);
        assert.equal(purchases.length, before + 1);
        assert.equal(body.packId || body.tier, id);
        assert.equal(body.catalog, "seller_v2");
        if (mode !== "once") assert.equal(body.interval, mode);
        assert.equal(body.email, undefined);
        assert.equal(headers["x-autolister-client"], "mobile_web");
        assert.ok(headers.authorization.startsWith("Bearer "));
      }
    }
    await dialog.press("Escape");
    assert.equal(await page.locator("dialog[open]").count(), 0);
    await page.locator('[data-mobile-web="profile-menu-trigger"]').click();
    await page.locator('[data-mobile-web="buy-credits"]').click();
    assert.equal(
      await dialog
        .locator("h2")
        .evaluate((el) => el === document.activeElement),
      true,
    );
    assert.equal(await dialog.locator('[value="credits_10"]').count(), 1);
    await dialog.press("Escape");
    await page.locator("[data-draft-get-more]:visible").click();
    await dialog.waitFor();
    assert.equal(await dialog.locator(".al-row").count(), 2);
    assert.equal(await page.locator("dialog.mobile-paywall").count(), 1);
    await dialog.press("Escape");
    await page.locator("[data-draft-global-trigger]").click();
    const tone = page.locator(
      '[data-draft-global-settings] [data-draft-select="tone"]',
    );
    await tone.locator("[data-draft-select-trigger]").click();
    await tone.locator('[data-draft-select-option="professional"]').click();
    await dialog.waitFor();
    assert.deepEqual(
      await dialog
        .locator(".al-row")
        .evaluateAll((buttons) => buttons.map((button) => button.value)),
      ["starter", "pro"],
    );
    assert.equal(await page.locator("dialog.mobile-paywall").count(), 1);
    assert.deepEqual(errors, []);
    results.push(
      "webapp:" +
        language +
        ":all-six-checkouts/escape/credit-entry/feature-lock",
    );
    await context.close();
  }
  await writeFile(output + "/results.json", JSON.stringify(results, null, 2));
  console.log(results.join("\n"));
} finally {
  await browser.close();
}
