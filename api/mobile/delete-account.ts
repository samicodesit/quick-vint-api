import type { VercelRequest, VercelResponse } from "@vercel/node";
import { nativeSupport } from "../../utils/nativeSupport";

// A confirmed request enters the private queue. This endpoint never deletes
// an identity, alters a subscription, or sends a message.
export default function handler(req: VercelRequest, res: VercelResponse) {
  return nativeSupport("deletion", req, res);
}
