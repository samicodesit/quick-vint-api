import { detectAndPauseDuplicateIpAccount } from "./duplicateIpAutoPause";
import { getDirectUser } from "./directUser";
import { getFreeTrialIpKey } from "./freeTrialIpQuota";
import { allowsModelAfterTrial } from "./modelSetupAllowance";
import { isAccountPaused } from "../src/utils/accountPause";
import { isGenerationSuspendedForPayment } from "../src/utils/subscriptionStatus";
import {
  CREDIT_PACK_CONFIG,
  CREDIT_PACK_CONFIGS,
  TIER_CONFIGS,
  getAllPaidTiers,
  getEffectiveTier,
  getTierConfigForProfile,
} from "./tierConfig";
import {
  RateLimiter,
  type GenerationCapacity,
  type UserProfile,
} from "./rateLimiter";
import { supabase } from "./supabaseClient";

export interface UsageProfile extends UserProfile {
  id?: string | null;
  current_period_end: string | null;
  account_status: string | null;
  abuse_reason: string | null;
}

export type UsagePlanStatus =
  | "free"
  | "active"
  | "paused"
  | "inactive"
  | "payment_required";

export interface UsageResponse {
  webFeedbackSeen?: true;
  hasCompletedDraft?: boolean;
  allowModelAfterTrial?: boolean;
  plan: {
    tier: string;
    status: UsagePlanStatus;
    isPaid: boolean;
  };
  limits: {
    freeLifetime: number | null;
    daily: number | null;
    monthly: number | null;
    burstPerMinute: number | null;
    packCredits: number;
  };
  remaining: {
    generations: number | null;
    freeLifetime: number | null;
    daily: number | null;
    monthly: number | null;
    minute: number | null;
    packCredits: number;
  };
  resetsAt: {
    minute: string | null;
    daily: string | null;
    monthly: string | null;
    subscriptionPeriodEnd: string | null;
  };
  canGenerate: boolean;
  blockedReason: string | null;
  nextTier: string | null;
  pricing: {
    currency: "EUR";
    tiers: Record<
      string,
      { monthly: number; dailyLimit: number | null; monthlyLimit: number }
    >;
    creditPack: { credits: number; price: number };
    creditPacks: Array<{ id: string; credits: number; price: number }>;
  };
}

export class UsageRequestError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, message: string, code: string) {
    super(message);
    this.name = "UsageRequestError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

const PROFILE_SELECT =
  "id, api_calls_this_month, subscription_status, subscription_tier, current_period_end, is_legacy_plan, seller_interval, seller_reset_at, free_trial_limit, free_lifetime_generations_used, pack_credits, custom_daily_limit, custom_monthly_limit, custom_limit_expires_at, account_status, abuse_reason, paid_access_expires_at, web_feedback_seen_at";

function nonNegativeNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, value);
  }

  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, parsed);
  }

  return null;
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function normalizeProfile(data: Record<string, unknown>): UsageProfile {
  return {
    id: nullableString(data.id),
    api_calls_this_month: nonNegativeNumber(data.api_calls_this_month) ?? 0,
    subscription_status:
      typeof data.subscription_status === "string" && data.subscription_status
        ? data.subscription_status
        : "free",
    subscription_tier:
      typeof data.subscription_tier === "string" && data.subscription_tier
        ? data.subscription_tier
        : "free",
    current_period_end: nullableString(data.current_period_end),
    paid_access_expires_at: nullableString(data.paid_access_expires_at),
    seller_interval: nullableString(data.seller_interval),
    seller_reset_at: nullableString(data.seller_reset_at),
    free_trial_limit: nonNegativeNumber(data.free_trial_limit),
    is_legacy_plan:
      typeof data.is_legacy_plan === "boolean" ? data.is_legacy_plan : false,
    free_lifetime_generations_used: nonNegativeNumber(
      data.free_lifetime_generations_used,
    ),
    pack_credits: nonNegativeNumber(data.pack_credits),
    custom_daily_limit: nonNegativeNumber(data.custom_daily_limit),
    custom_monthly_limit: nonNegativeNumber(data.custom_monthly_limit),
    custom_limit_expires_at: nullableString(data.custom_limit_expires_at),
    account_status: nullableString(data.account_status),
    abuse_reason: nullableString(data.abuse_reason),
  };
}

