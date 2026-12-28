import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { appleNotification } from "../../utils/nativeApple";
import { playNotification } from "../../utils/nativePlay";
import {
  iosSandboxBuyer,
  settle,
  storeFailure,
  StoreError,
} from "../../utils/nativeStore";

// Deliberately independent of the new-sales switch. Renewals and refunds
// must continue even when new purchases are temporarily unavailable.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "POST") return res.status(405).end();
  try {
    const testOwner =
      req.query.platform === "ios-sandbox" ? iosSandboxBuyer() : undefined;
    const mode = testOwner ? "sandbox" : undefined;
    const platform = testOwner ? "ios" : req.query.platform;
    if (platform !== "ios" && platform !== "android")
      throw new StoreError("invalid_notification");
    const payload = z
      .string()
      .min(1)
      .max(200000)
      .safeParse(req.body?.signedPayload);
    if (platform === "ios" && !payload.success)
      throw new StoreError("invalid_notification");
    const event =
      platform === "ios"
        ? await appleNotification(payload.data!, mode)
        : await playNotification(req.headers.authorization, req.body);
    if (event) await settle(event, testOwner, false, mode);
    return res.status(200).json({ accepted: true });
  } catch (error) {
    const { status, code } = storeFailure(error);
    return res.status(status).json({ code });
  }
}
