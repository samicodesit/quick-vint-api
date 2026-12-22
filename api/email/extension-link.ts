import { createHash } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Resend } from "resend";
import { z } from "zod";
import { getDirectUser } from "../../utils/directUser";
import { supabase } from "../../utils/supabaseClient";
import {
  isAllowedMobileRedirectOrigin,
  isMobileWebEnabled,
} from "../../utils/mobileWeb";
import { el, wrapDirectReplyLayout } from "../../utils/emailTemplates";
import { assertResendAccepted } from "../../utils/resendAcceptance";
import { extensionStoreUrl } from "../../src/utils/siteExtension";
import { UI_LOCALES, workspaceCopy } from "../../src/app/mobile-web/uiCopy";

const locale = z.enum(UI_LOCALES);
const address = z.string().trim().max(254).email().toLowerCase();
const request = z.union([
  z.object({ locale }).strict(),
  z.object({ locale, receipt: z.uuid(), email: address }).strict(),
]);

// A requested, one-off install link. No login, mailing list or listing content.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  const unavailable = (status: number) =>
    res.status(status).json({ sent: false });
  if (req.method !== "POST") return unavailable(405);
  if (
    !isMobileWebEnabled() ||
    !isAllowedMobileRedirectOrigin(req.headers.origin)
  )
    return unavailable(403);
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json")
    return unavailable(415);
  const input = request.safeParse(req.body);
  if (!input.success) return unavailable(400);
  const key = process.env.RESEND_API_KEY;
  if (!key) return unavailable(503);

  try {
    let to: string;
    let scope: string;
    if ("receipt" in input.data) {
      // Only a completed guest draft may request a link. Never claim the draft.
      const { data, error } = await supabase
        .from("first_draft_attempts")
        .select("receipt")
        .eq("receipt", input.data.receipt)
        .eq("state", "complete")
        .gt("started", new Date(Date.now() - 24 * 3600000).toISOString())
        .maybeSingle();
      if (error || !data) return unavailable(403);
      to = input.data.email;
      scope = "draft/" + data.receipt;
    } else {
      const token = req.headers.authorization?.match(/^Bearer\s+(\S+)$/)?.[1];
      if (!token) return unavailable(401);
      const {
        data: { user },
        error,
      } = await getDirectUser(token);
      if (error || !user?.email_confirmed_at) return unavailable(401);
      // The client cannot redirect a member's message to another address.
      to = address.parse(user.email);
      scope = "member/" + user.id + "/" + new Date().toISOString().slice(0, 10);
    }
    if (to === "vgourlain@hotmail.com") return unavailable(403);
    const copy = workspaceCopy[input.data.locale];
    const action = copy["Install Chrome extension"];
    const instruction =
      copy["Open this email on your computer to install AutoLister in Chrome."];
    const html = wrapDirectReplyLayout(
      el.p(instruction) + el.button(action, extensionStoreUrl),
      instruction,
    );
    // The provider deduplicates double taps and retries, even across instances.
    // Neither the recipient nor a change of language can reset the guest key.
    const idempotencyKey =
      "extension-link/" + createHash("sha256").update(scope).digest("hex");
    const result = await new Resend(key).emails.send(
      {
        from: "AutoLister AI <support@autolister.app>",
        to: [to],
        subject: "AutoLister · " + action,
        html,
      },
      { idempotencyKey },
    );
    assertResendAccepted(result);
    return res.status(200).json({ sent: true });
  } catch {
    return unavailable(503);
  }
}
