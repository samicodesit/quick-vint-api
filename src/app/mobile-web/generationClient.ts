import {
  readListingTextVariants,
  type ListingTextVariants,
} from "../../../utils/listingTextVariants";
import { fetchMobileJson } from "./api.js";
import type { DescriptionLength } from "./formatting.js";
import { getWebAnalyticsContext } from "../../scripts/webAnalyticsContext";

export type BatchPosition = "first" | "later";

export interface MobileGenerationInput {
  imageUrls: string[];
  modelPhotoSourceKey?: string;
  marketplace?: "shopify";
  workspaceItemId?: string;
  includeBackPhoto?: boolean;
  modelPhotosEligible?: boolean;
  titleLanguageCode: string;
  descriptionLanguageCode: string;
  descriptionLength: DescriptionLength;
  useBulletPoints: boolean;
  tone?: "standard" | "friendly" | "professional" | "enthusiastic";
  useEmojis?: boolean;
  useHashtags?: boolean;
  descriptionFooterText?: string;
  generationMode?: "manual" | "batch";
  batchPosition?: BatchPosition;
  expectedUserId?: string;
  requestId?: string;
  signal?: AbortSignal;
}

export interface MobileGenerationResult extends ListingTextVariants {
  modelPhotos?: { jobId: string; status: string };
  title: string;
  description: string;
  measurementAdvice?: unknown;
  offers?: unknown;
}

export interface MobileUsage {
  hasCompletedDraft?: boolean;
  allowModelAfterTrial?: boolean;
  blockedReason?: string | null;
  nextTier?: string | null;
  plan?: {
    tier?: string;
    status?: string;
    isPaid?: boolean;
  };
  limits?: Record<string, unknown>;
  remaining?: Record<string, unknown>;
  resetsAt?: Record<string, unknown>;
  canGenerate?: boolean;
  paywallCoffeeExperimentEligible?: true;
  pricing?: Record<string, unknown>;
  [key: string]: unknown;
}

function createRequestId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID();
  if (cryptoApi?.getRandomValues) {
    const bytes = new Uint8Array(16);
    cryptoApi.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
    return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`;
  }
  throw new Error("generation_request_id_unavailable");
}

export function createMobileGenerationRequestId(): string {
  return createRequestId();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseGenerationResponse(value: unknown): MobileGenerationResult {
  if (!isRecord(value)) throw new Error("generation_invalid_response");
  if (typeof value.title !== "string" || !value.title.trim())
    throw new Error("generation_invalid_response");
  if (typeof value.description !== "string" || !value.description.trim())
    throw new Error("generation_invalid_response");
  return {
    title: value.title,
    description: value.description,
    ...readListingTextVariants(value),
    ...(isRecord(value.modelPhotos) &&
    typeof value.modelPhotos.jobId === "string" &&
    /^[0-9a-f-]{36}$/i.test(value.modelPhotos.jobId) &&
    typeof value.modelPhotos.status === "string"
      ? {
          modelPhotos: {
            jobId: value.modelPhotos.jobId,
            status: value.modelPhotos.status,
          },
        }
      : {}),
    ...(Object.prototype.hasOwnProperty.call(value, "measurementAdvice")
      ? { measurementAdvice: value.measurementAdvice }
      : {}),
    ...(Object.prototype.hasOwnProperty.call(value, "offers")
      ? { offers: value.offers }
      : {}),
  };
}

export async function loadUsage(
  expectedUserId?: string,
  signal?: AbortSignal,
): Promise<MobileUsage> {
  return fetchMobileJson<MobileUsage>(
    "/api/user/usage",
    { method: "GET", ...(signal ? { signal } : {}) },
    { retryOn401: true, ...(expectedUserId ? { expectedUserId } : {}) },
  );
}

export async function generateListing(
  input: MobileGenerationInput,
  onDispatch?: () => void,
): Promise<MobileGenerationResult> {
  const requestId = input.requestId?.trim() || createRequestId();
  const body = {
    analyticsClientId: getWebAnalyticsContext().analyticsClientId,
    imageUrls: input.imageUrls,
    ...(input.marketplace ? { marketplace: input.marketplace } : {}),
    ...(input.workspaceItemId
      ? { workspaceItemId: input.workspaceItemId }
      : {}),
    ...(input.includeBackPhoto ? { includeBackPhoto: true } : {}),
    ...(input.modelPhotosEligible === false
      ? { modelPhotosEligible: false }
      : {}),
    ...(input.modelPhotoSourceKey
      ? { modelPhotoSourceKey: input.modelPhotoSourceKey }
      : {}),
    titleLanguageCode: input.titleLanguageCode,
    descriptionLanguageCode: input.descriptionLanguageCode,
    descriptionLength: input.descriptionLength,
    useBulletPoints: input.useBulletPoints,
    generationMode: input.generationMode || "manual",
    ...(input.generationMode === "batch" && input.batchPosition
      ? { batchPosition: input.batchPosition }
      : {}),
    ...(input.tone !== undefined ? { tone: input.tone } : {}),
    ...(input.useEmojis !== undefined ? { useEmojis: input.useEmojis } : {}),
    ...(input.useHashtags !== undefined
      ? { useHashtags: input.useHashtags }
      : {}),
    ...(input.descriptionFooterText !== undefined
      ? { descriptionFooterText: input.descriptionFooterText }
      : {}),
  };

  const response = await fetchMobileJson<unknown>(
    "/api/generate",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Autolister-Client": "mobile_web",
        "X-Autolister-Request-Id": requestId,
      },
      body: JSON.stringify(body),
      signal: input.signal,
    },
    {
      retryOn401: true,
      ...(onDispatch ? { onDispatch } : {}),
      ...(input.expectedUserId ? { expectedUserId: input.expectedUserId } : {}),
    },
  );

  return parseGenerationResponse(response);
}
