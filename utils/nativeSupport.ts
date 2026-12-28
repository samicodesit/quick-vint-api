import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { nativeIdentity, nativePlatform, nativeBearer } from "./nativeMobile";
import { supabase } from "./supabaseClient";

type Kind = "report" | "deletion";
const schemas = {
  report: z.strictObject({
    reason: z.enum(["incorrect", "offensive", "other"]),
    requestId: z.uuid().optional(),
  }),
  deletion: z.strictObject({ confirm: z.literal(true) }),
};

const digest = (s: string) => createHash("sha256").update(s).digest();
// Only an issued deletion reference may be checked after sign-out. Neither
// a missing random ID nor a failed database read is proof of erasure.
function deletionReference(id: string) {
  const key = process.env.FREE_TRIAL_IP_HASH_KEY;
  if (!key || key.length < 32) return id; // Keep intake available for support.
  const signature = createHmac("sha256", key)
    .update(
      "autolister:deletion-status:v1:" +
        process.env.VERCEL_APP_SUPABASE_URL +
        ":" +
        id,
    )
    .digest("base64url")
    .slice(0, 22);
  return id + "." + signature;
}

async function deletionStatus(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  const parsed = z
    .strictObject({ reference: z.string().length(59) })
    .safeParse(req.body);
  const reference = parsed.success ? parsed.data.reference : "";
  const id = reference.slice(0, 36);
  if (
    req.headers["content-type"]?.split(";")[0].trim() !== "application/json" ||
    !z.uuidv4().safeParse(id).success ||
    !timingSafeEqual(digest(reference), digest(deletionReference(id)))
  )
    return res.status(400).json({ code: "invalid_reference" });
  // Tickets survive review. Only deleting the corresponding Auth user
  // cascades to the ticket. Do not filter by reviewed_at or purge tickets.
  const { data, error } = await supabase
    .from("native_support_requests")
    .select("id")
    .eq("kind", "deletion")
    .eq("id", id)
    .maybeSingle();
  if (error || data === undefined) throw Error("queue_unavailable");
  return res
    .status(200)
    .json({ status: data === null ? "deleted" : "pending" });
}

async function review(kind: Kind, req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  const expected = process.env.ADMIN_SECRET;
  const token = nativeBearer(req);
  if (!expected || !token || !timingSafeEqual(digest(expected), digest(token)))
    return res.status(401).json({ code: "unauthorized" });
  const offset = req.query.offset ?? "0";
  if (typeof offset !== "string" || !/^\d{1,6}$/.test(offset))
    return res.status(400).json({ code: "invalid_offset" });
  const { data, error } = await supabase
    .from("native_support_requests")
    .select(
      "id,owner_id,identity_kind,platform,reason,generation_id,created_at",
    )
    .eq("kind", kind)
    .is("reviewed_at", null)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .range(Number(offset), Number(offset) + 49);
  if (error || !data) throw Error("queue_unavailable");
  return res.status(200).json({ requests: data });
}

export async function nativeSupport(
  kind: Kind,
  req: VercelRequest,
  res: VercelResponse,
) {
  try {
    // Staff retain access to pending work even during a native rollout pause.
    if (req.method === "GET") return await review(kind, req, res);
    if (
      kind === "deletion" &&
      req.method === "POST" &&
      req.body?.reference !== undefined
    )
      return await deletionStatus(req, res);
    const platform = nativePlatform(req, res, ["POST"]);
    if (!platform) return;
    const parsed = schemas[kind].safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ code: "invalid_request" });
    const identity = await nativeIdentity(req);
    if (!identity) return res.status(401).json({ code: "invalid_session" });
    const { user } = identity;
    if (
      kind === "deletion" &&
      !user.is_anonymous &&
      !user.email_confirmed_at &&
      !user.phone_confirmed_at
    )
      return res.status(403).json({ code: "verification_required" });
    const input = parsed.data;
    const { data, error } = await supabase.rpc("submit_native_support", {
      p_kind: kind,
      p_platform: platform,
      p_owner: user.id,
      p_guest: user.is_anonymous === true,
      p_reason: "reason" in input ? input.reason : null,
      p_generation: "requestId" in input ? (input.requestId ?? null) : null,
    });
    if (error) throw Error("queue_unavailable");
    if (data === "limited")
      return res.status(429).json({ code: "report_limit" });
    if (data === "identity_changed")
      return res.status(401).json({ code: "invalid_session" });
    if (!z.uuid().safeParse(data).success) throw Error("queue_unavailable");
    const requestId = kind === "deletion" ? deletionReference(data) : data;
    return res.status(202).json({ status: "queued", requestId });
  } catch {
    return res.status(503).json({ code: "support_unavailable" });
  }
}
