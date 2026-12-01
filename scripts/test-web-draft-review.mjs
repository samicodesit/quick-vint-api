import assert from "node:assert/strict";

process.env.DRAFT_BROWSER_HARNESS_ONLY = "1";
const { reviewJourney } = await import("./test-local-browser-drafts.mjs");
const { page, browser, click, upload, snapshot } = reviewJourney;
const base = process.env.DRAFT_BROWSER_URL || "http://127.0.0.1:4331";
const action = (name) =>
  page.locator(`[data-draft-action="${name}"]:visible`).first();
const field = (name) =>
  page.locator(`[data-draft-field="${name}"]:visible`).first();
const title = "Black wrap dress";
const longDescription =
  "Black wrap dress with short puff sleeves and three waist buttons.";
const shortDescription = "Black wrap dress with three waist buttons.";
let generated = 0;
let releaseAllowance;
const allowance = new Promise((resolve) => {
  releaseAllowance = resolve;
});

try {
  await page.route("**/api/generate", (route) => {
    generated++;
    return route.fulfill({
      json: {
        title,
        description: longDescription,
        shortDescription,
        longDescription,
      },
    });
  });
  await page.route("**/api/user/usage", async (route) => {
    if (generated) await allowance;
    return route.fallback();
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${base}/app`);
  await action("back").waitFor();
  assert.equal(await page.locator('[data-draft-action="write"]').count(), 0);
  const meter = page.locator("[data-draft-free-meter]");
  assert.equal(await meter.isVisible(), false);
  await upload(2);
  assert.equal(await meter.isVisible(), false);
  await click("generate");
  await page.waitForFunction(
    (expected) =>
      document.querySelector('[data-draft-field="title"]')?.value === expected,
    title,
  );

  assert.equal(await action("done").isDisabled(), true);
  assert.equal(await action("add-next").isDisabled(), true);
  assert.equal(
    await page.locator('[data-draft-input="item"]').first().isDisabled(),
    true,
  );
  await click("copy-title");
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    title,
  );
  await page.locator("aside.mobile-extension-suggestion").waitFor();
  await click("variant-description");
  await click("copy-description");
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    shortDescription,
  );
  await click("variant-description");
  assert.equal(await field("description").inputValue(), longDescription);
  const edit = "Black wrap dress with button fastening";
  await field("title").fill(edit);
  releaseAllowance();
  await page.waitForFunction(
    () => !document.querySelector('[data-draft-action="done"]').disabled,
  );
  assert.equal(await field("title").inputValue(), edit);
  await meter.waitFor();

  const nextButton = action("add-next");
  const listedButton = action("done");
  assert.equal(
    await nextButton.evaluate((button) =>
      button.classList.contains("draft-primary"),
    ),
    true,
  );
  assert.equal(
    await listedButton.evaluate((button) =>
      button.classList.contains("draft-primary"),
    ),
    false,
  );
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const left = await listedButton.boundingBox();
    const right = await nextButton.boundingBox();
    assert.ok(left.x + left.width <= right.x + 1);
    assert.ok(right.height >= 44 && right.x + right.width <= width);
  }
  const firstItem = (await snapshot()).drafts[0].id;
  await action("add-next").focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () =>
      !document.querySelector("[data-draft-copy-fields]").getClientRects()
        .length,
  );
  await page
    .locator("aside.mobile-extension-suggestion")
    .waitFor({ state: "detached" });
  const beforeUpload = (await snapshot()).drafts;
  assert.equal(beforeUpload.length, 1);
  assert.equal(beforeUpload[0].state, "draft");
  assert.equal(beforeUpload[0].title, edit);
  await upload(1);
  const afterUpload = (await snapshot()).drafts;
  assert.equal(afterUpload.length, 2);
  assert.equal(afterUpload.filter((draft) => draft.id !== firstItem).length, 1);
  assert.equal(afterUpload.find((draft) => draft.id === firstItem).title, edit);
  assert.equal(generated, 1);
  assert.deepEqual(reviewJourney.stats().errors, []);
  console.log(
    "Passed saved-result copying, switching, editing and starting a distinct item during a single draft journey.",
  );
} finally {
  releaseAllowance();
  await browser.close();
}
