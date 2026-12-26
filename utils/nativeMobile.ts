import { createHash, createHmac } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { supabase } from "./supabaseClient";
import { getFreeTrialIpKey, getTrustedTrialIp } from "./freeTrialIpQuota";
import { isSupportedMobileLanguage } from "../src/utils/mobileOutputLanguages";

export type NativePlatform = "ios" | "android";

// Restrict a private build at the server. No secret in the client. A network
// match controls exposure only. All user and receipt checks still apply.
export function nativeAccessAllowed(req: VercelRequest, configOnly = false) {
  if (process.env.NATIVE_MOBILE_ENABLED !== "true") return false;
  const audience = process.env.NATIVE_MOBILE_AUDIENCE;
  if (audience === undefined)
    return (
      process.env.VERCEL_ENV === "development" ||
      (!process.env.VERCEL_ENV && process.env.NODE_ENV === "test")
    );
  if (audience === "public") return true;
  if (audience !== "internal" && !(configOnly && audience === "preflight"))
    return false;
  const forwarded = req.headers["x-vercel-forwarded-for"];
  if (typeof forwarded !== "string") return false;
  const ip = getTrustedTrialIp({ "x-vercel-forwarded-for": forwarded });
  const networks = process.env.NATIVE_MOBILE_TEST_NETWORKS?.split(",").map(
    (s) => s.trim(),
  );
  if (
    !ip ||
    !networks?.length ||
    networks.some((s) => !/^[0-9a-f]{64}$/.test(s))
  )
    return false;
  return networks.includes(
    createHash("sha256")
      .update("mobile-test:" + ip)
      .digest("hex"),
  );
}

// The client tag selects a wire format only. It never authenticates the
// caller. Guest admission, owner checks and receipt checks stay server-side.
export function nativePlatform(
  req: VercelRequest,
  res: VercelResponse,
  methods: string[],
  rawUpload = false,
  configOnly = false,
): NativePlatform | undefined {
  res.setHeader("Cache-Control", "private, no-store");
  if (!nativeAccessAllowed(req, configOnly)) {
    res.status(404).json({ code: "native_disabled" });
    return;
  }
  if (!methods.includes(req.method || "")) {
    res.setHeader("Allow", methods.join(", "));
    res.status(405).json({ code: "method_not_allowed" });
    return;
  }
  const platform = req.headers["x-autolister-client"];
  if (
    req.headers.origin !== undefined ||
    (platform !== "ios" && platform !== "android")
  ) {
    res.status(403).json({ code: "invalid_client" });
    return;
  }
  if (
    !rawUpload &&
    req.method === "POST" &&
    req.headers["content-type"]?.split(";")[0].trim() !== "application/json"
  ) {
    res.status(415).json({ code: "json_required" });
    return;
  }
  return platform;
}

export function nativeBearer(req: VercelRequest) {
  return req.headers.authorization?.match(/^Bearer\s+(\S+)$/)?.[1];
}

export async function nativeIdentity(req: VercelRequest) {
  const token = nativeBearer(req);
  if (!token) return;
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser(token);
  if (error || !user?.id) return;
  if (
    user.is_anonymous &&
    (user.email || user.phone || user.app_metadata?.native_mobile !== true)
  )
    return;
  return { token, user };
}

export function nativeIp(req: VercelRequest) {
  if (!req.headers["x-vercel-forwarded-for"]) return;
  const key = getFreeTrialIpKey(getTrustedTrialIp(req.headers));
  return key && key !== "unavailable"
    ? createHash("sha256")
        .update("mobile-trial:" + key)
        .digest("hex")
    : undefined;
}

export function nativeTrialCap() {
  const cap = Number(process.env.NATIVE_FIRST_DRAFT_DAILY_CAP);
  return process.env.VERCEL_APP_OPENAI_API_KEY &&
    Number.isInteger(cap) &&
    cap >= 1 &&
    cap <= 500
    ? cap
    : undefined;
}

export function nativeModelEnabled() {
  return (
    process.env.USER_MODELS_ENABLED === "true" &&
    process.env.LISTING_MODEL_PHOTOS_ENABLED === "true"
  );
}

// A guest model is scoped to an authenticated owner. No reusable credential
// or storage URL is accepted from, or exposed to, a second device.
export function nativeModelToken(owner: string) {
  const secret = process.env.FREE_TRIAL_IP_HASH_KEY;
  if (!secret || secret.length < 32) throw Error("model_auth_unavailable");
  return createHmac("sha256", secret)
    .update("autolister:native-model:" + owner)
    .digest("hex");
}

export const mobileRequest = z.uuidv4();
export const mobileLanguage = z
  .string()
  .length(2)
  .refine(isSupportedMobileLanguage);
export const mobileJpeg = z
  .string()
  .min(16)
  .max(3200000)
  .refine(
    (value) =>
      value.length % 4 === 0 &&
      /^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value) &&
      Buffer.from(value, "base64")
        .subarray(-2)
        .equals(Buffer.from([255, 217])),
  );
export const mobilePhotos = z
  .array(mobileJpeg)
  .min(1)
  .max(10)
  .refine(
    (photos) => photos.reduce((sum, value) => sum + value.length, 0) <= 3200000,
  );

export function nativeSourceKey(photos: string[]) {
  return JSON.stringify(
    photos.map((photo) => createHash("sha256").update(photo).digest("hex")),
  );
}
