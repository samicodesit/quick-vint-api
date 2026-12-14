import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

process.env.DRAFT_BROWSER_HARNESS_ONLY = "1";
const { reviewJourney } = await import("./test-local-browser-drafts.mjs");
const { page, browser, click, upload, snapshot, saved, stats } = reviewJourney;
const base = process.env.DRAFT_BROWSER_URL || "http://127.0.0.1:4331";
const next = page.locator('[data-draft-action="add-next"]');
const title = page.locator('[data-draft-field="title"]');
const pick = async (activate) => {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser", { timeout: 5000 }),
    activate(),
  ]);
  assert.ok(chooser.isMultiple());
  return chooser;
};

try {
  await page.goto(`${base}/app`);
  await page.locator('[data-draft-action="back"]:visible').waitFor();
  await upload(1);
  await click("generate");
  await next.waitFor();
  await saved();
  const original = (await snapshot()).drafts[0];
  const edit = "Black wrap dress with button fastening";
  await title.fill(edit);
  const cancel = await pick(() =>
    process.env.DRAFT_BROWSER_WEBKIT === "1" ||
    process.env.DRAFT_BROWSER_TOUCH === "1"
      ? next.tap()
      : next.click(),
  );
  await cancel.setFiles([]);
  await saved();
  assert.equal(await title.inputValue(), edit);
  assert.equal((await snapshot()).drafts.length, 1);
  assert.ok(await next.isVisible());

  const chooser = await pick(() => next.press("Enter"));
  await chooser.setFiles(
    ["front", "detail"].map((name) =>
      fileURLToPath(
        new URL(
          `../docs/qa/browser-drafts/sample-${name}.png`,
          import.meta.url,
        ),
      ),
    ),
  );
  await page.waitForFunction(
    () =>
      document.querySelectorAll("[data-draft-item-photos] [data-photo-options]")
        .length === 2,
  );
  const { drafts, photos } = await snapshot();
  assert.equal(drafts.length, 2);
  assert.equal(photos.length, 3);
  assert.equal(drafts.find((d) => d.id === original.id).title, edit);
  await click("generate");
  await next.waitFor();
  await saved();
  assert.equal(await title.inputValue(), "Dress 2");
  assert.deepEqual(stats().errors, []);
  console.log(
    "Passed mobile next-item picker, cancel, retry and second draft.",
  );
} finally {
  await browser.close();
}
