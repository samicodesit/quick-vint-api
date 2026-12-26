import { createHash, randomBytes } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { getMobileWebBuildConfig } from "../../src/app/mobile-web/config";
import {
  nativePlatform,
  nativeIp,
  nativeTrialCap,
  nativeModelEnabled,
} from "../../utils/nativeMobile";
import { supabase } from "../../utils/supabaseClient";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const platform = nativePlatform(
    req,
    res,
    ["GET"],
    false,
    req.query.guest === undefined,
  );
  if (!platform) return;
  try {
    const { supabaseUrl, supabaseAnonKey } = getMobileWebBuildConfig({
      ...process.env,
      PUBLIC_MOBILE_WEB_APP_ENABLED: "true",
    });
    if (
      !supabaseAnonKey ||
      supabaseUrl !== new URL(process.env.VERCEL_APP_SUPABASE_URL || "").origin
    )
      throw Error("invalid_config");
    if (!supabaseAnonKey.startsWith("sb_publishable_")) {
      const [_, payload, signature, ...extra] = supabaseAnonKey.split(".");
      if (
        !signature ||
        extra.length ||
        JSON.parse(Buffer.from(payload, "base64url").toString()).role !== "anon"
      )
        throw Error("invalid_public_key");
    }
    const active = process.env.NATIVE_MOBILE_AUDIENCE !== "preflight";
    const config = {
      supabaseUrl,
      supabaseAnonKey,
      firstDraftEnabled: active && !!nativeTrialCap() && !!nativeIp(req),
      modelsEnabled: active && nativeModelEnabled(),
    };
    if (req.query.guest !== "1") return res.status(200).json(config);
    const network = nativeIp(req);
    if (!network) return res.status(503).json({ code: "guest_unavailable" });
    const nativeProof = randomBytes(32).toString("hex");
    const { data, error } = await supabase.rpc("issue_native_signup", {
      p_network: network,
      p_digest: createHash("sha256").update(nativeProof).digest("hex"),
    });
    if (error || typeof data !== "boolean") throw Error("guest_unavailable");
    if (!data) return res.status(429).json({ code: "guest_busy" });
    return res.status(200).json({ ...config, nativeProof });
  } catch {
    return res.status(503).json({ code: "bootstrap_unavailable" });
  }
}
