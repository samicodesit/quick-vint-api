import { hasPaidEntitlementStatus } from "../src/utils/subscriptionStatus";

// New tier configuration system - database driven for easy updates
export interface TierConfig {
  id: string;
  name: string;
  displayName: string;
  description: string;
  monthlyPrice: number;
  // Add Stripe IDs for separate products approach
  stripe: {
    productId: string;
    priceId: string;
  };
  limits: {
    daily: number;
    monthly: number;
    burst: {
      perMinute: number;
    };
  };
  features: string[];
}

export const FREE_LIFETIME_LIMIT = 1;
export const PRO_INTRO_PERCENT_OFF = 20;

export function proIntroPriceCents(monthlyEur: number) {
  const cents = Math.round(monthlyEur * 100);
  return cents - Math.round((cents * PRO_INTRO_PERCENT_OFF) / 100);
}

export const OLD_CREDIT_PACK_CONFIG = {
  id: "credits_20",
  credits: 20,
  priceEur: 5.99,
  displayName: "20 credits",
} as const;

export type TierKey = "free" | "starter" | "pro" | "business";
export const OLD_CREDIT_PACK_CONFIGS = [
  {
    ...OLD_CREDIT_PACK_CONFIG,
    stripePriceId: "price_1ThzPhP5rNq9hGDSVZZSnLqQ",
  },
  {
    id: "credits_50",
    credits: 50,
    priceEur: 9.99,
    displayName: "50 credits",
    stripePriceId: "price_1USy3OP5rNq9hGDSeMkhzX64",
  },
  {
    id: "credits_100",
    credits: 100,
    priceEur: 16.99,
    displayName: "100 credits",
    stripePriceId: "price_1USy40P5rNq9hGDS3O786Ald",
  },
] as const;
export const CREDIT_PACK_CONFIG = {
  id: "credits_10",
  credits: 10,
  priceEur: 2.99,
  displayName: "10 credits",
} as const;
export const CREDIT_PACK_CONFIGS = [
  CREDIT_PACK_CONFIG,
  { id: "credits_30", credits: 30, priceEur: 6.99, displayName: "30 credits" },
] as const;
export type CreditPackId =
  | (typeof CREDIT_PACK_CONFIGS)[number]["id"]
  | (typeof OLD_CREDIT_PACK_CONFIGS)[number]["id"];
export function getCreditPackConfig(id: unknown = OLD_CREDIT_PACK_CONFIG.id) {
  return [...CREDIT_PACK_CONFIGS, ...OLD_CREDIT_PACK_CONFIGS].find(
    (pack) => pack.id === id,
  );
}
export type PricingLimitsMode = "legacy" | "current";
export const CURRENT_LIMITS_MIN_EXTENSION_VERSION = "1.3.13";

export type EntitlementProfile = {
  subscription_status?: string | null;
  subscription_tier?: string | null;
  seller_interval?: string | null;
  free_trial_limit?: number | null;
  is_legacy_plan?: boolean | null;
};

export type CustomBusinessEntitlement = {
  tier: "business";
  monthlyPriceEur: number;
  dailyLimit: number;
  monthlyLimit: number;
  reason: string;
};

export function normalizeTier(tier?: string | null): TierKey {
  const map: Record<string, TierKey> = {
    unlimited_monthly: "starter",
    unlimited_annual: "starter",
    starter: "starter",
    pro: "pro",
    business: "business",
    free: "free",
  };

  return map[String(tier || "free")] || "free";
}

export function getEffectiveTier(profile: EntitlementProfile): TierKey {
  return hasPaidEntitlementStatus(profile.subscription_status)
    ? normalizeTier(profile.subscription_tier)
    : "free";
}

// Check account and payment suspensions separately, before offering an upgrade.
export function requiresPaidBatch(
  profile: EntitlementProfile & { pack_credits?: number | null },
): boolean {
  const packs = Number(profile.pack_credits);
  return (
    getEffectiveTier(profile) === "free" &&
    !(Number.isSafeInteger(packs) && packs > 0)
  );
}

