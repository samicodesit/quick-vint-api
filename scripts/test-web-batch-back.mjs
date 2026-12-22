// Exercise a local app with mocked authentication, uploads, usage and billing.
// DRAFT_BROWSER_URL=http://127.0.0.1:4331 node scripts/test-web-batch-back.mjs [success|cancel|refund|last|selected]
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const scenario = process.argv[2] || "success";
assert.ok(
  ["success", "cancel", "refund", "last", "selected"].includes(scenario),
);
const base = new URL(process.env.DRAFT_BROWSER_URL || "http://127.0.0.1:4331");
assert.ok(
  base.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname),
);
process.env.DRAFT_BROWSER_URL = base.origin;
process.env.DRAFT_BROWSER_HARNESS_ONLY = "1";
process.env.DRAFT_BROWSER_HEADLESS = "1";
const { reviewJourney: fixture } =
  await import("./test-local-browser-drafts.mjs");
const { page, browser } = fixture;
const calls = [];
const last = scenario === "last";
let credits = last ? 1 : 3;
let opens = 0;
const jobId = randomUUID();
const checkout = "https://checkout.stripe.com/fixture-no-transaction";
const out = process.env.DRAFT_BROWSER_OUTPUT;
const view = process.env.DRAFT_BROWSER_WEBKIT === "1" ? "mobile" : "desktop";
async function shot(name, suffix = "") {
  await fixture.settled();
  await fixture.bounds(name);
  if (out)
    await page.screenshot({ path: `${out}/${name}-${view}${suffix}.png` });
}
async function run() {
  page.setDefaultTimeout(15000);
  await page.route(base.origin + "/api/user/model", (route) =>
    route.fulfill({
      json: {
        model: { state: "ready" },
        enabled: true,
        listingPhotosAvailable: true,
      },
    }),
  );
  await page.route(base.origin + "/api/user/usage", (route) =>
    route.fulfill({
      json: {
        canGenerate: credits > 0,
        blockedReason: credits === 0 ? "monthly_limit" : null,
        plan: { tier: "pro", isPaid: true, status: "active" },
        remaining: {
          generations: credits,
          minute: 8,
          monthly: credits,
          daily: credits,
        },
        limits: { monthly: 50, daily: 30, minute: 8 },
      },
    }),
  );
  await page.route(base.origin + "/api/generate", (route) => {
    const body = route.request().postDataJSON();
    calls.push([
      body.generationMode,
      body.batchPosition,
      body.includeBackPhoto === true,
    ]);
    credits -= body.includeBackPhoto ? 2 : 1;
    return route.fulfill({
      json: {
        title: "Dress " + calls.length,
        description: "A green dress.",
        ...(scenario === "refund" && calls.length === 1
          ? { modelPhotos: { jobId, status: "queued" } }
          : {}),
      },
    });
  });
  await page.route(
    base.origin + "/api/listing-model-photos?id=" + jobId,
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      credits++;
      return route.fulfill({
        json: { status: "skipped", expectedPhotos: 1, backUnavailable: true },
      });
    },
  );
  // Fulfill both the API and hosted navigation locally. All other nonlocal
  // requests are blocked by the shared harness.
  await page.route(base.origin + "/api/stripe/create-credit-checkout", (r) => {
    opens++;
    return r.fulfill({ json: { url: checkout } });
  });
  await page.route(checkout, (r) =>
    r.fulfill({ contentType: "text/html", body: "<p>Mocked payment</p>" }),
  );
  await page.goto(base.origin + "/app");
  await page
    .locator("[data-draft-items][aria-busy=false]")
    .waitFor({ state: "attached" });
  if (await page.locator("[data-draft-action=back]:visible").count())
    await fixture.click("back");
  await fixture.click("bulk");
  await fixture.upload(4, true);
  for (let n = 1; n <= 2; n++) {
    const pool = page.locator("[data-draft-pool] input");
    await pool.nth(0).check();
    await pool.nth(1).check();
    await fixture.click("group");
    await page.waitForFunction(
      (count) =>
        document.querySelectorAll(".draft-group-card").length === count &&
        document.querySelectorAll("[data-draft-pool] input").length ===
          4 - 2 * count,
      n,
    );
  }
  const scope = scenario === "selected" ? "selected" : "groups";
  if (scope === "selected") {
    await fixture.click("close-import");
    await fixture.click("selection");
    await fixture.click("select-ready");
  }
  const option = page.locator(`[data-batch-back=${scope}] input`);
  await option.waitFor();
  assert.equal(await option.isChecked(), false);
  assert.equal(await option.isDisabled(), last);
  const cost = page.locator(
    scope === "groups" ? "[data-draft-batch-cost]" : "[data-selection-cost]",
  );
  assert.equal(await cost.textContent(), "2 credits");
  if (!last) {
    assert.equal(
      await page.locator(`[data-batch-back=${scope}] small`).textContent(),
      "+1 credit per item",
    );
    if (scenario === "success") await shot("after");
    if (view === "mobile") await option.tap();
    else if (scenario === "selected") await option.press("Space");
    else await option.check();
    assert.equal(await option.isChecked(), true);
    assert.equal(await cost.textContent(), "Up to 4 credits");
  }
  if (scenario === "success") await shot("after", "-checked");
  if (last || scenario === "selected") await shot("batch-" + scenario);
  const confirmations = [];
  page.on("dialog", (dialog) => confirmations.push(dialog.message()));
  await fixture.click("generate-" + scope);
  const completed = () =>
    page.waitForFunction(() =>
      document
        .querySelector("[data-draft-queue-title]")
        ?.textContent?.includes("2 of 2 ready"),
    );
  if (scenario === "refund") {
    await completed();
    assert.equal(
      await page.locator("[data-paywall-options]:visible").count(),
      0,
    );
    assert.deepEqual(calls, [
      ["batch", "first", true],
      ["batch", "later", true],
    ]);
    assert.equal(credits, 0);
    return;
  }
  await page.locator("[data-paywall-options]:visible").waitFor();
  assert.equal(
    confirmations[0],
    "Generate 1 of 2 items? The remaining items stay saved.",
  );
  assert.deepEqual(calls, [["batch", "first", !last]]);
  const snapshot = () =>
    page.evaluate(() => {
      const key = Object.keys(sessionStorage).find((k) =>
        k.startsWith("autolister:draft-queue:"),
      );
      return key ? JSON.parse(sessionStorage.getItem(key)) : null;
    });
  const queued = await snapshot();
  assert.equal(queued.waitingForCredits, true);
  assert.equal(queued.remaining.length, 1);
  assert.equal(queued.backIds.includes(queued.remaining[0]), !last);
  await page
    .locator("[data-paywall-options] [data-plan-submit]:visible")
    .click();
  await page.waitForURL(checkout);
  assert.equal(opens, 1);
  credits += 10;
  if (scenario === "cancel") {
    await page.goto(base.origin + "/app?checkout=cancel");
    await page.waitForFunction(() => {
      const key = Object.keys(sessionStorage).find((k) =>
        k.startsWith("autolister:draft-queue:"),
      );
      return (
        key &&
        JSON.parse(sessionStorage.getItem(key)).waitingForCredits === false
      );
    });
    await page.locator("[data-draft-action=resume]:visible").waitFor();
    assert.equal(calls.length, 1);
    await fixture.click("resume");
  } else await page.goto(base.origin + "/app?checkout=success");
  await completed();
  assert.deepEqual(calls, [
    ["batch", "first", !last],
    ["batch", "later", !last],
  ]);
  await page.reload();
  await page
    .locator("[data-draft-items][aria-busy=false]")
    .waitFor({ state: "attached" });
  assert.equal(await snapshot(), null);
  assert.equal(calls.length, 2);
}
try {
  await run();
  console.log(JSON.stringify({ scenario, view, calls, credits, opens }));
} catch (error) {
  console.log(
    JSON.stringify({
      scenario,
      calls,
      credits,
      opens,
      status: await page
        .locator("[data-draft-queue-title]")
        .textContent({ timeout: 1000 })
        .catch(() => null),
    }),
  );
  throw error;
} finally {
  await browser.close();
}
