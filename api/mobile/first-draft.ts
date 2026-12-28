import { createHash } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { getMobileOutputLanguage } from "../../src/utils/mobileOutputLanguages";
import { firstDraftText, firstDraftFormat } from "../../utils/firstDraftText";
import { guestListingPhoto } from "../../utils/guestListingPhoto";
import { guestPose, downloadPose } from "../../utils/guestModels";
import { modelMutate } from "../../utils/userModels";
import {
  nativePlatform,
  nativeIdentity,
  nativeIp,
  nativeTrialCap,
  nativeModelToken,
  nativeModelEnabled,
  mobilePhotos,
  mobileRequest,
  mobileLanguage,
  nativeSourceKey,
} from "../../utils/nativeMobile";
import {
  nativeGuestStep,
  deliverNativeGuest,
} from "../../utils/nativeGuestDraft";

const request = z.union([
  z.strictObject({
    requestId: mobileRequest,
    photos: mobilePhotos,
    language: mobileLanguage,
    preferences: z
      .strictObject({
        titleLanguage: mobileLanguage,
        descriptionLength: z.enum(["short", "long"]),
        useBulletPoints: z.boolean(),
        useEmojis: z.boolean(),
        useHashtags: z.boolean(),
      })
      .optional(),
  }),
  z.strictObject({
    action: z.literal("front"),
    requestId: mobileRequest,
    photos: mobilePhotos,
    usePersonal: z.boolean().default(false),
  }),
]);

// A purchase may have already claimed the model. In that case resolve it
// directly from the authenticated owner's settings, never from a client URL.
async function personalPose(owner: string) {
  const guest = await guestPose(nativeModelToken(owner));
  if (guest) return guest;
  const account = await modelMutate(owner, "get");
  if (
    account?.enabled &&
    account.model?.state === "ready" &&
    account.model.object_key
  )
    return downloadPose(account.model.object_key);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!nativePlatform(req, res, ["POST"])) return;
  const parsed = request.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ code: "invalid_draft" });
  try {
    const identity = await nativeIdentity(req);
    if (!identity) return res.status(401).json({ code: "invalid_session" });
    const owner = identity.user.id;
    const { requestId, photos } = parsed.data;
    const sourceHash = createHash("sha256")
      .update(nativeSourceKey(photos))
      .digest("hex");
    if ("action" in parsed.data) {
      if (!nativeModelEnabled())
        return res.status(404).json({ code: "photos_disabled" });
      const pose = parsed.data.usePersonal
        ? await personalPose(owner)
        : undefined;
      if (parsed.data.usePersonal && !pose)
        return res.status(409).json({ code: "model_not_ready" });
      const job = await nativeGuestStep(owner, requestId, "start_front", {
        sourceHash,
      });
      if (job.state !== "reserved") return deliverNativeGuest(res, job, true);
      if (!job.receipt) throw Error("missing_receipt");
      const front = await guestListingPhoto(job.receipt, photos, pose).catch(
        () => undefined,
      );
      const result = await nativeGuestStep(owner, requestId, "finish_front", {
        sourceHash,
        receipt: job.receipt,
        front,
      });
      return deliverNativeGuest(res, result, true);
    }
    if (!identity.user.is_anonymous)
      return res.status(403).json({ code: "use_account_generation" });
    const ip = nativeIp(req);
    const cap = nativeTrialCap();
    const apiKey = process.env.VERCEL_APP_OPENAI_API_KEY;
    if (!ip || !cap || !apiKey)
      return res.status(503).json({ code: "trial_unavailable" });
    const language = getMobileOutputLanguage(parsed.data.language)!;
    const prefs = parsed.data.preferences;
    const titleLanguage = prefs
      ? getMobileOutputLanguage(prefs.titleLanguage)!
      : language;
    const format = firstDraftFormat(language, titleLanguage, prefs);
    const requestHash = createHash("sha256")
      .update(JSON.stringify([sourceHash, format]))
      .digest("hex");
    const job = await nativeGuestStep(owner, requestId, "reserve", {
      ip,
      cap,
      sourceHash,
      requestHash,
    });
    if (job.state !== "reserved") return deliverNativeGuest(res, job);
    const { receipt } = job;
    if (!receipt) throw Error("missing_receipt");
    let result;
    try {
      result = await firstDraftText(
        apiKey,
        photos,
        format,
        prefs?.descriptionLength,
      );
    } catch {
      await nativeGuestStep(owner, requestId, "fail", { receipt });
      return res.status(503).json({ code: "generation_failed" });
    }
    // An ambiguous commit must be recovered by operation ID. Never release or
    // repeat a charge because the response to a successful write was lost.
    return deliverNativeGuest(
      res,
      await nativeGuestStep(owner, requestId, "complete", { receipt, result }),
    );
  } catch {
    return res.status(503).json({ code: "generation_unavailable" });
  }
}
