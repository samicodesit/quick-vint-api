import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { generateListing } from "../generate";
import {
  mobilePhotos,
  mobileRequest,
  mobileLanguage,
  nativeBearer,
  nativePlatform,
  nativeSourceKey,
} from "../../utils/nativeMobile";
import { getMobileOutputLanguage } from "../../src/utils/mobileOutputLanguages";
import { readNativeUpload } from "../phone-upload";

const schema = z
  .strictObject({
    requestId: mobileRequest,
    photos: mobilePhotos.optional(),
    uploadId: mobileRequest.optional(),
    workspaceItemId: mobileRequest.optional(),
    titleLanguageCode: mobileLanguage,
    descriptionLanguageCode: mobileLanguage,
    descriptionLength: z.enum(["short", "long"]),
    useBulletPoints: z.boolean(),
    tone: z
      .enum(["standard", "friendly", "professional", "enthusiastic"])
      .optional(),
    useEmojis: z.boolean().default(false),
    useHashtags: z.boolean().default(false),
    descriptionFooterText: z.string().max(240).optional(),
    modelPhotosEligible: z.boolean().default(false),
    includeBackPhoto: z.boolean().default(false),
    generationMode: z.enum(["manual", "batch"]).default("manual"),
    batchPosition: z.enum(["first", "later"]).optional(),
  })
  .refine(
    (value) =>
      !!value.photos !== !!value.uploadId &&
      (!value.includeBackPhoto || value.modelPhotosEligible),
  );

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const platform = nativePlatform(req, res, ["POST"]);
  if (!platform) return;
  const token = nativeBearer(req);
  if (!token) return res.status(401).json({ code: "invalid_session" });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ code: "invalid_draft" });
  const { requestId, photos, uploadId, ...settings } = parsed.data;
  try {
    const sources = photos || (await readNativeUpload(uploadId!, token));
    if (!sources) return res.status(409).json({ code: "upload_unavailable" });
    req.headers["x-autolister-request-id"] = requestId;
    req.body = {
      ...settings,
      titleLanguageCode: getMobileOutputLanguage(settings.titleLanguageCode)!
        .code,
      descriptionLanguageCode: getMobileOutputLanguage(
        settings.descriptionLanguageCode,
      )!.code,
      ...(settings.modelPhotosEligible
        ? { modelPhotoSourceKey: nativeSourceKey(sources) }
        : {}),
      imageUrls: sources.map((photo) => "data:image/jpeg;base64," + photo),
    };
    return await generateListing(req, res, platform);
  } catch {
    return res.status(503).json({ code: "generation_unavailable" });
  }
}