export function getNextTier(tier: TierKey): TierKey | null {
  const nextTierByTier: Record<TierKey, TierKey | null> = {
    free: "starter",
    starter: "pro",
    pro: null,
    business: null,
  };

  return nextTierByTier[tier];
}

export function getPricingLimitsMode(): PricingLimitsMode {
  return process.env.PRICING_LIMITS_MODE === "legacy" ? "legacy" : "current";
}

export function compareSemver(a: string, b: string): number {
  const aParts = a.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const bParts = b.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const length = Math.max(aParts.length, bParts.length);

  for (let index = 0; index < length; index += 1) {
    const aPart = aParts[index] || 0;
    const bPart = bParts[index] || 0;
    if (aPart > bPart) return 1;
    if (aPart < bPart) return -1;
  }

  return 0;
}

export function getPricingLimitsModeForExtension(
  extensionVersion?: string | null,
): PricingLimitsMode {
  const globalMode = getPricingLimitsMode();
  if (globalMode === "current") return "current";

  if (
    extensionVersion &&
    compareSemver(extensionVersion, CURRENT_LIMITS_MIN_EXTENSION_VERSION) >= 0
  ) {
    return "current";
  }

  return "legacy";
}

// Current limits apply to new subscriptions and users who switch plans.
export const PRE_SELLER_TIERS: Record<TierKey, TierConfig> = {
  free: {
    id: "free",
    name: "free",
    displayName: "Free Trial",
    description: "Try AutoLister AI with 1 free listing",
    monthlyPrice: 0,
    stripe: {
      productId: "prod_T5HLolJrCnS2x6", // Replace with actual Stripe product ID
      priceId: "price_1S96mcP5rNq9hGDSGMayEHQ1", // Replace with actual Stripe price ID
    },
    limits: {
      daily: FREE_LIFETIME_LIMIT,
      monthly: FREE_LIFETIME_LIMIT,
      burst: {
        perMinute: 20, // Allow one full batch; lifetime credits still cap Free.
      },
    },
    features: ["1 free listing", "AI-generated titles and descriptions"],
  },

  starter: {
    id: "starter",
    name: "starter",
    displayName: "Starter",
    description: "For casual sellers",
    monthlyPrice: 3.99,
    stripe: {
      productId: "prod_T5HLgwjVpMBXzZ", // Replace with actual Stripe product ID
      priceId: "price_1S96n6P5rNq9hGDSjEHrJV5g", // Replace with actual Stripe price ID
    },
    limits: {
      daily: 10,
      monthly: 75,
      burst: {
        perMinute: 20,
      },
    },
    features: [
      "AI-generated titles and descriptions",
      "Priority support",
      "Up to 10 listings per day",
    ],
  },

  pro: {
    id: "pro",
    name: "pro",
    displayName: "Pro",
    description: "For active sellers listing daily",
    monthlyPrice: 9.99,
    stripe: {
      productId: "prod_T5HMxldgRIjyyn", // Replace with actual Stripe product ID
      priceId: "price_1S96o0P5rNq9hGDStClke9za", // Replace with actual Stripe price ID
    },
    limits: {
      daily: 25,
      monthly: 250,
      burst: {
        perMinute: 20,
      },
    },
    features: [
      "Everything in Starter",
      "Up to 25 listings per day",
      "Priority processing",
    ],
  },

  business: {
    id: "business",
    name: "business",
    displayName: "Business",
    description: "For resellers and high-volume sellers",
    monthlyPrice: 19.99,
    stripe: {
      productId: "prod_T5HM9khIl1EvUA", // Replace with actual Stripe product ID
      priceId: "price_1S96oFP5rNq9hGDSPZ1RpKHJ", // Replace with actual Stripe price ID
    },
    limits: {
      daily: 60,
      monthly: 600,
      burst: {
        perMinute: 30,
      },
    },
    features: [
      "Everything in Pro",
      "Up to 60 listings per day",
      "Dedicated support",
      "Highest daily limits",
    ],
  },
};

