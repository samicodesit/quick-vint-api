import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const imported = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browsers = imported.default || imported;
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const temporary = await mkdtemp(join(tmpdir(), "autolister-photo-transfer-"));
const engines = (
  process.env.PHOTO_TRANSFER_BROWSERS || "chromium,webkit"
).split(",");
const counts = (process.env.PHOTO_TRANSFER_COUNTS || "2,10")
  .split(",")
  .map(Number);
const rounds = Number(process.env.PHOTO_TRANSFER_ROUNDS || 3);
assert.ok(counts.every((count) => count >= 1 && count <= 10));
assert.ok(rounds >= 1 && rounds <= 10);
await build({
  stdin: {
    contents: `
      export {prepareMobileImage} from "./src/app/mobile-web/imagePreparation";
      export {addPendingPhotos,beginPhotoFirstSignIn,setPhotoFirstAuth,claimPhotoFirstSignIn,importPhotoFirstDraft,pendingPhotoFirst} from "./src/app/mobile-web/photoFirstStorage";
      export {LocalDraftStore} from "./src/app/mobile-web/localDraftStore";
      export {DEFAULT_DRAFT_SETTINGS} from "./src/app/mobile-web/draftContracts";
      export {createMobileUploadSession,uploadPreparedPhotos} from "./src/app/mobile-web/uploadClient";
    `,
    resolveDir: root,
    loader: "ts",
  },
  bundle: true,
  format: "iife",
  globalName: "transfer",
  outfile: join(temporary, "bundle.js"),
});

const receipts = [];
const sessions = new Map();
let origin;
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, origin);
    if (url.pathname === "/") {
      response.setHeader("content-type", "text/html");
      response.end(
        '<input id="photos" type="file" multiple><script src="/bundle.js"></script>',
      );
      return;
    }
    if (url.pathname === "/bundle.js") {
      response.setHeader("content-type", "application/javascript");
      response.end(await readFile(join(temporary, "bundle.js")));
      return;
    }
    if (url.pathname !== "/api/phone-upload") {
      response.writeHead(404);
      response.end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const sessionId = url.searchParams.get("sessionId");
    const action = url.searchParams.get("action") || "send";
    if (action === "open")
      sessions.set(sessionId, Number(url.searchParams.get("expectedCount")));
    if (action === "send") {
      const boundary =
        request.headers["content-type"].match(/boundary=(.+)$/)[1];
      const header = body.indexOf('name="file"');
      assert.ok(header >= 0);
      const start = body.indexOf("\r\n\r\n", header) + 4;
      const end = body.indexOf("\r\n--" + boundary, start);
      assert.ok(end > start);
      const bytes = body.subarray(start, end);
      const order = Number(
        body.toString("latin1").match(/name="uploadOrder"\r\n\r\n(\d+)/)[1],
      );
      receipts.push({
        order,
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      });
    }
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        success: true,
        status: action === "complete" ? "complete" : "uploading",
        files:
          action === "complete"
            ? Array.from({ length: sessions.get(sessionId) }, (_, order) => ({
                order,
                url: origin + "/photo/" + order,
              }))
            : [],
      }),
    );
  } catch (error) {
    if (!request.destroyed) {
      response.writeHead(500);
      response.end(String(error));
    }
  }
});

