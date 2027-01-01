// api/stripe/create-checkout.ts
import type { VercelRequest, VercelResponse } from "@vercel/node";
import Stripe from "stripe";
import {
  AUTOLISTER_CHECKOUT_BRANDING,
  AUTOLISTER_CREDIT_PAYMENT_DATA,
} from "../../utils/stripeCheckoutBranding";
import { subscriptionTimeZone } from "../../utils/billingTime";
import { getSubscriptionCheckoutDisclosure } from "../../utils/subscriptionDisclosure";
import { supabase } from "../../utils/supabaseClient";
import {
  sellerTier,
  PRE_SELLER_TIERS,
  OLD_CREDIT_PACK_CONFIG as CREDIT_PACK_CONFIG,
  PRO_INTRO_PERCENT_OFF,
  proIntroPriceCents,
  TIER_CONFIGS,
} from "../../utils/tierConfig";
import { handleCheckoutCors } from "../../utils/checkoutCors";
import { prepareMemberCheckout } from "../../utils/guestCheckout";
import {
  createBillingPortalSessionForProfile,
  findManageableBillingByEmail,
  findManageableBillingByEmailStrict,
  findManageableSubscriptionForCustomer,
  STRIPE_BILLING_PORTAL_LOGIN_URL,
} from "../../utils/stripeBillingPortal";
import { reportCriticalEndpointFailure } from "../../utils/criticalEndpointAlert";
import { LIMIT_FOLLOWUP_COUPON_CODE } from "../../utils/limitFollowupEligibility";
import { verifyPricingOfferToken } from "../../utils/pricingOfferToken";
import { hasPaidEntitlementStatus } from "../../src/utils/subscriptionStatus";
import {
  getMobileCustomerIdempotencyKey,
  getMobileCheckoutUrls,
  getMobilePortalReturnUrl,
  isConfirmedMissingStripeCustomerError,
  isDeletedStripeCustomer,
  MobileBillingRequestError,
  resolveMobileBillingProfile,
} from "../../utils/mobileCheckout";
import {
  getMobileWebClient,
  isMobileWebEnabled,
  MOBILE_WEB_CLIENT,
  MOBILE_WEB_DISABLED_RESPONSE,
} from "../../utils/mobileWeb";

import { checkedSellerPrice, sellerSession } from "../../utils/sellerCheckout";
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {});

const SUCCESS_URL = process.env.STRIPE_SUCCESS_URL!;
const CANCEL_URL = process.env.STRIPE_CANCEL_URL!;
const PAID_TIERS = new Set(["starter", "pro", "business"]);
const UNINSTALL_COUPON_CODE = "LISTFASTER20";

