import { createHmac } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { nativeIdentity, nativePlatform } from "../../utils/nativeMobile";
import { supabase } from "../../utils/supabaseClient";

const event = z.strictObject({
  name: z.enum([
    "photos_selected",
    "draft_requested",
    "draft_visible",
    "copied_title",
    "copied_description",
    "vinted_opened",
    "second_item",
    "purchase_verified",
    "continued",
    "listed",
    "error",
  ]),
  elapsedMs: z.int().min(0).max(86_400_000).optional(),
  count: z.int().min(0).max(1000).optional(),
});
const batch = z.strictObject({ events: z.array(event).min(1).max(20) });

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const platform = nativePlatform(req, res, ["POST"]);
  if (!platform) return;
  const parsed = batch.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ code: "invalid_events" });
  try {
    const identity = await nativeIdentity(req);
    if (!identity) return res.status(401).json({ code: "invalid_session" });
    const secret = process.env.FREE_TRIAL_IP_HASH_KEY;
    if (!secret || secret.length < 32) throw Error("missing_secret");
    // A rotating counter for distinct daily actors and abuse prevention.
    // The database receives no user, network, device or draft identifiers.
    const day = new Date().toISOString().slice(0, 10);
    const digest = createHmac("sha256", secret)
      .update(
        ["autolister:native-events", day, platform, identity.user.id].join(":"),
      )
      .digest("hex");
    const { data, error } = await supabase.rpc("record_native_events", {
      p_day: day,
      p_platform: platform,
      p_digest: digest,
      p_events: parsed.data.events,
    });
    if (error || typeof data !== "boolean") throw Error("events_unavailable");
    if (!data) return res.status(429).json({ code: "event_limit" });
    return res.status(200).json({ accepted: parsed.data.events.length });
  } catch {
    return res.status(503).json({ code: "events_unavailable" });
  }
}
