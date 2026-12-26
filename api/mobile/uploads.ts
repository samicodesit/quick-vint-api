import type { VercelRequest, VercelResponse } from "@vercel/node";
import { handlePhoneUpload } from "../phone-upload";
import { nativeBearer, nativePlatform } from "../../utils/nativeMobile";

export const config = { api: { bodyParser: false } };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!nativePlatform(req, res, ["GET", "POST"], true)) return;
  if (!nativeBearer(req))
    return res.status(401).json({ code: "invalid_session" });
  return handlePhoneUpload(req, res, true);
}
