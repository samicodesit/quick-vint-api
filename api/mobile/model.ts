import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { getDirectUser } from "../../utils/directUser";
import { guestDigest, guestStep } from "../../utils/guestModels";
import {
  nativeBearer,
  nativePlatform,
  nativeModelToken,
  nativeIdentity,
  mobilePhotos,
  nativeSourceKey,
} from "../../utils/nativeMobile";
import { handleGuestModel } from "../guest-model";
import { handleUserModel } from "../user/model";
import { handleListingPhotos } from "../listing-model-photos";

const setup = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("get") }),
  z.strictObject({ action: z.literal("create"), preferences: z.unknown() }),
  z.strictObject({ action: z.literal("enable"), enabled: z.boolean() }),
  z.strictObject({ action: z.literal("retry") }),
]);

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!nativePlatform(req, res, ["GET", "POST"])) return;
  const token = nativeBearer(req);
  if (!token) return res.status(401).json({ code: "invalid_session" });
  try {
    if (req.method === "GET" || req.body?.id !== undefined) {
      if (
        req.method === "POST" &&
        ![
          "resume",
          "retry",
          "attached",
          "cancel",
          "attachment_failed",
        ].includes(req.body?.action)
      )
        return res.status(400).json({ code: "invalid_action" });
      return await handleListingPhotos(req, res, true);
    }
    if (req.body?.action === "photo") {
      const input = z
        .strictObject({ action: z.literal("photo"), photos: mobilePhotos })
        .safeParse(req.body);
      if (!input.success)
        return res.status(400).json({ code: "invalid_photo_sources" });
      req.body = {
        action: "create",
        sources: input.data.photos.map((v) => "data:image/jpeg;base64," + v),
        sourceKey: nativeSourceKey(input.data.photos),
      };
      return await handleListingPhotos(req, res, true);
    }
    const parsed = setup.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ code: "invalid_action" });
    const {
      data: { user },
      error,
    } = await getDirectUser(token);
    if (error || !user) {
      const guest = await nativeIdentity(req);
      if (!guest?.user.is_anonymous)
        return res.status(401).json({ code: "invalid_session" });
      return await handleGuestModel(req, res, nativeModelToken(guest.user.id));
    }
    // An owner who paid while a guest model was still rendering may poll
    // repeatedly. The guest model RPC serializes the transfer and preserves
    // any existing personal model. Only the authenticated owner's key is used.
    if (
      user.app_metadata?.native_mobile === true &&
      parsed.data.action === "get" &&
      process.env.USER_MODELS_ENABLED === "true"
    ) {
      const digest = guestDigest(nativeModelToken(user.id));
      if (!digest) throw Error("missing_guest_model");
      const linked = await guestStep(digest, "link", { owner: user.id });
      if (["queued", "running"].includes(linked?.state))
        return res
          .status(202)
          .json({ enabled: false, model: { state: "running" } });
    }
    if (parsed.data.action === "get") {
      req.method = "GET";
      req.body = undefined;
    } else if (parsed.data.action === "enable") {
      req.method = "PATCH";
      req.body = { enabled: parsed.data.enabled };
    }
    return await handleUserModel(req, res, true);
  } catch {
    return res.status(503).json({ code: "model_service_unavailable" });
  }
}