export type SellerInterval = "monthly" | "annual";
export function sellerPriceId(tier: string, interval: SellerInterval) {
  return process.env[
    `STRIPE_SELLER_${tier.toUpperCase()}_${interval.toUpperCase()}_PRICE_ID`
  ]?.trim();
}
export function identifySellerPrice(id?: string | null) {
  if (!id || typeof process === "undefined" || isReservedPrice(id)) return null;
  let match: { tier: "starter" | "pro"; interval: SellerInterval } | null =
    null;
  for (const tier of ["starter", "pro"] as const) {
    for (const interval of ["monthly", "annual"] as const) {
      if (sellerPriceId(tier, interval) !== id) continue;
      if (match) throw new Error("Ambiguous seller subscription price");
      match = { tier, interval };
    }
  }
  return match;
}

// A misconfigured deployment must never reclassify an existing subscription.
export function isReservedPrice(id: string) {
  return (
    Object.values(PRE_SELLER_TIERS).some((t) => t.stripe.priceId === id) ||
    OLD_CREDIT_PACK_CONFIGS.some((p) => p.stripePriceId === id) ||
    process.env.STRIPE_CREDIT_PACK_PRICE_ID?.trim() === id ||
    isCustomBusinessStripePriceId(id)
  );
}
export function sellerTier(
  tier: "starter" | "pro",
  interval: SellerInterval,
): TierConfig {
  const base = PRE_SELLER_TIERS[tier];
  const annual = interval === "annual";
  const monthly = tier === "starter" ? (annual ? 30 : 25) : annual ? 275 : 250;
  return {
    ...base,
    monthlyPrice:
      tier === "starter"
        ? annual
          ? 29.99 / 12
          : 3.99
        : annual
          ? 99.99 / 12
          : 11.99,
    stripe: {
      ...base.stripe,
      priceId:
        typeof process !== "undefined"
          ? sellerPriceId(tier, interval) || ""
          : "",
    },
    limits: { ...base.limits, daily: monthly, monthly },
    features: [
      "Titles and descriptions from photos",
      "AI model photos for clothing",
      "Batch drafts",
    ],
  };
}
export const TIER_CONFIGS: Record<TierKey, TierConfig> = {
  ...PRE_SELLER_TIERS,
  starter: sellerTier("starter", "monthly"),
  pro: sellerTier("pro", "monthly"),
};

// Existing active paid subscribers at migration time keep these limits until
// they change tier or resubscribe after canceling.
export const LEGACY_TIER_CONFIGS: Record<TierKey, TierConfig> = {
  ...PRE_SELLER_TIERS,
  starter: {
    ...PRE_SELLER_TIERS.starter,
    limits: { daily: 15, monthly: 300, burst: { perMinute: 20 } },
    features: [
      "AI-generated titles and descriptions",
      "Priority support",
      "Up to 15 listings per day",
    ],
  },
  pro: {
    ...PRE_SELLER_TIERS.pro,
    limits: { daily: 40, monthly: 800, burst: { perMinute: 20 } },
    features: [
      "Everything in Starter",
      "Up to 40 listings per day",
      "Priority processing",
    ],
  },
  business: {
    ...PRE_SELLER_TIERS.business,
    limits: { daily: 75, monthly: 1500, burst: { perMinute: 30 } },
    features: [
      "Everything in Pro",
      "Up to 75 listings per day",
      "Dedicated support",
      "Highest daily limits",
    ],
  },
};

// Compatibility mode preserves the old public limits for explicit rollbacks.
// Active legacy subscribers still keep legacy paid limits in current mode.
export const COMPATIBILITY_TIER_CONFIGS: Record<TierKey, TierConfig> = {
  ...LEGACY_TIER_CONFIGS,
  free: {
    ...PRE_SELLER_TIERS.free,
    description: "Get a taste of AutoLister AI",
    limits: {
      daily: 2,
      monthly: 8,
      burst: {
        perMinute: 20,
      },
    },
    features: ["AI-generated titles and descriptions", "Basic support"],
  },
};

