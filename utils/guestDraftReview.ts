import sharp from "sharp";
import { ApiLogger } from "./apiLogger";
import { INPUT_REVIEW_MS, saveGuestReviewImage } from "./inputPhotoReview";
import { outputEditEvidence } from "./outputEditEvidence";

const IMAGE_LIMIT = 48 * 1024;
const REVIEW_SIZES = [
  { edge: 960, quality: 78 },
  { edge: 768, quality: 68 },
  { edge: 512, quality: 58 },
];

async function reviewImage(photo: string) {
  const image = sharp(Buffer.from(photo, "base64"), {
    limitInputPixels: 40_000_000,
  }).rotate();
  for (const { edge, quality } of REVIEW_SIZES) {
    const bytes = await image
      .clone()
      .resize(edge, edge, { fit: "inside", withoutEnlargement: true })
      .webp({ quality })
      .toBuffer();
    if (bytes.length <= IMAGE_LIMIT) return bytes;
  }
}

export async function recordGuestDraftReview(input: {
  reviewId: string;
  trialId: string;
  source: "web" | "extension";
  committedAt: number;
  photos: string[];
  front?: string;
  modelPhotoRequested: boolean;
  titleLanguage: string;
  descriptionLanguage: string;
  title: string;
  description: string;
}) {
  const deadline = input.committedAt + INPUT_REVIEW_MS;
  const photos = input.front ? [...input.photos, input.front] : input.photos;
  const images = [];
  for (const [index, photo] of photos.entries()) {
    try {
      const bytes = await reviewImage(photo);
      if (bytes)
        images.push(
          await saveGuestReviewImage(input.reviewId, deadline, index, bytes),
        );
    } catch {
      // Partial evidence is still useful. Never retry the draft or log image bytes.
    }
  }
  const {
    generatedTitle,
    generatedDescription,
    textRedacted,
    textTruncatedFields,
  } = outputEditEvidence(
    { generatedTitle: input.title, generatedDescription: input.description },
    {},
  );
  await ApiLogger.logRequest({
    endpoint: "/api/first-draft",
    requestMethod: "POST",
    responseStatus: 200,
    fullRequestBody: {
      // The existing review compaction expires this body after 24 hours.
      analyticsOnly: true,
      source: input.source,
      trialId: input.trialId,
      committedAt: new Date(input.committedAt).toISOString(),
      titleLanguage: input.titleLanguage,
      descriptionLanguage: input.descriptionLanguage,
      generatedTitle,
      generatedDescription,
      textRedacted,
      textTruncatedFields,
      imageCount: input.photos.length,
      modelPhotoRequested: input.modelPhotoRequested,
      modelPhotoProduced: Boolean(input.front),
      inputPhotoReview: {
        v: 1,
        expiresAt: new Date(deadline).toISOString(),
        images,
      },
    },
  });
}

export async function recordFailedGuestDraftReview(input: {
  reviewId: string;
  trialId: string;
  source: "web" | "extension";
  startedAt: number;
  photos: string[];
  failure: { stage: string; reason: string; requestId?: string };
  transportStatus: 200 | 503;
}) {
  const deadline = input.startedAt + INPUT_REVIEW_MS;
  const saved = await Promise.allSettled(
    input.photos.map((photo, index) =>
      saveGuestReviewImage(
        input.reviewId,
        deadline,
        index,
        Buffer.from(photo, "base64"),
        "jpeg",
      ),
    ),
  );
  const images = saved.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  const { stage, reason, requestId } = input.failure;
  await ApiLogger.logRequest({
    endpoint: "/api/first-draft",
    requestMethod: "POST",
    responseStatus: 503,
    fullRequestBody: {
      analyticsOnly: true,
      source: input.source,
      trialId: input.trialId,
      startedAt: new Date(input.startedAt).toISOString(),
      transportStatus: input.transportStatus,
      failure: { stage, reason, requestId },
      imageCount: input.photos.length,
      inputPhotoReview: {
        v: 1,
        kind: "guest-failure",
        reviewId: input.reviewId,
        expiresAt: new Date(deadline).toISOString(),
        images,
      },
    },
  });
}
