import type { VercelRequest, VercelResponse } from "@vercel/node";
import { waitUntil } from "@vercel/functions";
import { z } from "zod";
import {
  isAllowedMobileRedirectOrigin,
  isMobileWebEnabled,
} from "../utils/mobileWeb";
import {
  getFreeTrialIpKey,
  getTrustedTrialIp,
} from "../utils/freeTrialIpQuota";
import {
  guestDigest,
  guestStep,
  guestRecipe,
  runGuestModel,
} from "../utils/guestModels";
import { MODEL_BUCKET } from "../utils/userModelGeneration";
import { supabase } from "../utils/supabaseClient";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), preferences: z.unknown() }).strict(),
  z.object({ action: z.literal("get") }).strict(),
  z.object({ action: z.literal("enable"), enabled: z.boolean() }).strict(),
]);
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  const reject = (status: number) =>
    res.status(status).json({ code: "guest_model_unavailable" });
  if (req.method !== "POST") return reject(405);
  if (
    !isMobileWebEnabled() ||
    process.env.USER_MODELS_ENABLED !== "true" ||
    process.env.LISTING_MODEL_PHOTOS_ENABLED !== "true"
  )
    return reject(404);
  if (
    !isAllowedMobileRedirectOrigin(req.headers.origin) ||
    req.headers.authorization
  )
    return reject(403);
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json")
    return reject(415);
  const digest = guestDigest(req.headers["x-autolister-model"]);
  const parsed = schema.safeParse(req.body);
  if (!digest || !parsed.success) return reject(400);
  const payload = parsed.data;
  let input: Record<string, unknown> = {};
  if (payload.action === "create") {
    const cap = Number(process.env.FIRST_DRAFT_DAILY_CAP);
    if (
      !Number.isInteger(cap) ||
      cap < 1 ||
      cap > 500 ||
      !process.env.VERCEL_APP_OPENAI_API_KEY
    )
      return reject(503);
    const ip = getFreeTrialIpKey(getTrustedTrialIp(req.headers));
    if (!req.headers["x-vercel-forwarded-for"] || !ip || ip === "unavailable")
      return reject(403);
    try {
      input = { ip, cap, recipe: guestRecipe(payload.preferences) };
    } catch {
      return reject(400);
    }
  } else if (payload.action === "enable") input = { enabled: payload.enabled };
  try {
    const row = await guestStep(digest, payload.action, input);
    if (!row) return reject(payload.action === "create" ? 429 : 404);
    if (row.state === "queued") {
      waitUntil(
        runGuestModel(digest, row.operationId).catch(() =>
          console.warn("Guest model creation delayed"),
        ),
      );
    }
    let imageUrl: string | null = null;
    if (row.state === "ready") {
      const { data, error } = await supabase.storage
        .from(MODEL_BUCKET)
        .createSignedUrl(row.key, 600);
      if (error || !data?.signedUrl) return reject(503);
      imageUrl = data.signedUrl;
    }
    return res
      .status(row.state === "queued" || row.state === "running" ? 202 : 200)
      .json({
        listingPhotosAvailable: true,
        enabled: row.state === "ready" && row.enabled,
        model: {
          state: row.state,
          operationId: row.operationId,
          imageUrl,
          canRetry: false,
        },
      });
  } catch {
    return reject(503);
  }
}
