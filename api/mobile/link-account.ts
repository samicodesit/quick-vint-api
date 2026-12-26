import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { nativePlatform } from "../../utils/nativeMobile";
import {
  billingRpc,
  nativeBuyer,
  storeFailure,
  StoreError,
} from "../../utils/nativeStore";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!nativePlatform(req, res, ["POST"])) return;
  const parsed = z
    .strictObject({ guestToken: z.string().min(1).max(8192) })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ code: "invalid_request" });
  try {
    const [guest, member] = await Promise.all([
      nativeBuyer(parsed.data.guestToken),
      nativeBuyer(req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1]),
    ]);
    if (!guest.is_anonymous || member.is_anonymous || member.id === guest.id)
      throw new StoreError("invalid_session", 403);
    const result = await billingRpc("link", {
      guest: guest.id,
      owner: member.id,
    });
    return res.status(200).json({ linked: result.linked === true });
  } catch (error) {
    const { status, code } = storeFailure(error);
    return res.status(status).json({ code });
  }
}
