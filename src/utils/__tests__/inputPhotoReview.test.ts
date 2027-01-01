import { createHash } from "node:crypto";
import sharp from "sharp";
import { beforeEach, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({
  list: vi.fn(),
  move: vi.fn(),
  remove: vi.fn(),
  createSignedUrl: vi.fn(),
  upload: vi.fn(),
  download: vi.fn(),
  log: vi.fn(),
}));
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: { storage: { from: () => storage } },
}));
vi.mock("../../../utils/apiLogger", () => ({
  ApiLogger: { logRequest: storage.log },
}));
const session = "00000000-0000-4000-8000-000000000001";
const path = `${session}/000000-upload.jpg`;
const now = Date.parse("2026-11-02T20:00:00Z");
beforeEach(() => {
  vi.resetAllMocks();
  process.env.VERCEL_APP_SUPABASE_URL = "https://project.supabase.co";
  storage.move.mockResolvedValue({ error: null });
  storage.remove.mockResolvedValue({ error: null });
  storage.upload.mockResolvedValue({ error: null });
  storage.createSignedUrl.mockResolvedValue({
    data: { signedUrl: "private-signed-url" },
    error: null,
  });
});

it("keeps bounded guest previews and text under the same private review deadline", async () => {
  const { recordGuestDraftReview } =
    await import("../../../utils/guestDraftReview.js");
  const {
    cleanupReviewFolder,
    signInputPhotoReview,
    publicUploadSessionAllowed,
  } = await import("../../../utils/inputPhotoReview.js");
  const photo = await sharp({
    create: { width: 1400, height: 1000, channels: 3, background: "#395d50" },
  })
    .jpeg()
    .toBuffer();
  await recordGuestDraftReview({
    reviewId: session,
    trialId: "00000000-0000-4000-8000-000000000002",
    source: "web",
    committedAt: now,
    photos: [photo.toString("base64"), "invalid-photo"],
    front: photo.toString("base64"),
    modelPhotoRequested: true,
    titleLanguage: "en",
    descriptionLanguage: "en",
    title: "Green coat",
    description: "Seller contact example@example.test",
  });
  expect(storage.log).toHaveBeenCalledTimes(1);
  expect(storage.upload).toHaveBeenCalledTimes(2);
  const [[originalPath, preview, options], [frontPath]] =
    storage.upload.mock.calls;
  expect(options).toEqual({ contentType: "image/webp", upsert: false });
  expect(preview.length).toBeLessThanOrEqual(48 * 1024);
  expect(await sharp(preview).metadata()).toMatchObject({
    width: 960,
    format: "webp",
  });
  const expires = now + 86400000;
  const [folder, filename] = originalPath.split("/");
  expect(publicUploadSessionAllowed(folder)).toBe(false);
  expect(frontPath).toMatch(/-2\.webp$/);
  const logged = storage.log.mock.calls[0][0];
  const review = logged.fullRequestBody.inputPhotoReview;
  expect(logged).toMatchObject({
    endpoint: "/api/first-draft",
    fullRequestBody: {
      analyticsOnly: true,
      generatedTitle: "Green coat",
      generatedDescription: "Seller contact [email]",
      imageCount: 2,
      modelPhotoProduced: true,
      inputPhotoReview: {
        expiresAt: new Date(expires).toISOString(),
        images: [
          {
            index: 0,
            path: originalPath,
            sha256: createHash("sha256").update(preview).digest("hex"),
          },
          { index: 2, path: frontPath },
        ],
      },
    },
  });
  expect(JSON.stringify(logged)).not.toContain(photo.toString("base64"));
  review.images.push({ ...review.images[0], path: `${folder}/../${filename}` });
  const log = {
    endpoint: logged.endpoint,
    created_at: new Date(now).toISOString(),
    full_request_body: logged.fullRequestBody,
  };
  expect(await signInputPhotoReview(log, expires - 20_000)).toHaveLength(2);
  expect(storage.createSignedUrl).toHaveBeenCalledWith(originalPath, 20);
  expect(storage.createSignedUrl).toHaveBeenCalledTimes(2);
  expect(await signInputPhotoReview(log, expires)).toEqual([]);
  expect(storage.createSignedUrl).toHaveBeenCalledTimes(2);
  storage.list.mockResolvedValue({ data: [{ name: filename }], error: null });
  expect(await cleanupReviewFolder(folder, expires - 1)).toBe(0);
  expect(await cleanupReviewFolder(folder, expires)).toBe(1);
  expect(storage.remove).toHaveBeenCalledWith([originalPath]);
});

it("records the exact model input hash, strips tokens, and refuses external or inline retention", async () => {
  const { buildInputPhotoReview } =
    await import("../../../utils/inputPhotoReview.js");
  const result = buildInputPhotoReview(
    [
      `https://project.supabase.co/storage/v1/object/sign/temp-uploads/${path}?token=secret`,
      `https://other.supabase.co/storage/v1/object/sign/temp-uploads/${path}`,
      "data:image/jpeg;base64,YQ==",
    ],
    [
      "data:image/jpeg;base64,cGhvdG8=",
      "data:image/jpeg;base64,Yg==",
      "data:image/jpeg;base64,YQ==",
    ],
    now,
  );
  expect(result).toEqual({
    v: 1,
    expiresAt: new Date(now + 86400000).toISOString(),
    images: [
      {
        index: 0,
        path,
        sha256: createHash("sha256").update("photo").digest("hex"),
      },
    ],
  });
  expect(JSON.stringify(result)).not.toMatch(/secret|base64|other/);
});

