import type { VercelRequest, VercelResponse } from "@vercel/node";
import { waitUntil } from "@vercel/functions";

import { supabase } from "../../utils/supabaseClient";
import { getDirectUser } from "../../utils/directUser";
import {
  isAllowedAppOrigin,
  isAllowedVintedOrigin,
  isFirefoxExtensionOrigin,
} from "../../utils/allowedOrigins";
import {
  createUserModel,
  getUserModel,
  modelMutate,
  processUserModel,
  UserModelError,
} from "../../utils/userModels";
import { parseModelPreferences } from "../../utils/userModelCatalog";
import { NativeSafetyError } from "../../utils/nativeSafety";
import { guestDigest, guestStep } from "../../utils/guestModels";
import { isAllowedMobileRedirectOrigin } from "../../utils/mobileWeb";
import { isDisposableEmail } from "../../utils/disposableDomains";
import { allowsModelAfterTrial } from "../../utils/modelSetupAllowance";
import { detectAndPauseDuplicateIpAccount } from "../../utils/duplicateIpAutoPause";
import { ApiLogger } from "../../utils/apiLogger";
import { RateLimiter, type UserProfile } from "../../utils/rateLimiter";
import {
  getFreeTrialIpKey,
  getTrustedTrialIp,
} from "../../utils/freeTrialIpQuota";
import { getPricingLimitsMode } from "../../utils/tierConfig";
import {
  isAccountPaused,
  buildAccountPausedResponse,
} from "../../src/utils/accountPause";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  return handleUserModel(req, res, false);
}
export async function handleUserModel(
  req: VercelRequest,
  res: VercelResponse,
  native: boolean,
) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Vary", "Origin");
  const origin = req.headers.origin;
  // Extension service-worker requests may omit Origin or send their extension origin.
  // Bearer auth is always mandatory; no cookie authentication is used here.
  if (
    !isAllowedAppOrigin(origin) &&
    !isAllowedVintedOrigin(origin) &&
    !isFirefoxExtensionOrigin(origin) &&
    !/^chrome-extension:\/\/[a-p]{32}$/.test(origin || "")
  )
    return res.status(403).json({ error: "Origin not allowed." });
  if (origin) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, X-Autolister-Client",
  );
  if (req.method === "OPTIONS") return res.status(204).end();
  if (process.env.USER_MODELS_ENABLED !== "true")
    return res.status(404).json({
      code: "models_disabled",
      error: "Your model is not available yet.",
    });
  if (!["GET", "POST", "PATCH"].includes(req.method || ""))
    return res.status(405).json({ error: "Method not allowed." });
  const token = req.headers.authorization?.match(/^Bearer\s+(\S+)$/)?.[1];
  if (!token)
    return res.status(401).json({ error: "Sign in to open your model." });
  try {
    const {
      data: { user },
      error,
    } = await getDirectUser(token);
    if (error || !user)
      return res
        .status(401)
        .json({ error: "Sign in again to open your model." });
    // Disabling and dismissing must remain available, but never resume work.
    const stopsWork =
      (req.method === "PATCH" && req.body?.enabled === false) ||
      (req.method === "POST" && req.body?.action === "dismiss");
    let generationProfile: UserProfile | undefined;
    if (!stopsWork) {
      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select(
          "id,account_status,abuse_reason,subscription_status,subscription_tier,free_lifetime_generations_used,pack_credits,paid_access_expires_at,api_calls_this_month,current_period_end,seller_interval,seller_reset_at,free_trial_limit,is_legacy_plan,custom_daily_limit,custom_monthly_limit,custom_limit_expires_at",
        )
        .eq("id", user.id)
        .maybeSingle();
      if (profileError) throw profileError;
      if (!profile)
        return res.status(403).json({ code: "account_unavailable" });
      generationProfile = profile;
      const pause = await detectAndPauseDuplicateIpAccount({
        userId: user.id,
        email: user.email,
        ipAddress: ApiLogger.extractRequestMetadata(req).ipAddress,
        source: "user-model",
        currentProfile: profile,
      });
      if (pause.paused || isAccountPaused(profile))
        return res
          .status(403)
          .json(
            buildAccountPausedResponse(
              pause.paused
                ? { account_status: "paused", abuse_reason: pause.reason }
                : profile,
            ),
          );
    }
    let job: any;
    let guestPending = false;
    if (req.method !== "GET") {
      const body = req.body;
      if (!body || typeof body !== "object" || Array.isArray(body))
        return res.status(400).json({ error: "Invalid model request." });
      const allowed =
        req.method === "PATCH" ? ["enabled"] : ["action", "preferences"];
      if (Object.keys(body).some((key) => !allowed.includes(key)))
        return res.status(400).json({ error: "Unknown model field." });
      if (req.method === "PATCH") {
        if (typeof body.enabled !== "boolean")
          return res
            .status(400)
            .json({ error: "Enabled must be true or false." });
        await modelMutate(user.id, "enable", { enabled: body.enabled });
      } else {
        if (
          !["create", "retry", "invite", "dismiss", "linkGuest"].includes(
            body.action,
          )
        )
          return res.status(400).json({ error: "Unknown model action." });
        if (body.action !== "create" && "preferences" in body)
          return res
            .status(400)
            .json({ error: "Preferences cannot be changed." });
        if (body.action === "create") {
          try {
            parseModelPreferences(body.preferences);
          } catch (e) {
            return res.status(400).json({ error: (e as Error).message });
          }
        }
        if (body.action === "linkGuest") {
          const digest = guestDigest(req.headers["x-autolister-model"]);
          if (
            !digest ||
            !isAllowedMobileRedirectOrigin(origin) ||
            (!user.is_anonymous && !user.email_confirmed_at)
          )
            return res.status(403).json({ code: "guest_model_unavailable" });
          const linked = await guestStep(digest, "link", { owner: user.id });
          guestPending =
            linked?.state === "queued" || linked?.state === "running";
        } else if (["create", "retry"].includes(body.action)) {
          if (isDisposableEmail(user.email || ""))
            return res.status(403).json({
              error: "Use a permanent email address to create your model.",
            });
          const capacity = await RateLimiter.getGenerationCapacity(
            user.id,
            generationProfile!,
            getPricingLimitsMode(),
            getFreeTrialIpKey(getTrustedTrialIp(req.headers), user.email),
          );
          if (
            !capacity.allowed &&
            !allowsModelAfterTrial(generationProfile!, capacity, user.email)
          )
            return res
              .status(capacity.reason === "service_unavailable" ? 503 : 429)
              .json({
                code: capacity.reason || "service_unavailable",
                error:
                  capacity.message ||
                  "Your usage could not be checked. Try again before generating.",
              });
          job =
            body.action === "create"
              ? await createUserModel(user.id, body.preferences, native)
              : await modelMutate(user.id, "retry");
        } else if (body.action === "invite")
          return res.json(await modelMutate(user.id, "invite"));
        else await modelMutate(user.id, "dismiss");
      }
    }
    const state = await getUserModel(user.id, native, native && stopsWork);
    if (guestPending && !state.model)
      return res.status(202).json({
        ...state,
        guestPending: true,
        enabled: false,
        model: { state: "running" },
      });
    const operationId = job?.operation_id || state.model?.operationId;
    if (
      !stopsWork &&
      operationId &&
      ["queued", "running"].includes(state.model?.state || "")
    ) {
      waitUntil(
        processUserModel(user.id, operationId, native).catch(() => {
          console.error("User model worker deferred to recovery", operationId);
        }),
      );
    }
    return res
      .status(job && ["queued", "running"].includes(job.state) ? 202 : 200)
      .json(state);
  } catch (error) {
    if (error instanceof NativeSafetyError) return error.reply(res);
    if (error instanceof UserModelError)
      return res
        .status(error.status)
        .json({ code: error.code, error: error.message });
    return res.status(503).json({
      code: "model_service_unavailable",
      error: "Your model could not be loaded or saved. Please try again.",
    });
  }
}
