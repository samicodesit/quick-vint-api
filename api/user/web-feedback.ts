import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { getDirectUser } from "../../utils/directUser";
import {
  isAllowedMobileRedirectOrigin,
  isMobileWebEnabled,
} from "../../utils/mobileWeb";
import { supabase } from "../../utils/supabaseClient";

const suggestion = z
  .object({
    feedback: z
      .string()
      .trim()
      .min(4)
      .max(600)
      .refine((text) => new Set(text.toLowerCase().match(/\p{L}/gu)).size >= 3),
    locale: z.string().regex(/^[a-z]{2}$/),
    receipt: z.uuid().optional(),
  })
  .strict();
const body = z.union([
  suggestion,
  z.object({ dismiss: z.literal(true) }).strict(),
]);

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  const fail = (status: number) =>
    res.status(status).json({ code: "feedback_unavailable" });
  if (req.method !== "POST") return fail(405);
  if (
    !isMobileWebEnabled() ||
    !isAllowedMobileRedirectOrigin(req.headers.origin)
  )
    return fail(403);
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json")
    return fail(415);
  const parsed = body.safeParse(req.body);
  if (!parsed.success) return fail(400);
  const input = parsed.data;
  const receipt = "receipt" in input ? input.receipt : undefined;
  try {
    let owner: string | undefined;
    if (!receipt) {
      const token = req.headers.authorization?.match(/^Bearer\s+(\S+)$/)?.[1];
      if (!token) return fail(401);
      const {
        data: { user },
        error,
      } = await getDirectUser(token);
      if (error || !user?.id || user.is_anonymous) return fail(401);
      owner = user.id;
    } else if (req.headers.authorization) return fail(400);
    const { data, error } = await supabase.rpc("web_feedback_step", {
      p_action: receipt ? "guest" : "dismiss" in input ? "dismiss" : "member",
      ...(owner ? { p_owner: owner } : { p_receipt: receipt }),
      ...("feedback" in input
        ? { p_feedback: input.feedback, p_locale: input.locale }
        : {}),
    });
    if (error || !["submitted", "already", "dismissed"].includes(data))
      return fail(503);
    return res.status(200).json({ status: data });
  } catch {
    return fail(503);
  }
}