function isUuid(value: unknown) {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function pricingOfferError(message: string) {
  const error = new Error(message);
  error.name = "PricingOfferError";
  return error;
}

function isMobileWebRequest(req: VercelRequest) {
  const value = req.headers?.["x-autolister-client"];
  const client = Array.isArray(value) ? value[0] : value;
  return getMobileWebClient(client) === MOBILE_WEB_CLIENT;
}

function sanitizeMobileRef(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function getRequestOrigin(req: VercelRequest) {
  const value = req.headers?.origin;
  return Array.isArray(value) ? value[0] : value;
}

async function getOfferPromotion(
  email: string,
  tier: string,
  offerToken?: string,
  verifyIntro = false,
) {
  if (!offerToken) return null;

  let offer;
  try {
    offer = verifyPricingOfferToken(offerToken);
  } catch (error: any) {
    throw pricingOfferError(error?.message || "Offer is no longer available.");
  }
  if (offer.email.toLowerCase() !== email.trim().toLowerCase()) {
    throw pricingOfferError("Offer does not match this account.");
  }
  if (offer.targetTier !== tier) {
    throw pricingOfferError("Offer does not match this plan.");
  }
  if (!offer.couponCode) return null;

  const promotionCodes = await stripe.promotionCodes.list({
    code: offer.couponCode,
    active: true,
    limit: 1,
  });
  const promotionCode = promotionCodes.data[0];
  if (!promotionCode) {
    throw pricingOfferError("Offer is no longer available.");
  }

  const proIntro =
    verifyIntro &&
    tier === "pro" &&
    offer.couponCode === LIMIT_FOLLOWUP_COUPON_CODE;
  if (proIntro) {
    const coupon = promotionCode.coupon;
    if (
      coupon.percent_off !== PRO_INTRO_PERCENT_OFF ||
      !(
        coupon.duration === "once" ||
        (coupon.duration === "repeating" && coupon.duration_in_months === 1)
      )
    ) {
      throw pricingOfferError(
        "The advertised Pro discount is unavailable. Please try again later.",
      );
    }
  }
  return { id: promotionCode.id, proIntro };
}

function verifyProIntroTotal(session: Stripe.Checkout.Session) {
  const monthly = PRE_SELLER_TIERS.pro.monthlyPrice;
  const subtotal = Math.round(monthly * 100);
  const firstMonth = proIntroPriceCents(monthly);
  if (
    session.currency !== "eur" ||
    session.amount_subtotal !== subtotal ||
    session.amount_total !== firstMonth ||
    session.total_details?.amount_discount !== subtotal - firstMonth
  ) {
    throw new Error("Stripe checkout did not match the advertised Pro price.");
  }
}

async function getUninstallPromotionCodeId(
  source?: string,
  couponCode?: string,
) {
  if (source !== "uninstall_page" || couponCode !== UNINSTALL_COUPON_CODE) {
    return null;
  }

  const promotionCodes = await stripe.promotionCodes.list({
    code: UNINSTALL_COUPON_CODE,
    active: true,
    limit: 1,
  });
  return promotionCodes.data[0]?.id || null;
}

async function resolveCheckoutEmail(email?: string, userId?: string) {
  if (email && typeof email === "string" && email.includes("@")) {
    return email.trim().toLowerCase();
  }

  if (!isUuid(userId)) {
    return "";
  }

  const { data: profile, error } = await supabase
    .from("profiles")
    .select("id, email")
    .eq("id", userId)
    .single();

  if (error || !profile?.email) {
    return "";
  }

  return String(profile.email).trim().toLowerCase();
}

// The native plan column is installed only at billing activation. A pause in
// new sales must still protect existing subscribers, including cancellation
// through the end of the paid period. Only store settlement clears the link.
async function checkNativeSubscription(
  owner: { id: string } | { email: string },
) {
  if (
    !process.env.NATIVE_STORE_MODE?.trim() &&
    process.env.NATIVE_STORE_SALES_ENABLED !== "true"
  )
    return;

  const unavailable = new MobileBillingRequestError(
    503,
    "Could not check your subscription. Try again.",
    "service_unavailable",
  );
  try {
    const lookup = async (columns: string) => {
      const query = supabase.from("profiles").select(columns);
      return "id" in owner
        ? await query.eq("id", owner.id).single<Record<string, unknown>>()
        : await query
            .ilike("email", owner.email.replace(/[\\%_]/g, "\\$&"))
            .maybeSingle<Record<string, unknown>>();
    };
    let { data, error } = await lookup("id, email, native_plan_id");
    // During rollout only a missing column permits a second lookup. A timeout,
    // access failure or ambiguous account must never authorize a second charge.
    const legacy =
      error?.code === "42703" && /\bnative_plan_id\b/.test(error.message);
    if (legacy) {
      ({ data, error } = await lookup(
        "id,email,subscription_status,subscription_tier,stripe_customer_id,stripe_subscription_id,paid_access_expires_at,current_period_end",
      ));
    }
    if (error !== null) throw unavailable;
    // Public pricing also supports a new email without a profile.
    if ("email" in owner && data === null) return;
    if (
      !data ||
      ("id" in owner
        ? data.id !== owner.id
        : typeof data.email !== "string" ||
          data.email.trim().toLowerCase() !== owner.email)
    )
      throw unavailable;
    if (legacy) {
      // Known Stripe subscribers still need their existing billing portal.
      if (
        typeof data.subscription_status === "string" &&
        hasPaidEntitlementStatus(data.subscription_status) &&
        typeof data.subscription_tier === "string" &&
        data.subscription_tier &&
        data.subscription_tier !== "free" &&
        typeof data.stripe_customer_id === "string" &&
        data.stripe_customer_id.startsWith("cus_") &&
        typeof data.stripe_subscription_id === "string" &&
        data.stripe_subscription_id.startsWith("sub_")
      )
        return;
      if (
        data.subscription_status === "free" &&
        data.subscription_tier === "free" &&
        data.stripe_subscription_id === null &&
        data.paid_access_expires_at === null &&
        data.current_period_end === null
      )
        return;
      throw unavailable;
    }
    if (data.native_plan_id === null) return;
    if (!isUuid(data.native_plan_id)) throw unavailable;
  } catch {
    throw unavailable;
  }
  throw new MobileBillingRequestError(
    409,
    "You already have a subscription.",
    "purchase_exists",
  );
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!(await handleCheckoutCors(req, res))) return;

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  if (isMobileWebRequest(req) && !isMobileWebEnabled()) {
    return res.status(404).json(MOBILE_WEB_DISABLED_RESPONSE);
  }

  let alertContext: {
    userId?: string;
    tier?: string;
    source?: string;
  } = {};

  try {
    const seller = req.body?.catalog === "seller_v2";
    const interval = req.body?.interval ?? "monthly";
    if (
      (req.body?.catalog !== undefined && !seller) ||
      (seller &&
        (!["starter", "pro"].includes(req.body.tier) ||
          !["annual", "monthly"].includes(interval) ||
          req.body.offerToken)) ||
      (!seller && req.body?.interval != null)
    )
      return res.status(400).json({ error: "Invalid plan or interval." });
    if (isMobileWebRequest(req)) {
      const profile = await resolveMobileBillingProfile(req);
      const body = (req.body || {}) as {
        tier?: unknown;
        offerToken?: unknown;
        utm?: unknown;
      };
      const tier = body.tier;
      const creditPack = tier === "credit_pack";
      alertContext = {
        userId: profile.id,
        tier: typeof tier === "string" ? tier : undefined,
        source: "mobile_web",
      };

      if (
        typeof tier !== "string" ||
        (!creditPack &&
          (!PAID_TIERS.has(tier) ||
            !Object.prototype.hasOwnProperty.call(TIER_CONFIGS, tier)))
      ) {
        return res.status(400).json({ error: "Invalid tier specified." });
      }

      if (!creditPack) await checkNativeSubscription({ id: profile.id });
      const tierKey = tier as keyof typeof TIER_CONFIGS;
      const priceId = seller
        ? await checkedSellerPrice(stripe, tier, interval)
        : creditPack
          ? process.env.STRIPE_CREDIT_PACK_PRICE_ID
          : PRE_SELLER_TIERS[tierKey].stripe.priceId;
      if (!priceId) throw new Error("Stripe price is not configured.");
      const offerToken =
        !creditPack && typeof body.offerToken === "string"
          ? body.offerToken
          : undefined;
      const utm =
        body.utm && typeof body.utm === "object"
          ? (body.utm as Record<string, unknown>)
          : {};

      let promotion;
      try {
        promotion = await getOfferPromotion(
          profile.email,
          tier,
          offerToken,
          true,
        );
      } catch (offerErr: any) {
        if (offerErr?.name === "PricingOfferError") {
          return res.status(400).json({
            error: offerErr.message || "Offer is no longer available.",
          });
        }
        throw offerErr;
      }

      const guard = await prepareMemberCheckout(
        stripe,
        profile.email,
        creditPack,
      );
      if (!guard) return res.status(409).json({ code: "purchase_exists" });
      let customerId = profile.stripe_customer_id;
      let existingCustomer: Stripe.Customer | Stripe.DeletedCustomer | null =
        null;
      let replacementForCustomerId: string | null = null;
      let activeSubscriptionId: string | null = null;
      if (
        hasPaidEntitlementStatus(profile.subscription_status) &&
        profile.subscription_tier !== "free" &&
        profile.stripe_subscription_id
      ) {
        activeSubscriptionId = profile.stripe_subscription_id;
      }

      if (!customerId) {
        const recoveredBilling = await findManageableBillingByEmailStrict(
          stripe,
          profile.email,
        );
        // A guest may still be using this subscription on another device.
        // Let verified recovery transfer both Stripe IDs and the usage state.
        if (
          !creditPack &&
          recoveredBilling &&
          (recoveredBilling.guest || !profile.hasVerifiedEmail)
        ) {
          return res.status(200).json({
            url: STRIPE_BILLING_PORTAL_LOGIN_URL,
            mode: "portal",
            reason: "existing_active_subscription",
          });
        }
        if (
          recoveredBilling &&
          !recoveredBilling.guest &&
          profile.hasVerifiedEmail
        ) {
          customerId = recoveredBilling.customerId;
          activeSubscriptionId = recoveredBilling.subscriptionId;
          const { error: repairError } = await supabase
            .from("profiles")
            .update({ stripe_customer_id: customerId })
            .eq("id", profile.id);
          if (repairError) {
            throw new Error(
              "Could not save the recovered Stripe customer for this account.",
            );
          }
        }
      }

      if (customerId) {
        try {
          existingCustomer = await stripe.customers.retrieve(customerId);
          if (isDeletedStripeCustomer(existingCustomer)) {
            replacementForCustomerId = customerId;
            customerId = null;
            activeSubscriptionId = null;
          }
        } catch (stripeErr: any) {
          if (!isConfirmedMissingStripeCustomerError(stripeErr)) {
            throw stripeErr;
          }
          replacementForCustomerId = customerId;
          console.warn(
            "Stored mobile customer not found, will create new:",
            stripeErr?.message || stripeErr,
          );
          customerId = null;
          activeSubscriptionId = null;
        }
      }

      if (!creditPack && customerId && !activeSubscriptionId) {
        const manageableSubscription =
          await findManageableSubscriptionForCustomer(stripe, customerId);
        if (manageableSubscription) {
          activeSubscriptionId = manageableSubscription.id;
        }
      }

      if (
        !creditPack &&
        customerId &&
        existingCustomer &&
        activeSubscriptionId
      ) {
        const portalSession = profile.hasVerifiedEmail
          ? await createBillingPortalSessionForProfile({
              stripe,
              profileId: profile.id,
              email: profile.email,
              customer: existingCustomer,
              subscriptionId: activeSubscriptionId,
              updateSubscription: true,
              returnUrl: getMobilePortalReturnUrl(getRequestOrigin(req)),
              context: "create_checkout_mobile_active_subscriber_guard",
            })
          : { url: STRIPE_BILLING_PORTAL_LOGIN_URL };

        return res.status(200).json({
          url: portalSession.url,
          mode: "portal",
          reason: "existing_active_subscription",
        });
      }

      if (!customerId) {
        const newCustomer = await stripe.customers.create(
          {
            email: profile.email,
            metadata: { source: "mobile_web" },
          },
          {
            idempotencyKey: getMobileCustomerIdempotencyKey(
              profile.id,
              replacementForCustomerId,
            ),
          },
        );
        customerId = newCustomer.id;

        const { error: updateErr } = await supabase
          .from("profiles")
          .update({ stripe_customer_id: customerId })
          .eq("id", profile.id);

        if (updateErr) {
          console.error(
            "Error saving new mobile stripe_customer_id:",
            updateErr,
          );
          throw new Error(
            "Could not save the Stripe customer for this account.",
          );
        }
      }

      const express = seller && req.body.express === true;
      const session = await sellerSession(
        stripe,
        {
          ...AUTOLISTER_CHECKOUT_BRANDING,
          ...(creditPack
            ? {
                payment_intent_data: {
                  ...AUTOLISTER_CREDIT_PAYMENT_DATA,
                  description: `AutoLister AI - ${CREDIT_PACK_CONFIG.displayName} (one-time purchase)`,
                  metadata: {
                    purchase_type: "credit_pack",
                    pack_id: CREDIT_PACK_CONFIG.id,
                    credits: String(CREDIT_PACK_CONFIG.credits),
                    profile_id: profile.id,
                  },
                },
              }
            : {}),
          ...(creditPack ? {} : getSubscriptionCheckoutDisclosure(interval)),
          ...(creditPack ? {} : subscriptionTimeZone(req.body.timeZone)),
          mode: creditPack ? "payment" : "subscription",
          line_items: [{ price: priceId, quantity: 1 }],
          customer: customerId,
          success_url: getMobileCheckoutUrls({
            origin: getRequestOrigin(req),
            status: "success",
          }),
          cancel_url: getMobileCheckoutUrls({
            origin: getRequestOrigin(req),
            status: "cancel",
          }),
          ...(promotion
            ? { discounts: [{ promotion_code: promotion.id }] }
            : { allow_promotion_codes: true }),
          metadata: {
            ...(creditPack
              ? {}
              : getSubscriptionCheckoutDisclosure(interval).metadata),
            source: "mobile_web",
            ...(seller
              ? {
                  seller_credits: String(
                    sellerTier(tier as "starter" | "pro", interval).limits
                      .monthly,
                  ),
                }
              : {}),
            tier,
            ...(creditPack
              ? {
                  purchase_type: "credit_pack",
                  pack_id: CREDIT_PACK_CONFIG.id,
                  credits: String(CREDIT_PACK_CONFIG.credits),
                  profile_id: profile.id,
                }
              : {}),
            utm_source:
              typeof utm.utm_source === "string" ? utm.utm_source : "",
            utm_medium:
              typeof utm.utm_medium === "string" ? utm.utm_medium : "",
            utm_campaign:
              typeof utm.utm_campaign === "string" ? utm.utm_campaign : "",
            utm_content:
              typeof utm.utm_content === "string" ? utm.utm_content : "",
            ref: sanitizeMobileRef(utm.ref),
            utm_term: typeof utm.utm_term === "string" ? utm.utm_term : "",
          },
        },
        express,
      );
      if (promotion?.proIntro) verifyProIntroTotal(session);
      if (!(await guard.reserve(session)))
        return res.status(409).json({ code: "purchase_exists" });
      if (!(await guard.bind(session)))
        return res.status(503).json({ code: "service_unavailable" });
      if (express) {
        res.setHeader("Cache-Control", "private, no-store");
        return res.status(200).json({ clientSecret: session.client_secret });
      }

      return res.status(200).json({ url: session.url });
    }

    const {
      email: requestEmail,
      tier,
      source,
      utm,
      offerToken,
      couponCode,
      userId,
    } = req.body as {
      email?: string;
      tier: "starter" | "pro" | "business"; // No 'free' since it's not a paid tier
      source?: string;
      utm?: Record<string, string>;
      offerToken?: string;
      couponCode?: string;
      userId?: string;
    };
    alertContext = {
      tier,
      source,
      userId: isUuid(userId) ? userId : undefined,
    };

    // 1) Validate email
    const email = await resolveCheckoutEmail(requestEmail, userId);
    if (!email || typeof email !== "string" || !email.includes("@")) {
      return res.status(400).json({ error: "A valid email is required." });
    }

    // 2) Validate tier and get price ID
    if (!tier || !PAID_TIERS.has(tier) || !TIER_CONFIGS[tier]) {
      return res.status(400).json({ error: "Invalid tier specified." });
    }

    await checkNativeSubscription({ email });
    const tierConfig = PRE_SELLER_TIERS[tier];
    const priceId = seller
      ? await checkedSellerPrice(stripe, tier, interval)
      : tierConfig.stripe.priceId;
    let verifyExtensionIntro = false;
    let promotionCodeId: string | null = null;
    try {
      const offer = await getOfferPromotion(
        email,
        tier,
        offerToken,
        source === "extension_paywall",
      );
      verifyExtensionIntro = !!offer?.proIntro;
      promotionCodeId =
        offer?.id || (await getUninstallPromotionCodeId(source, couponCode));
    } catch (offerErr: any) {
      if (offerErr?.name === "PricingOfferError") {
        return res.status(400).json({
          error: offerErr.message || "Offer is no longer available.",
        });
      }
      throw offerErr;
    }

    // 3) Look up existing stripe_customer_id in Supabase
    const guard = await prepareMemberCheckout(stripe, email, false);
    if (!guard) return res.status(409).json({ code: "purchase_exists" });
    let customerId: string | null = null;
    let activeSubscriptionId: string | null = null;
    const { data: profileRow, error: profileLookupError } = await supabase
      .from("profiles")
      .select(
        "id, stripe_customer_id, stripe_subscription_id, subscription_status, subscription_tier",
      )
      .eq("email", email)
      .maybeSingle();
    if (profileLookupError) throw profileLookupError;

    if (profileRow) {
      alertContext.userId = profileRow.id;
      customerId = profileRow.stripe_customer_id;
      if (
        customerId &&
        hasPaidEntitlementStatus(profileRow.subscription_status) &&
        profileRow.subscription_tier &&
        profileRow.subscription_tier !== "free"
      ) {
        activeSubscriptionId = profileRow.stripe_subscription_id || null;
      }
    }

    // 4) If we have a customerId, verify it still exists in Stripe
    if (customerId) {
      try {
        const customer = await stripe.customers.retrieve(customerId);
        if (isDeletedStripeCustomer(customer)) {
          customerId = null;
          activeSubscriptionId = null;
        }
      } catch (stripeErr) {
        if (!isConfirmedMissingStripeCustomerError(stripeErr)) {
          throw stripeErr;
        }
        customerId = null;
        activeSubscriptionId = null;
      }
    }

    if (customerId && !activeSubscriptionId) {
      const manageableSubscription =
        await findManageableSubscriptionForCustomer(stripe, customerId);
      if (manageableSubscription) {
        activeSubscriptionId = manageableSubscription.id;
      }
    }

    if (!customerId) {
      const existingBilling = await findManageableBillingByEmail(stripe, email);
      if (existingBilling) {
        customerId = existingBilling.customerId;
        activeSubscriptionId = existingBilling.subscriptionId;
      }
    }

    // The legacy client supplies only an email. Stripe handles ownership
    // verification for its public sign-in page.
    if (customerId && activeSubscriptionId) {
      return res.status(200).json({
        url: STRIPE_BILLING_PORTAL_LOGIN_URL,
        mode: "portal",
        reason: "existing_active_subscription",
      });
    }

    // 5) If no valid customerId, create a new Stripe Customer
    if (!customerId) {
      const newCustomer = await stripe.customers.create({
        email,
        metadata: { source: "auto_lister_extension" },
      });
      customerId = newCustomer.id;

      if (profileRow?.id) {
        const { error: updateErr } = await supabase
          .from("profiles")
          .update({ stripe_customer_id: customerId })
          .eq("id", profileRow.id);
        if (updateErr) throw updateErr;
      }
    }

    // 6) Create Stripe Checkout Session using priceId and the validated customerId
    const session = await stripe.checkout.sessions.create({
      ...AUTOLISTER_CHECKOUT_BRANDING,
      ...getSubscriptionCheckoutDisclosure(interval),
      ...subscriptionTimeZone(req.body.timeZone),
      mode: "subscription",
      line_items: [
        {
          price: priceId,
          quantity: 1,
        },
      ],
      customer: customerId,
      success_url: `${SUCCESS_URL}?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${CANCEL_URL}?session_id={CHECKOUT_SESSION_ID}`,
      ...(promotionCodeId
        ? { discounts: [{ promotion_code: promotionCodeId }] }
        : { allow_promotion_codes: true }),
      metadata: {
        ...getSubscriptionCheckoutDisclosure(interval).metadata,
        ...(seller
          ? {
              seller_credits: String(
                sellerTier(tier as "starter" | "pro", interval).limits.monthly,
              ),
            }
          : {}),
        source: source || "unknown",
        tier,
        utm_source: utm?.utm_source || "",
        utm_medium: utm?.utm_medium || "",
        utm_campaign: utm?.utm_campaign || "",
        utm_content: utm?.utm_content || "",
        utm_term: utm?.utm_term || "",
      },
    });

    if (verifyExtensionIntro) verifyProIntroTotal(session);
    if (!(await guard.reserve(session)))
      return res.status(409).json({ code: "purchase_exists" });
    if (!(await guard.bind(session)))
      return res.status(503).json({ code: "service_unavailable" });
    return res.status(200).json({ url: session.url });
  } catch (err: any) {
    if (err instanceof MobileBillingRequestError) {
      return res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
      });
    }

    console.error("❌ create-checkout error:", err);
    reportCriticalEndpointFailure({
      error: err,
      endpoint: "/api/stripe/create-checkout",
      status: 500,
      userId: alertContext.userId,
      details: {
        tier: alertContext.tier,
        source: alertContext.source,
        error: err?.message || String(err),
        errorName: err?.name,
      },
    });
    return res.status(500).json({ error: err.message });
  }
}