function pricingSummary() {
  return {
    currency: "EUR" as const,
    tiers: Object.fromEntries(
      getAllPaidTiers().map((tier) => [
        tier.id,
        {
          monthly: tier.monthlyPrice,
          dailyLimit: null,
          monthlyLimit: tier.limits.monthly,
        },
      ]),
    ),
    creditPack: {
      credits: CREDIT_PACK_CONFIG.credits,
      price: CREDIT_PACK_CONFIG.priceEur,
    },
    creditPacks: CREDIT_PACK_CONFIGS.map((pack) => ({
      id: pack.id,
      credits: pack.credits,
      price: pack.priceEur,
    })),
  };
}

export function getUtcResetBoundary(
  now: Date,
  unit: "minute" | "day" | "month",
): string {
  const boundary = new Date(now.getTime());

  if (unit === "minute") {
    boundary.setUTCSeconds(0, 0);
    boundary.setUTCMinutes(boundary.getUTCMinutes() + 1);
  } else if (unit === "day") {
    boundary.setUTCHours(0, 0, 0, 0);
    boundary.setUTCDate(boundary.getUTCDate() + 1);
  } else {
    boundary.setUTCHours(0, 0, 0, 0);
    boundary.setUTCMonth(boundary.getUTCMonth() + 1, 1);
  }

  return boundary.toISOString();
}

function getPlanStatus(
  profile: UsageProfile,
  capacity: GenerationCapacity,
  tier: string,
): UsagePlanStatus {
  if (isAccountPaused(profile)) return "paused";
  if (profile.account_status !== "active") {
    return "inactive";
  }
  if (
    capacity.reason === "payment_required" ||
    isGenerationSuspendedForPayment(
      profile.subscription_status,
      profile.paid_access_expires_at,
    )
  ) {
    return "payment_required";
  }

  return tier === "free" ? "free" : "active";
}

export function buildUsageResponse(
  profile: UsageProfile,
  capacity: GenerationCapacity,
  minuteRemaining: number | null,
  now: Date = new Date(),
): UsageResponse {
  const tier = getEffectiveTier(profile);
  const tierConfig = getTierConfigForProfile(profile);
  const status = getPlanStatus(profile, capacity, tier);
  const isPaid = tier !== "free";
  const freeLifetimeApplicable = tier === "free";
  const freeLifetimeLimit = freeLifetimeApplicable
    ? nonNegativeNumber(capacity.limits.freeLifetime)
    : null;
  const dailyLimit =
    tier === "free" ? null : nonNegativeNumber(capacity.limits.daily);
  const monthlyLimit =
    tier === "free" ? null : nonNegativeNumber(capacity.limits.monthly);
  const burstPerMinute =
    nonNegativeNumber(capacity.limits.burstPerMinute) ??
    TIER_CONFIGS[tier].limits.burst.perMinute ??
    tierConfig.limits.burst.perMinute;
  const packCredits =
    nonNegativeNumber(capacity.remaining.packCredits) ??
    nonNegativeNumber(profile.pack_credits) ??
    0;
  const remainingFreeLifetime = freeLifetimeApplicable
    ? nonNegativeNumber(capacity.remaining.freeLifetime)
    : null;
  const remainingDaily =
    dailyLimit === null ? null : nonNegativeNumber(capacity.remaining.day);
  const remainingMonthly =
    monthlyLimit === null ? null : nonNegativeNumber(capacity.remaining.month);
  const remainingMinute = nonNegativeNumber(minuteRemaining);
  const hasRecurringFreeLimits = tier === "free" && freeLifetimeLimit === null;
  const dailyResetApplicable =
    dailyLimit !== null && (tier !== "free" || hasRecurringFreeLimits);
  const monthlyResetApplicable =
    monthlyLimit !== null && (tier !== "free" || hasRecurringFreeLimits);

  return {
    plan: {
      tier,
      status,
      isPaid,
    },
    limits: {
      freeLifetime: freeLifetimeLimit,
      daily: dailyLimit,
      monthly: monthlyLimit,
      burstPerMinute,
      packCredits,
    },
    remaining: {
      generations: nonNegativeNumber(capacity.available),
      freeLifetime: remainingFreeLifetime,
      daily: remainingDaily,
      monthly: remainingMonthly,
      minute: remainingMinute,
      packCredits,
    },
    resetsAt: {
      minute:
        burstPerMinute === null ? null : getUtcResetBoundary(now, "minute"),
      daily: dailyResetApplicable ? getUtcResetBoundary(now, "day") : null,
      monthly: monthlyResetApplicable
        ? profile.seller_reset_at || getUtcResetBoundary(now, "month")
        : null,
      subscriptionPeriodEnd: nullableString(profile.current_period_end),
    },
    canGenerate:
      status !== "paused" &&
      status !== "inactive" &&
      status !== "payment_required" &&
      Boolean(capacity.allowed),
    blockedReason:
      status === "paused"
        ? "account_paused"
        : status === "inactive"
          ? "account_inactive"
          : status === "payment_required"
            ? "payment_required"
            : capacity.allowed
              ? null
              : capacity.reason || "service_unavailable",
    nextTier: capacity.nextTier || null,
    pricing: pricingSummary(),
  };
}