export function getTierConfigForProfile(
  profile: EntitlementProfile,
  pricingLimitsMode: PricingLimitsMode = getPricingLimitsMode(),
): TierConfig {
  const tier = getEffectiveTier(profile);
  if (tier === "free" && pricingLimitsMode === "current") {
    const limit = profile.free_trial_limit ?? FREE_LIFETIME_LIMIT;
    return {
      ...TIER_CONFIGS.free,
      limits: { ...TIER_CONFIGS.free.limits, daily: limit, monthly: limit },
    };
  }
  if (
    (tier === "starter" || tier === "pro") &&
    (profile.seller_interval === "annual" ||
      profile.seller_interval === "monthly")
  )
    return sellerTier(tier, profile.seller_interval);
  if (pricingLimitsMode === "legacy") {
    return COMPATIBILITY_TIER_CONFIGS[tier] || COMPATIBILITY_TIER_CONFIGS.free;
  }

  const source =
    hasPaidEntitlementStatus(profile.subscription_status) &&
    profile.is_legacy_plan
      ? LEGACY_TIER_CONFIGS
      : PRE_SELLER_TIERS;

  return source[tier] || TIER_CONFIGS.free;
}

export function hasUnlimitedDailyLimit(
  profile: EntitlementProfile,
  pricingLimitsMode: PricingLimitsMode = getPricingLimitsMode(),
): boolean {
  const tier = getEffectiveTier(profile);
  if (tier !== "business") return tier !== "free" && !!profile.seller_interval;

  return (
    pricingLimitsMode === "legacy" ||
    (hasPaidEntitlementStatus(profile.subscription_status) &&
      Boolean(profile.is_legacy_plan))
  );
}

// Future expansion ready
export const ENTERPRISE_TIER = {
  // Custom pricing, dedicated infrastructure, SLA, etc.
};

function getPositiveIntegerEnv(name: string, fallback: number): number {
  const value = Number.parseInt(process.env[name] || "", 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function getPositiveNumberEnv(name: string, fallback: number): number {
  const value = Number.parseFloat(process.env[name] || "");
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function getCustomBusinessPriceIds(): string[] {
  return (process.env.STRIPE_CUSTOM_BUSINESS_PRICE_IDS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

export function isCustomBusinessStripePriceId(
  priceId?: string | null,
): boolean {
  if (!priceId) return false;
  return getCustomBusinessPriceIds().includes(priceId);
}

export function getCustomBusinessEntitlementForStripePriceId(
  priceId?: string | null,
): CustomBusinessEntitlement | null {
  if (!isCustomBusinessStripePriceId(priceId)) return null;

  return getCustomBusinessEntitlementDefaults();
}

export function getCustomBusinessEntitlementDefaults(): CustomBusinessEntitlement {
  return {
    tier: "business",
    monthlyPriceEur: getPositiveNumberEnv(
      "CUSTOM_BUSINESS_MONTHLY_PRICE_EUR",
      34.99,
    ),
    dailyLimit: getPositiveIntegerEnv("CUSTOM_BUSINESS_DAILY_LIMIT", 100),
    monthlyLimit: getPositiveIntegerEnv("CUSTOM_BUSINESS_MONTHLY_LIMIT", 1000),
    reason: "Custom Business setup",
  };
}

// Helper functions for working with tiers
export function getTierByStripeProductId(productId: string): TierConfig | null {
  for (const tierConfig of Object.values(PRE_SELLER_TIERS)) {
    if (tierConfig.stripe.productId === productId) {
      return tierConfig;
    }
  }
  return null;
}

export function getTierByStripePriceId(priceId: string): TierConfig | null {
  const seller = identifySellerPrice(priceId);
  if (seller) return sellerTier(seller.tier, seller.interval);
  if (isCustomBusinessStripePriceId(priceId)) {
    return TIER_CONFIGS.business;
  }

  for (const tierConfig of Object.values(PRE_SELLER_TIERS)) {
    if (tierConfig.stripe.priceId === priceId) {
      return tierConfig;
    }
  }
  return null;
}

export function getAllPaidTiers(): TierConfig[] {
  return Object.values(TIER_CONFIGS).filter(
    (tier) => tier.id === "starter" || tier.id === "pro",
  );
}
