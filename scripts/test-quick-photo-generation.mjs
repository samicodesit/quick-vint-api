import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

process.env.DRAFT_BROWSER_HARNESS_ONLY = "1";
const {
  reviewJourney: { browser, context, page, click, snapshot, stats },
} = await import("./test-local-browser-drafts.mjs");
const base = process.env.DRAFT_BROWSER_URL || "http://127.0.0.1:4396";
const out = process.env.DRAFT_BROWSER_OUTPUT || "/tmp/autolister-quick-photo";
const baseline = process.env.QUICK_BASELINE === "1";
const desktop = process.env.QUICK_DESKTOP === "1";
const cases = (
  process.env.QUICK_CASES ||
  "timed,review,slow-first,failed,local,navigate,transfer-failed"
).split(",");
const digest = (b) => createHash("sha256").update(b).digest("hex");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const dir = new URL(
  "../docs/qa/conversion-reliability/provider-test/",
  import.meta.url,
);
const files = await Promise.all(
  [
    "mixed-panel-jacket-primary.jpg",
    "mixed-panel-jacket-remaining-secondary.jpg",
  ].map(async (name) => ({
    name,
    mimeType: "image/jpeg",
    buffer: await readFile(new URL(name, dir)),
  })),
);
const sessions = new Map();
const rows = [];
let receipts = [],
  generations = [],
  cancellations = [],
  holdComplete = false,
  failComplete = false,
  releaseComplete;