export async function getUsageForBearer(
  token: string,
  ipAddress?: string | null,
  trustedTrialIp?: string,
): Promise<UsageResponse> {
  const {
    data: { user },
    error: userError,
  } = await getDirectUser(token);

  if (userError || !user?.id) {
    throw new UsageRequestError(
      401,
      "Invalid or expired token",
      "unauthorized",
    );
  }

  const loadProfile = () =>
    supabase.from("profiles").select(PROFILE_SELECT).eq("id", user.id).single();
  let result = await loadProfile();
  const snapshot = result.data;
  const mode = process.env.NATIVE_STORE_MODE;
  // Store expiry can precede its notification. The RPC validates the
  // exact native receipt under lock. Never infer access from this read.
  if (
    !result.error &&
    (mode === "production" ||
      (mode === "sandbox" && process.env.VERCEL_ENV !== "production")) &&
    (snapshot?.subscription_status === "active" ||
      snapshot?.subscription_status === "canceling") &&
    snapshot.seller_interval &&
    snapshot.paid_access_expires_at &&
    snapshot.current_period_end === snapshot.paid_access_expires_at &&
    Date.parse(snapshot.paid_access_expires_at) <= Date.now()
  ) {
    const { iosSandboxBuyer } = await import("./nativeStore.js");
    const { error } = await supabase.rpc("expire_native_plan", {
      p_owner: user.id,
      p_mode: user.id === iosSandboxBuyer() ? "sandbox" : mode,
    });
    // A racing renewal or another request may have won the lock. Read the
    // committed profile either way. On RPC failure keep the original hold.
    if (!error) result = await loadProfile();
  }
  const { data, error: profileError } = result;

  if (profileError && profileError.code !== "PGRST116") {
    throw new UsageRequestError(
      500,
      "Could not retrieve usage.",
      "profile_read_failed",
    );
  }

  if (!data || !data.id) {
    throw new UsageRequestError(
      404,
      "Usage account was not found.",
      "profile_not_found",
    );
  }

  const profile = normalizeProfile(data as Record<string, unknown>);
  const pause = await detectAndPauseDuplicateIpAccount({
    userId: user.id,
    email: user.email,
    ipAddress,
    source: "user-usage",
    currentProfile: { ...profile, id: user.id },
  });
  if (pause.paused) {
    profile.account_status = "paused";
    profile.abuse_reason = pause.reason || null;
  }
  const [capacity, history] = await Promise.all([
    RateLimiter.getGenerationCapacity(
      profile.id as string,
      profile,
      undefined,
      getFreeTrialIpKey(trustedTrialIp, user.email),
    ),
    // A credit can also be spent on photos alone. Only a successful text draft counts.
    supabase
      .from("api_logs")
      .select("id")
      .eq("user_id", user.id)
      .eq("endpoint", "/api/generate")
      .eq("response_status", 200)
      .or(
        "full_request_body->>generationCommitted.eq.true,and(generated_title.not.is.null,generated_description.not.is.null)",
      )
      .limit(1),
  ]);
  const minuteValue = capacity.remaining.minute;
  let minuteRemaining: number | null;

  if (minuteValue !== undefined) {
    minuteRemaining = minuteValue ?? null;
  } else {
    try {
      minuteRemaining = await RateLimiter.getGenerationMinuteRemaining(
        profile.id as string,
        capacity.limits.burstPerMinute,
      );
    } catch {
      minuteRemaining = null;
    }
  }

  return {
    ...buildUsageResponse(profile, capacity, minuteRemaining, new Date()),
    ...(data.web_feedback_seen_at ? { webFeedbackSeen: true as const } : {}),
    ...(allowsModelAfterTrial(profile, capacity, user.email)
      ? { allowModelAfterTrial: true }
      : {}),
    hasCompletedDraft: Boolean(history.data?.length),
  };
}
