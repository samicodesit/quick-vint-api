import type { VercelRequest, VercelResponse } from "@vercel/node";
import { getUsageForBearer, UsageRequestError } from "../../utils/userUsage";
import { getTrustedTrialIp } from "../../utils/freeTrialIpQuota";
import { ApiLogger } from "../../utils/apiLogger";
import {
  nativePlatform,
  nativeBearer,
  nativeIdentity,
  nativeTrialCap,
  nativeIp,
} from "../../utils/nativeMobile";
import { supabase } from "../../utils/supabaseClient";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!nativePlatform(req, res, ["GET"])) return;
  const token = nativeBearer(req);
  if (!token) return res.status(401).json({ code: "invalid_session" });
  try {
    try {
      // Paid guests are checked through the same receipt gate as generation.
      const usage = await getUsageForBearer(
        token,
        ApiLogger.extractRequestMetadata(req).ipAddress,
        getTrustedTrialIp(req.headers),
      );
      const exhausted = ["monthly_limit", "free_lifetime_limit"].includes(
        usage.blockedReason || "",
      );
      return res.status(200).json({
        mode: "paid",
        ...usage,
        blockedReason: exhausted ? "credits_exhausted" : usage.blockedReason,
      });
    } catch (error) {
      if (!(error instanceof UsageRequestError && error.statusCode === 401))
        throw error;
    }
    const session = await nativeIdentity(req);
    if (!session?.user.is_anonymous)
      return res.status(401).json({ code: "invalid_session" });
    const [draft, account] = await Promise.all([
      supabase
        .from("native_guest_drafts")
        .select("state,started")
        .eq("owner_id", session.user.id)
        .maybeSingle(),
      supabase
        .from("profiles")
        .select(
          "account_status,free_lifetime_generations_used,subscription_status,pack_credits",
        )
        .eq("id", session.user.id)
        .maybeSingle(),
    ]);
    if (draft.error || account.error) throw Error("unavailable");
    if (account.data && account.data.account_status !== "active")
      return res.status(403).json({ code: "account_unavailable" });
    if (
      account.data &&
      (account.data.pack_credits > 0 ||
        account.data.subscription_status !== "free")
    )
      throw Error("receipt_unavailable");
    const used =
      draft.data?.state === "succeeded" ||
      (account.data?.free_lifetime_generations_used ?? 0) > 0;
    const pending =
      draft.data?.state === "pending" &&
      Date.parse(draft.data.started) > Date.now() - 300_000;
    const eligible = !!nativeTrialCap() && !!nativeIp(req);
    return res.status(200).json({
      mode: "guest",
      plan: { tier: "free", status: "free", isPaid: false },
      remaining: { generations: used ? 0 : 1, packCredits: 0 },
      canGenerate: eligible && !used && !pending,
      blockedReason: used
        ? "trial_used"
        : pending
          ? "generation_in_progress"
          : !eligible
            ? "trial_unavailable"
            : null,
    });
  } catch {
    return res.status(503).json({ code: "usage_unavailable" });
  }
}
