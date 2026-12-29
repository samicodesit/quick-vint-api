import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  nativePlatform,
  nativeIdentity,
  mobileRequest,
} from "../../utils/nativeMobile";
import { nativeGuestStep } from "../../utils/nativeGuestDraft";
import { recoverGeneration } from "../generation-result";
import {
  NativeSafetyError,
  reviewNativeResult,
} from "../../utils/nativeSafety";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const platform = nativePlatform(req, res, ["GET"]);
  if (!platform) return;
  const parsed = mobileRequest.safeParse(req.query.requestId);
  if (!parsed.success)
    return res.status(400).json({ code: "invalid_request_id" });
  if (req.query.mode === "paid") return recoverGeneration(req, res, platform);
  if (req.query.mode !== "guest")
    return res.status(400).json({ code: "invalid_mode" });
  try {
    const identity = await nativeIdentity(req);
    if (!identity) return res.status(401).json({ code: "invalid_session" });
    const job = await nativeGuestStep(identity.user.id, parsed.data, "read");
    if (job.result) await reviewNativeResult(job.result);
    if (job.front) throw new NativeSafetyError();
    return res.status(200).json(job);
  } catch (error) {
    if (error instanceof NativeSafetyError) return error.reply(res);
    return res
      .status(503)
      .json({ state: "unavailable", code: "generation_recovery_unavailable" });
  }
}
