import { checkoutTimeZone } from "../../utils/checkoutTimeZone";
import { fetchMobileJson } from "./api.js";
import { loadUsage, type MobileUsage } from "./generationClient.js";
import { getMobileUtmParameters, trackMobileEvent } from "./analytics.js";
import {
  getCreditPackConfig,
  type CreditPackId,
} from "../../../utils/tierConfig";

export const MOBILE_BILLING_CLIENT = "mobile_web" as const;

/** Keep the current local editor when Stripe returns to the same browser tab. */
export function rememberMobileBillingReturn(userId: string): void {
  try {
    const view = window.history.state?.draftWorkspace;
    if (view?.owner === userId)
      sessionStorage.setItem(
        `autolister.mobile.billing.return.${userId}`,
        JSON.stringify(view),
      );
  } catch {}
}

export function restoreMobileBillingReturn(userId: string): boolean {
  try {
    const key = `autolister.mobile.billing.return.${userId}`;
    const view = JSON.parse(sessionStorage.getItem(key) || "null");
    sessionStorage.removeItem(key);
    if (view?.owner !== userId) return false;
    window.history.replaceState(
      { ...window.history.state, draftWorkspace: view },
      "",
      window.location.href,
    );
    return true;
  } catch {}
  return false;
}

export type MobileBillingTier = "starter" | "pro" | "business" | "credit_pack";

export type ListingField = "title" | "description";

export interface MobileBillingSession {
  url: string;
  mode?: "checkout" | "portal";
  reason?: string;
}

const BILLING_TIERS = new Set<MobileBillingTier>([
  "starter",
  "pro",
  "business",
  "credit_pack",
]);

function copyWithExecCommand(text: string): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "-9999px";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
  }
}

/** Copy the exact editable value, including every description line break. */
export async function copyListingField(
  field: ListingField,
  text: string,
): Promise<boolean> {
  if (
    (field !== "title" && field !== "description") ||
    typeof text !== "string"
  )
    return false;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the older user-gesture-compatible copy path.
  }
  return copyWithExecCommand(text);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseBillingSession(value: unknown): MobileBillingSession {
  if (!isRecord(value) || typeof value.url !== "string") {
    throw new Error("billing_invalid_response");
  }

  let url: URL;
  try {
    url = new URL(value.url);
  } catch {
    throw new Error("billing_invalid_response");
  }
  if (url.protocol !== "https:" || !/(^|\.)stripe\.com$/i.test(url.hostname)) {
    throw new Error("billing_invalid_response");
  }

  return {
    url: url.toString(),
    ...(value.mode === "checkout" || value.mode === "portal"
      ? { mode: value.mode }
      : {}),
    ...(typeof value.reason === "string" ? { reason: value.reason } : {}),
  };
}

function assertBillingTier(tier: string): asserts tier is MobileBillingTier {
  if (!BILLING_TIERS.has(tier as MobileBillingTier)) {
    throw new Error("invalid_billing_tier");
  }
}

/** Track API handoff, not proof that Stripe loaded or a payment succeeded. */
async function trackedBillingRequest(
  checkoutKind: "subscription" | "credits" | "portal",
  context: Record<string, unknown>,
  request: () => Promise<unknown>,
): Promise<MobileBillingSession> {
  const tracking = {
    ...context,
    checkoutKind,
    operationId: crypto.randomUUID(),
  };
  void trackMobileEvent(
    checkoutKind === "portal" ? "billing_portal_start" : "checkout_start",
    tracking,
  );
  try {
    const session = parseBillingSession(await request());
    void trackMobileEvent(
      checkoutKind === "portal" || session.mode === "portal"
        ? "billing_portal_opened"
        : "checkout_opened",
      tracking,
    );
    return session;
  } catch (error) {
    void trackMobileEvent("checkout_failed", {
      ...tracking,
      stage: "checkout_requested",
      errorCode: "checkout_unavailable",
    });
    throw error;
  }
}

/**
 * Ask the bearer-owned API to create checkout. The browser never sends an
 * email, profile ID, Stripe ID, or return URL. The API derives ownership and
 * the approved return URL from the bearer token and request origin.
 */