const results = [];
try {
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  origin = "http://127.0.0.1:" + server.address().port;
  for (const engine of engines) {
    assert.ok(["chromium", "webkit"].includes(engine));
    for (const count of counts)
      for (let round = 1; round <= rounds; round++) {
        // Normal WebKit storage is required. Its Linux private mode rejects IDB blobs.
        const context = await browsers[engine].launchPersistentContext(
          join(temporary, `${engine}-${count}-${round}`),
          {
            headless: true,
            viewport: { width: 390, height: 844 },
            ...(engine === "chromium" && process.env.CHROMIUM_PATH
              ? { executablePath: process.env.CHROMIUM_PATH }
              : {}),
          },
        );
        try {
          receipts.length = 0;
          const page = await context.newPage();
          await page.goto(origin);
          await page
            .locator("#photos")
            .setInputFiles(
              Array.from({ length: count }, (_, index) =>
                join(
                  root,
                  "docs/qa/browser-drafts",
                  index % 2 ? "sample-detail.png" : "sample-front.png",
                ),
              ),
            );
          const selected = await page.evaluate(async () => {
            const photos = [];
            const expected = [];
            const hex = (bytes) =>
              Array.from(new Uint8Array(bytes), (v) =>
                v.toString(16).padStart(2, "0"),
              ).join("");
            for (const original of document.querySelector("#photos").files) {
              const prepared = await transfer.prepareMobileImage(original);
              URL.revokeObjectURL(prepared.previewUrl);
              const blob = prepared.file;
              photos.push({ id: crypto.randomUUID(), blob });
            }
            const started = performance.now();
            const item = await transfer.addPendingPhotos(photos);
            const saveMs = performance.now() - started;
            // Verify with separate encodings. Reading the stored Blob beforehand
            // can itself materialize its bytes and hide the WebKit failure.
            for (const original of document.querySelector("#photos").files) {
              const check = await transfer.prepareMobileImage(original);
              URL.revokeObjectURL(check.previewUrl);
              expected.push({
                bytes: check.file.size,
                sha256: hex(
                  await crypto.subtle.digest(
                    "SHA-256",
                    await check.file.arrayBuffer(),
                  ),
                ),
              });
            }
            return { id: item.id, expected, saveMs };
          });
          await page.reload();
          let interruptedCopyRolledBack = false;
          if (process.env.PHOTO_TRANSFER_INTERRUPT === "1") {
            await page.evaluate((id) => {
              const read = Blob.prototype.arrayBuffer;
              window.copyTicks = 0;
              setInterval(() => window.copyTicks++, 25);
              Blob.prototype.arrayBuffer = async function () {
                const bytes = await read.call(this);
                window.copyReadStarted = true;
                await new Promise((done) => setTimeout(done, 400));
                return bytes;
              };
              void transfer.beginPhotoFirstSignIn(id).catch(() => {});
            }, selected.id);
            await page.waitForFunction(
              () => window.copyReadStarted && window.copyTicks >= 3,
            );
            await page.reload();
            const pending = await page.evaluate(() =>
              transfer.pendingPhotoFirst(),
            );
            assert.equal(pending.armed, undefined);
            assert.equal(pending.photos.length, count);
            interruptedCopyRolledBack = true;
          }
          const metadataMs = await page.evaluate(async (id) => {
            const started = performance.now();
            await transfer.beginPhotoFirstSignIn(id);
            return performance.now() - started;
          }, selected.id);
          await page.reload();
          await page.evaluate(() =>
            transfer.setPhotoFirstAuth("email", "fixture@example.test"),
          );
          await page.reload();
          const imported = await page.evaluate(async () => {
            const owner = "123e4567-e89b-42d3-a456-426614174000";
            if (location.hostname !== "127.0.0.1")
              throw new Error("Local fixture only");
            await transfer.claimPhotoFirstSignIn(
              { id: owner, email: "fixture@example.test" },
              "email",
            );
            const started = performance.now();
            const item = await transfer.importPhotoFirstDraft(
              owner,
              transfer.DEFAULT_DRAFT_SETTINGS,
            );
            return {
              id: item.draftId,
              importMs: performance.now() - started,
              pendingPhotos: (await transfer.pendingPhotoFirst()).photos.length,
            };
          });
          assert.equal(imported.pendingPhotos, 0);
          await page.reload();
          const result = await page.evaluate(async (draftId) => {
            const owner = "123e4567-e89b-42d3-a456-426614174000";
            const store = new transfer.LocalDraftStore(owner);
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 6000);
            try {
              const draft = await store.action("detail", { draftId });
              const blobs = await store.photoFiles(
                draft.photos.map((photo) => photo.id),
              );
              const files = blobs.map(
                (blob, index) =>
                  new File([blob], `photo-${index}.jpg`, {
                    type: "image/jpeg",
                  }),
              );
              const session = transfer.createMobileUploadSession(
                "controlled-local-fixture",
              );
              const urls = await transfer.uploadPreparedPhotos(
                session,
                files,
                controller.signal,
              );
              return { ok: true, uploads: urls.length };
            } catch (error) {
              return { ok: false, code: error.code, message: error.message };
            } finally {
              clearTimeout(timeout);
              store.dispose();
            }
          }, imported.id);
          const stored = receipts.slice().sort((a, b) => a.order - b.order);
          const passed =
            result.ok &&
            result.uploads === count &&
            stored.length === count &&
            stored.every(
              (photo, index) =>
                photo.bytes === selected.expected[index].bytes &&
                photo.sha256 === selected.expected[index].sha256,
            );
          const row = {
            engine,
            count,
            round,
            passed,
            result,
            actualMultipartUploads: stored.length,
            saveMs: selected.saveMs,
            metadataMs,
            importMs: imported.importMs,
            interruptedCopyRolledBack,
          };
          results.push(row);
          console.log(JSON.stringify(row));
        } finally {
          await context.close();
        }
      }
  }
  if (process.env.PHOTO_TRANSFER_OUTPUT)
    await writeFile(
      process.env.PHOTO_TRANSFER_OUTPUT,
      JSON.stringify(
        {
          results,
          real: "Selected images, actual preparation, repeated reloads, temporary auth metadata/ownership, draft import, source clearing and destination multipart byte hashes.",
          controlled:
            "Loopback upload contract and verified fixture identity only. No auth provider, generation, production telemetry or marketplace.",
          untested:
            "Native iOS customer device and historical failed photo identity.",
        },
        null,
        2,
      ),
    );
  assert.ok(
    results.length && results.every((row) => row.passed),
    "Prepared photo bytes must survive sign-in metadata updates and transfer into a draft",
  );
} finally {
  await new Promise((done) => server.close(done));
  const target = await realpath(temporary);
  assert.equal(dirname(target), await realpath(tmpdir()));
  assert.ok(basename(target).startsWith("autolister-photo-transfer-"));
  await rm(target, { recursive: true, force: true });
}