await mkdir(out, { recursive: true });
await page.setViewportSize(
  desktop ? { width: 1280, height: 900 } : { width: 390, height: 844 },
);
await context.route("**/api/phone-upload**", async (route) => {
  const req = route.request(),
    u = new URL(req.url()),
    q = u.searchParams,
    sid = q.get("sessionId"),
    action = q.get("action");
  if (!sid) return route.fallback();
  await delay(65);
  if (action === "open")
    sessions.set(sid, {
      files: new Map(),
      count: Number(q.get("expectedCount")),
      complete: false,
    });
  const s = sessions.get(sid);
  if (!s) return route.fallback();
  if (action === "prepare") s.count = Number(q.get("expectedCount"));
  if (!action && req.method() === "POST") {
    const form = await new Response(req.postDataBuffer(), {
      headers: { "content-type": req.headers()["content-type"] },
    }).formData();
    const order = Number(form.get("uploadOrder")),
      file = form.get("file");
    const entered = Date.now() - 65;
    const bytes = Buffer.from(await file.arrayBuffer());
    await delay((bytes.length * 8) / 5000);
    assert.equal(file.name, "photo-" + order + ".jpg");
    s.files.set(order, digest(bytes));
    receipts.push({ sid, order, entered, hash: digest(bytes) });
  }
  if (action === "complete") {
    if (failComplete) {
      failComplete = false;
      return route.fulfill({
        status: 400,
        json: { error: "fixture upload failed" },
      });
    }
    if (holdComplete) await new Promise((r) => (releaseComplete = r));
    s.complete = true;
  }
  if (action === "cleanup") {
    if (q.get("reason") === "cancelled") cancellations.push(sid);
    return route.fulfill({ json: { success: true } });
  }
  const ordered = Array.from(s.files.keys())
    .sort((a, b) => a - b)
    .map((order) => ({
      order,
      url: "https://fixture.invalid/" + sid + "/" + order,
    }));
  return route.fulfill({
    json: {
      success: true,
      complete: s.complete,
      status: s.complete
        ? "complete"
        : q.get("prepare") === "1"
          ? "uploading"
          : "open",
      files: s.complete ? ordered : [],
    },
  });
});
await context.route("**/api/generate", async (route) => {
  const data = route.request().postDataJSON();
  generations.push({
    body: data,
    hashes: data.imageUrls.map((s) => {
      const [sid, order] = new URL(s).pathname.slice(1).split("/");
      return sessions.get(sid).files.get(Number(order));
    }),
  });
  return route.fallback();
});
await context.addInitScript(() => {
  const orig = window.createImageBitmap;
  window.createImageBitmap = async function (source, ...args) {
    if (
      source instanceof File &&
      ((window.asapRun?.slow && source.name.includes("primary")) ||
        source.name === "broken.jpg")
    )
      await new Promise((r) => setTimeout(r, 900));
    return orig.call(window, source, ...args);
  };
  const blob = HTMLCanvasElement.prototype.toBlob;
  HTMLCanvasElement.prototype.toBlob = function (cb, ...args) {
    return blob.call(
      this,
      (v) => {
        if (window.asapRun?.start) window.asapRun.encoded.push(Date.now());
        cb(v);
      },
      ...args,
    );
  };
  document.addEventListener(
    "change",
    (e) => {
      if (
        e.target instanceof HTMLInputElement &&
        e.target.type === "file" &&
        window.asapRun
      ) {
        window.asapRun.start = Date.now();
      }
    },
    true,
  );
});
try {
  await page.goto(base + "/app");
  await page
    .locator('[data-draft-items][aria-busy="false"]')
    .waitFor({ state: "attached" });
  const checks = await page.evaluate(
    async (inputs) => {
      const { prepareMobileImage } =
        await import("/src/app/mobile-web/imagePreparation.ts");
      const hashes = [];
      for (const [name, base64] of inputs) {
        const data = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const { file, previewUrl } = await prepareMobileImage(
          new File([data], name, { type: "image/jpeg" }),
        );
        hashes.push(
          Array.from(
            new Uint8Array(
              await crypto.subtle.digest("SHA-256", await file.arrayBuffer()),
            ),
            (c) => c.toString(16).padStart(2, "0"),
          ).join(""),
        );
        URL.revokeObjectURL(previewUrl);
      }
      return hashes;
    },
    files.map((f) => [f.name, f.buffer.toString("base64")]),
  );
  for (const [index, scenario] of cases.entries()) {
    if (
      index > 0 ||
      !(await page.locator("[data-draft-upload-intro]:visible").count())
    ) {
      if (await page.locator('[data-draft-action="back"]:visible').count())
        await click("back");
      await click("new");
    }
    const intro = page.locator("[data-draft-upload-intro]:visible");
    await intro.waitFor();
    if (!baseline) {
      assert.equal(
        await intro
          .getByRole("button", { name: "Choose photos", exact: true })
          .count(),
        1,
      );
      assert.equal(
        await intro
          .getByRole("button", { name: /without generating|and generate/ })
          .count(),
        0,
      );
    }
    await page.evaluate(() => document.fonts.ready);
    if (index === 0) {
      await page.waitForTimeout(500);
      await page.screenshot({
        path: path.join(
          out,
          (baseline ? "before" : "after") +
            "-" +
            (desktop ? "desktop" : "mobile") +
            ".png",
        ),
      });
    }
    receipts = [];
    generations = [];
    cancellations = [];
    holdComplete = scenario === "navigate";
    failComplete = scenario === "transfer-failed";
    releaseComplete = null;
    await page.evaluate(
      ({ baseline, slow }) => {
        const x = (window.asapRun = { start: 0, encoded: [], end: 0, slow });
        const obs = new MutationObserver(() => {
          if (!x.start) return;
          const g = document.querySelector('[data-draft-action="generate"]');
          if (baseline && !x.clicked && g && !g.disabled && g.offsetWidth) {
            x.clicked = true;
            g.click();
          }
          if (
            document
              .querySelector('[data-draft-read="title"]')
              ?.textContent?.startsWith("Dress") &&
            document.querySelector("[data-draft-copy-fields]")?.offsetWidth
          ) {
            x.end = Date.now();
            obs.disconnect();
          }
        });
        obs.observe(document.body, {
          subtree: true,
          attributes: true,
          childList: true,
          characterData: true,
        });
        window.asapObserver?.disconnect();
        window.asapObserver = obs;
      },
      {
        baseline: baseline && scenario !== "local",
        slow: scenario === "slow-first",
      },
    );
    const data =
      scenario === "failed"
        ? [
            files[0],
            {
              name: "broken.jpg",
              mimeType: "image/jpeg",
              buffer: Buffer.from("not an image"),
            },
          ]
        : files;
    if (baseline) {
      await page.locator('[data-draft-input="item"]').setInputFiles(data);
    } else {
      const pickerOpen = page.waitForEvent("filechooser");
      await intro
        .getByRole("button", { name: "Choose photos", exact: true })
        .click();
      await (await pickerOpen).setFiles(data);
      const generate = page.locator('[data-draft-action="generate"]');
      await generate.waitFor({ state: "visible" });
      assert.equal(
        generations.length,
        0,
        "picking photos alone makes no generation",
      );
      if (scenario === "local") {
        await page.locator("[data-draft-item-photos] img").first().waitFor();
        await page.screenshot({
          path: path.join(
            out,
            "selected-" + (desktop ? "desktop" : "mobile") + ".png",
          ),
        });
      }
      if (scenario === "review") {
        for (let j = 0; j < 80 && receipts.length < files.length; j++)
          await delay(25);
        assert.equal(
          receipts.length,
          files.length,
          "the uploads start while the seller reviews",
        );
        assert.equal(generations.length, 0);
      }
      if (scenario !== "local") {
        await generate.evaluate((el) => {
          el.addEventListener(
            "click",
            () => {
              window.asapRun.clickedAt = Date.now();
            },
            { once: true },
          );
        });
        await generate.click();
      }
    }
    if (scenario === "navigate") {
      for (let j = 0; j < 100 && !releaseComplete; j++) await delay(30);
      assert(releaseComplete);
      const manual = page.locator('[data-draft-action="generate"]');
      assert(
        await manual.isDisabled(),
        "ordinary Generate cannot race the already approved picker",
      );
      await manual.dispatchEvent("click");
      await click("back");
      holdComplete = false;
      releaseComplete();
    } else if (scenario === "failed") {
      await page
        .getByText(/could not be prepared|could not be opened/i)
        .first()
        .waitFor();
    }
    if (["failed", "navigate", "local"].includes(scenario)) {
      await delay(650);
      assert.equal(
        generations.length,
        0,
        scenario + " must not submit a generation",
      );
      const count = receipts.length;
      if (scenario === "local") {
        assert.equal(
          count,
          files.length,
          "both photos upload before any Generate click",
        );
        const sessionId = receipts[0].sid;
        await click("back");
        for (let j = 0; j < 50 && !cancellations.includes(sessionId); j++)
          await delay(25);
        assert(
          cancellations.includes(sessionId),
          "leaving cleans up unused uploads",
        );
      }
      rows.push({ scenario, generations: 0, uploads: count });
      continue;
    }
    await page
      .waitForFunction(() => window.asapRun?.end > 0, null, { timeout: 15000 })
      .catch(async (e) => {
        console.error(
          "Fixture state",
          await page.evaluate(() => ({
            run: window.asapRun,
            editor: document
              .querySelector("[data-draft-editor]")
              ?.innerText?.slice(-1000),
            gens: [
              ...document.querySelectorAll("[data-draft-action=generate]"),
            ].map((el) => [el.disabled, el.offsetWidth, el.innerText]),
            title: document.querySelector('[data-draft-read="title"]')
              ?.textContent,
            response: document.querySelector("[role=alert]")?.textContent,
          })),
          { receipts: receipts.length, generations: generations.length },
          stats().errors,
        );
        throw e;
      });
    const t = await page.evaluate(() => window.asapRun);
    assert.equal(generations.length, 1);
    const g = generations[0];
    assert.equal(
      receipts.length,
      scenario === "transfer-failed" ? 2 * data.length : data.length,
      "only the failed background transfer is retried",
    );
    const d = (await snapshot()).drafts.find(
      (d) => d.id === g.body.workspaceItemId,
    );
    assert(d);
    assert.equal(d.operation_state, "succeeded");
    const local = (await snapshot()).photos
      .filter((p) => p.draft_id === d.id)
      .sort((a, b) => a.position - b.position);
    assert.equal(local.length, data.length);
    if (!baseline) {
      assert(
        Math.abs(d.editEvidence.requestedAt - t.clickedAt) < 100,
        "requestedAt starts when the seller clicks Generate",
      );
      for (
        let j = 0;
        j < 125 &&
        !stats().telemetryEvents.some(
          (e) =>
            e.event === "generation_output_visible" &&
            e.context?.generationAttemptId === d.operation_id,
        );
        j++
      )
        await delay(20);
      const visible = stats().telemetryEvents.find(
        (e) =>
          e.event === "generation_output_visible" &&
          e.context?.generationAttemptId === d.operation_id,
      );
      assert(
        visible?.context.elapsedMs >= Math.max(...t.encoded) - t.clickedAt,
        "output-visible latency includes preparation after Generate",
      );
      assert.deepEqual(g.hashes, checks);
      assert.deepEqual(
        JSON.parse(g.body.modelPhotoSourceKey),
        local.map((p) => p.id + ":" + (p.revision || 0)).sort(),
      );
      const localHashes = await page.evaluate(
        async (ids) => {
          const db = await new Promise((r) => {
            const q = indexedDB.open(
              "autolister:drafts:v1:123e4567-e89b-42d3-a456-426614174000",
            );
            q.onsuccess = () => r(q.result);
          });
          const tx = db.transaction("blobs"),
            objects = await Promise.all(
              ids.map(
                (id) =>
                  new Promise((r) => {
                    const q = tx.objectStore("blobs").get(id);
                    q.onsuccess = () => r(q.result);
                  }),
              ),
            );
          db.close();
          return Promise.all(
            objects.map(async (x) =>
              Array.from(
                new Uint8Array(
                  await crypto.subtle.digest(
                    "SHA-256",
                    x.blob instanceof Blob ? await x.blob.arrayBuffer() : x.blob,
                  ),
                ),
                (c) => c.toString(16).padStart(2, "0"),
              ).join(""),
            ),
          );
        },
        local.map((p) => p.id),
      );
      assert.deepEqual(localHashes, checks);
    }
    if (scenario === "slow-first") {
      assert(
        receipts[0].entered < Math.max(...t.encoded),
        "the ready detail JPEG was sent while the cover was decoding",
      );
      assert.equal(receipts[0].order, 1);
      assert(
        t.clickedAt < Math.max(...t.encoded),
        "Generate accepts the tap during photo preparation",
      );
    }
    rows.push({
      scenario,
      elapsed: t.end - t.start,
      firstUpload: Math.min(...receipts.map((v) => v.entered)) - t.start,
      lastPrepared: Math.max(...t.encoded) - t.start,
      outputHashes: g.hashes,
    });
    console.log(scenario, rows.at(-1).elapsed);
  }
  await writeFile(
    path.join(
      out,
      (baseline ? "before" : "after") +
        "-" +
        (desktop ? "desktop" : "mobile") +
        ".json",
    ),
    JSON.stringify(rows, null, 2),
  );
} finally {
  await browser.close();
}
