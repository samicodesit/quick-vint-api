import type { VercelRequest, VercelResponse } from "@vercel/node";
import { nativeSupport } from "../../utils/nativeSupport";

export default function handler(req: VercelRequest, res: VercelResponse) {
  return nativeSupport("report", req, res);
}