it("archives failed guest JPEGs byte for byte and rejects expired or mismatched objects", async () => {
  const { recordFailedGuestDraftReview } =
    await import("../../../utils/guestDraftReview.js");
  const { readFailedGuestReviewImages, cleanupReviewFolder } =
    await import("../../../utils/inputPhotoReview.js");
  const photo = await sharp({
    create: { width: 1400, height: 1000, channels: 3, background: "#395d50" },
  })
    .jpeg()
    .toBuffer();
  const encoded = photo.toString("base64");
  await recordFailedGuestDraftReview({
    reviewId: session,
    trialId: session,
    source: "extension",
    startedAt: now,
    photos: [encoded],
    failure: { stage: "text", reason: "empty_listing", requestId: "req_blank" },
    transportStatus: 200,
  });
  const [[storedPath, storedBytes, options]] = storage.upload.mock.calls;
  expect(storedPath).toMatch(/-0\.jpeg$/);
  expect(storedBytes).toEqual(photo);
  expect(options).toMatchObject({ contentType: "image/jpeg", upsert: false });
  const [logged] = storage.log.mock.calls[0];
  expect(logged.responseStatus).toBe(503);
  expect(logged.fullRequestBody.transportStatus).toBe(200);
  expect(JSON.stringify(logged)).not.toContain(encoded);

  const log = {
    endpoint: logged.endpoint,
    response_status: logged.responseStatus,
    created_at: new Date(now + 1000).toISOString(),
    full_request_body: logged.fullRequestBody,
  };
  storage.download.mockResolvedValue({ data: new Blob([photo]), error: null });
  const expires = now + 86400000;
  expect(await readFailedGuestReviewImages(log, expires - 1)).toEqual([
    { index: 0, dataUrl: "data:image/jpeg;base64," + encoded },
  ]);
  expect(storage.download).toHaveBeenCalledWith(storedPath);
  expect(storage.createSignedUrl).not.toHaveBeenCalled();

  storage.download.mockResolvedValue({
    data: new Blob(["different"]),
    error: null,
  });
  expect(await readFailedGuestReviewImages(log, expires - 1)).toEqual([]);
  storage.download.mockClear();
  expect(await readFailedGuestReviewImages(log, expires)).toEqual([]);
  expect(storage.download).not.toHaveBeenCalled();

  const [folder, filename] = storedPath.split("/");
  storage.list.mockResolvedValue({ data: [{ name: filename }], error: null });
  expect(await cleanupReviewFolder(folder, expires - 1)).toBe(0);
  expect(await cleanupReviewFolder(folder, expires)).toBe(1);
  expect(storage.remove).toHaveBeenCalledWith([storedPath]);
});

it("moves existing objects without copying bytes and keeps the original upload deadline", async () => {
  const { retireUploadFiles } =
    await import("../../../utils/inputPhotoReview.js");
  const created = new Date(now - 3600000).toISOString();
  await retireUploadFiles(
    session,
    [
      { name: "000000-upload.jpg", created_at: created },
      { name: "_session.json", created_at: created },
    ],
    now,
  );
  expect(storage.move).toHaveBeenCalledWith(
    path,
    `_review-${session}/${now + 23 * 3600000}-000000-upload.jpg`,
  );
  expect(storage.remove).toHaveBeenCalledWith([`${session}/_session.json`]);
});

it("does not delete originals after a failed archive move", async () => {
  const { retireUploadFiles } =
    await import("../../../utils/inputPhotoReview.js");
  storage.move.mockResolvedValue({ error: { message: "unavailable" } });
  await expect(
    retireUploadFiles(
      session,
      [{ name: "000000-upload.jpg", created_at: new Date(now).toISOString() }],
      now,
    ),
  ).rejects.toThrow();
  expect(storage.remove).not.toHaveBeenCalled();
});

it("deletes expired originals instead of restarting retention", async () => {
  const { retireUploadFiles } =
    await import("../../../utils/inputPhotoReview.js");
  await retireUploadFiles(
    session,
    [
      {
        name: "000000-upload.jpg",
        created_at: new Date(now - 86400000).toISOString(),
      },
    ],
    now,
  );
  expect(storage.move).not.toHaveBeenCalled();
  expect(storage.remove).toHaveBeenCalledWith([path]);
});

it("clamps admin URLs to the upload deadline and never signs expired evidence", async () => {
  const { signInputPhotoReview } =
    await import("../../../utils/inputPhotoReview.js");
  storage.list.mockImplementation(async (prefix: string) => ({
    data: prefix.startsWith("_review-")
      ? [{ name: `${now + 45000}-000000-upload.jpg` }]
      : [],
    error: null,
  }));
  const log = {
    created_at: new Date(now - 3600000).toISOString(),
    full_request_body: {
      inputPhotoReview: {
        v: 1,
        expiresAt: new Date(now + 86400000).toISOString(),
        images: [{ index: 0, path, sha256: "a".repeat(64) }],
      },
    },
  };
  const result = await signInputPhotoReview(log, now);
  expect(result[0]).toMatchObject({
    sha256: "a".repeat(64),
    expiresAt: new Date(now + 45000).toISOString(),
    signedUrl: "private-signed-url",
  });
  expect(storage.createSignedUrl).toHaveBeenCalledWith(
    `_review-${session}/${now + 45000}-000000-upload.jpg`,
    45,
  );
  storage.createSignedUrl.mockClear();
  expect(await signInputPhotoReview(log, now + 86400000)).toEqual([]);
  expect(storage.createSignedUrl).not.toHaveBeenCalled();
});