export async function startMobileCheckout(
  tier: MobileBillingTier,
  expectedUserId?: string,
  context: Record<string, unknown> = {},
  offerToken?: string,
  interval: "monthly" | "annual" = "monthly",
): Promise<MobileBillingSession> {
  assertBillingTier(tier);
  return trackedBillingRequest(
    tier === "credit_pack" ? "credits" : "subscription",
    { ...context, tier },
    () =>
      fetchMobileJson<unknown>(
        "/api/stripe/create-checkout",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Autolister-Client": MOBILE_BILLING_CLIENT,
          },
          body: JSON.stringify({
            tier,
            interval,
            timeZone: checkoutTimeZone(),
            catalog: "seller_v2",
            source: MOBILE_BILLING_CLIENT,
            utm: getMobileUtmParameters(),
            ...(offerToken ? { offerToken } : {}),
          }),
        },
        { retryOn401: true, ...(expectedUserId ? { expectedUserId } : {}) },
      ),
  );
}

/** Open credit checkout while retaining the current account ownership guard. */
export async function startMobileCreditCheckout(
  packId: CreditPackId,
  expectedUserId?: string,
  context: Record<string, unknown> = {},
): Promise<MobileBillingSession> {
  if (!getCreditPackConfig(packId)) throw new Error("invalid_credit_pack");
  return trackedBillingRequest("credits", { ...context, packId }, () =>
    fetchMobileJson<unknown>(
      "/api/stripe/create-credit-checkout",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Autolister-Client": MOBILE_BILLING_CLIENT,
        },
        body: JSON.stringify({
          packId,
          ...(packId === "credits_10" || packId === "credits_30"
            ? { catalog: "seller_v2" }
            : {}),
          source: MOBILE_BILLING_CLIENT,
          utm: getMobileUtmParameters(),
        }),
      },
      { retryOn401: true, ...(expectedUserId ? { expectedUserId } : {}) },
    ),
  );
}

/** Open the existing Stripe customer portal for the current bearer user. */
export async function openMobilePortal(
  expectedUserId?: string,
): Promise<MobileBillingSession> {
  return trackedBillingRequest("portal", { target: "manage" }, () =>
    fetchMobileJson<unknown>(
      "/api/stripe/create-portal",
      {
        method: "POST",
        headers: { "X-Autolister-Client": MOBILE_BILLING_CLIENT },
      },
      { retryOn401: true, ...(expectedUserId ? { expectedUserId } : {}) },
    ),
  );
}

export interface RefreshAfterCheckoutOptions {
  attempts?: number;
  delaysMs?: readonly number[];
  expectedUserId?: string;
  batch?: { credits: number; signal: AbortSignal };
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * The redirect can beat the webhook. A credit-blocked queue has a known
 * threshold. Other purchases may already have a usable balance before payment.
 */
export async function refreshAfterCheckout(
  options: RefreshAfterCheckoutOptions = {},
): Promise<MobileUsage> {
  const { batch, expectedUserId } = options;
  const maxAttempts = batch ? 19 : 4;
  const requestedAttempts = Number(options.attempts ?? maxAttempts);
  const attempts = Number.isFinite(requestedAttempts)
    ? Math.max(1, Math.min(maxAttempts, Math.floor(requestedAttempts)))
    : maxAttempts;
  const delays = options.delaysMs ?? [250, 750, 1500, 3000, 5000];
  const deadline = batch ? AbortSignal.timeout(75000) : undefined;
  let previouslyBlocked = false;
  let lastError: unknown;
  let latestUsage: MobileUsage | null = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (batch?.signal.aborted || deadline?.aborted) break;
    try {
      latestUsage = await loadUsage(expectedUserId, deadline);
      if (!batch && latestUsage.canGenerate === true && previouslyBlocked)
        return latestUsage;
      if (latestUsage.canGenerate === false) previouslyBlocked = true;
      if (batch) {
        const remaining = latestUsage.remaining?.generations;
        if (
          latestUsage.canGenerate === true &&
          typeof remaining === "number" &&
          remaining >= batch.credits
        )
          return latestUsage;
      }
    } catch (error) {
      if ((error as { status?: number })?.status === 401) throw error;
      lastError = error;
    }
    if (batch?.signal.aborted || deadline?.aborted) break;
    const delay = Math.max(
      0,
      delays[attempt] ?? delays[delays.length - 1] ?? 0,
    );
    if (attempt < attempts - 1 && delay) await wait(delay);
  }

  if (latestUsage) return latestUsage;
  throw lastError instanceof Error
    ? lastError
    : new Error("usage_refresh_failed");
}

export function isMobileBillingTier(value: string): value is MobileBillingTier {
  return BILLING_TIERS.has(value as MobileBillingTier);
}
