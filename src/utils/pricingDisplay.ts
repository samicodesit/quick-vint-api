import {
  COMPATIBILITY_TIER_CONFIGS,
  CREDIT_PACK_CONFIG,
  FREE_LIFETIME_LIMIT,
  TIER_CONFIGS,
} from "../../utils/tierConfig.js";

export type PublicPricingDisplayMode = "legacy" | "current";
export { formatUnitPrice } from "./billingDisplay";

export type PricingDisplayLabels = {
  listingsPerDay: string;
  listingsPerMonth: string;
  noDailyLimit: string;
  lifetimeListings?: string;
};

const ENGLISH_LABELS: PricingDisplayLabels = {
  listingsPerDay: "/ day",
  listingsPerMonth: "/ month",
  noDailyLimit: "No Daily Limit",
};

function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

export function getPublicPricingDisplayMode(
  value?: string,
): PublicPricingDisplayMode {
  return value === "legacy" ? "legacy" : "current";
}

export function getPricingDisplay(
  value?: string,
  labels: PricingDisplayLabels = ENGLISH_LABELS,
) {
  const mode = getPublicPricingDisplayMode(value);
  const isCurrent = mode === "current";
  const configs = isCurrent ? TIER_CONFIGS : COMPATIBILITY_TIER_CONFIGS;

  return {
    mode,
    isCurrent,
    creditPack: {
      credits: CREDIT_PACK_CONFIG.credits,
      priceLabel: `€${CREDIT_PACK_CONFIG.priceEur.toFixed(2)}`,
    },
    limits: isCurrent
      ? {
          freePrimaryValue: String(FREE_LIFETIME_LIMIT),
          freePrimaryLabel: ` ${labels.lifetimeListings || "lifetime listings"}`,
          freeSecondaryText: null,
          freeSecondaryValue: null,
          freeSecondaryLabel: "",
          starterDaily: labels.noDailyLimit,
          starterMonthly: formatNumber(configs.starter.limits.monthly),
          proDaily: labels.noDailyLimit,
          proMonthly: formatNumber(configs.pro.limits.monthly),
          businessDaily: formatNumber(configs.business.limits.daily),
          businessMonthly: formatNumber(configs.business.limits.monthly),
        }
      : {
          freePrimaryValue: formatNumber(configs.free.limits.daily),
          freePrimaryLabel: ` ${labels.listingsPerDay}`,
          freeSecondaryText: null,
          freeSecondaryValue: formatNumber(configs.free.limits.monthly),
          freeSecondaryLabel: ` ${labels.listingsPerMonth}`,
          starterDaily: formatNumber(configs.starter.limits.daily),
          starterMonthly: formatNumber(configs.starter.limits.monthly),
          proDaily: formatNumber(configs.pro.limits.daily),
          proMonthly: formatNumber(configs.pro.limits.monthly),
          businessDaily: labels.noDailyLimit,
          businessMonthly: formatNumber(configs.business.limits.monthly),
        },
  };
}

export function getPricingGuideCopy(value?: string) {
  const mode = getPublicPricingDisplayMode(value);
  const isCurrent = mode === "current";

  return {
    isCurrent,
    freePricingCopy: isCurrent
      ? "1 free listing"
      : "2 AI-generated descriptions per day",
    paidPricingCopy: isCurrent
      ? "25 credits per month on Starter or 250 on Pro, with extra credits on annual plans"
      : "15/day (Starter), 40/day (Pro), and 75/day (Business)",
  };
}

export function getPricingTermsCopy(value?: string) {
  const mode = getPublicPricingDisplayMode(value);
  const isCurrent = mode === "current";

  return {
    isCurrent,
    free: isCurrent
      ? "1 lifetime listing per account"
      : "2 listings per day, 8 listings per month",
    starter: isCurrent
      ? "25 credits per month, or 30 per month when billed yearly"
      : "15 listings per day, 300 per month",
    pro: isCurrent
      ? "250 credits per month, or 275 per month when billed yearly"
      : "40 listings per day, 800 per month",
    business: isCurrent
      ? "Existing subscriptions only"
      : "No daily limit, 1,500 per month",
  };
}
