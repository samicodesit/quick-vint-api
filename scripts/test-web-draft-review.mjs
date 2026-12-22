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
const generatedItems = [];
function actions(target) {
  return reviewJourney
    .stats()
    .telemetryEvents.filter(
      (event) =>
        event.event === "web_draft_workspace_action" &&
        event.context.target === target,
    );
}
async function waitForAction(target) {
  const deadline = Date.now() + 10000;
  while (!actions(target).length && Date.now() < deadline)
    await page.waitForTimeout(30);
  assert.equal(actions(target).length, 1, target);
  const event = actions(target)[0];
  assert.equal(event.source, "mobile_web");
  assert.equal(event.accountId, "123e4567-e89b-42d3-a456-426614174000");
  return event.context;
}
let releaseAllowance;
const allowance = new Promise((resolve) => {
  releaseAllowance = resolve;
});

try {
  await page.route("**/api/generate", (route) => {
    generatedItems.push(route.request().postDataJSON().workspaceItemId);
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
    return route.fulfill({
      json: {
        plan: { tier: "free", status: "free", isPaid: false },
        hasCompletedDraft: generated > 0,
        canGenerate: true,
        limits: { freeLifetime: 5 },
        remaining: {
          freeLifetime: 5 - generated,
          generations: 5 - generated,
          packCredits: 0,
        },
      },
    });
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${base}/app`);
  await action("back").waitFor();
  assert.equal(await page.locator('[data-draft-action="write"]').count(), 0);
  const meter = page.locator("[data-draft-free-meter]");
  assert.equal(await meter.isVisible(), false);
  await upload(2);
  assert.equal(await meter.isVisible(), false);
  assert.equal(actions("usage_meter_shown").length, 0);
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
  await page.locator("dialog.mobile-extension-suggestion").waitFor();
  await page.locator("dialog.mobile-extension-suggestion .suggest-later").click();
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
  await meter.scrollIntoViewIfNeeded();
  await waitForAction("usage_meter_shown");
  await page.locator("[data-draft-get-more]:visible").click();
  await waitForAction("usage_meter_get_more");
  await page
    .locator("dialog[open]")
    .getByRole("button", { name: "Close paid options" })
    .click();
  await nextButton.scrollIntoViewIfNeeded();
  assert.equal(
    (await waitForAction("add_next_shown")).workspaceItemId,
    firstItem,
  );
  await action("add-next").focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () =>
      !document.querySelector("[data-draft-copy-fields]").getClientRects()
        .length,
  );
  await page
    .locator("dialog.mobile-extension-suggestion")
    .waitFor({ state: "detached" });
  const beforeUpload = (await snapshot()).drafts;
  assert.equal(beforeUpload.length, 1);
  assert.equal(beforeUpload[0].state, "draft");
  assert.equal(beforeUpload[0].title, edit);
  const tap = await waitForAction("add_next_item");
  assert.equal(tap.workspaceItemId, firstItem);
  assert.equal(actions("next_item_photos_saved").length, 0);
  assert.equal(actions("mark_as_listed").length, 0);
  await upload(2);
  const afterUpload = (await snapshot()).drafts;
  assert.equal(afterUpload.length, 2);
  assert.equal(afterUpload.filter((draft) => draft.id !== firstItem).length, 1);
  assert.equal(afterUpload.find((draft) => draft.id === firstItem).title, edit);
  const nextItem = afterUpload.find((draft) => draft.id !== firstItem).id;
  const photos = await waitForAction("next_item_photos_saved");
  assert.equal(photos.operationId, tap.operationId);
  assert.equal(photos.workspaceItemId, nextItem);
  await click("generate");
  await listedButton.click();
  const marked = await waitForAction("mark_as_listed");
  assert.equal(marked.workspaceItemId, nextItem);
  assert.equal(
    (await snapshot()).drafts.find((draft) => draft.id === nextItem).state,
    "done",
  );
  assert.deepEqual(generatedItems, [firstItem, nextItem]);
  assert.equal(actions("next_item_photos_saved").length, 1);
  assert.equal(actions("usage_meter_shown").length, 1);
  assert.deepEqual(reviewJourney.stats().errors, []);
  console.log(
    "Passed saved-result copying, switching, editing and starting a distinct item during a single draft journey.",
  );
} finally {
  releaseAllowance();
  await browser.close();
}
