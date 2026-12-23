// api/stripe/create-portal.ts
import type { VercelRequest, VercelResponse } from "@vercel/node";
import Stripe from "stripe";
import { supabase } from "../../utils/supabaseClient";
import { handleCheckoutCors } from "../../utils/checkoutCors";
import {
  createBillingPortalSessionForProfile,
  findManageableBillingByEmailStrict,
  findManageableSubscriptionForCustomer,
  STRIPE_BILLING_PORTAL_LOGIN_URL,
} from "../../utils/stripeBillingPortal";
import { reportCriticalEndpointFailure } from "../../utils/criticalEndpointAlert";
import {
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

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {});

function isMobileWebRequest(req: VercelRequest) {
  const value = req.headers?.["x-autolister-client"];
  const client = Array.isArray(value) ? value[0] : value;
  return getMobileWebClient(client) === MOBILE_WEB_CLIENT;
}

function getRequestOrigin(req: VercelRequest) {
  const value = req.headers?.origin;
  return Array.isArray(value) ? value[0] : value;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!(await handleCheckoutCors(req, res))) return;

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  res.setHeader("Cache-Control", "no-store");
  const isMobile = isMobileWebRequest(req);
  if (!isMobile && !req.headers?.authorization) {
    return res.status(200).json({ url: STRIPE_BILLING_PORTAL_LOGIN_URL });
  }

  if (isMobile && !isMobileWebEnabled()) {
    return res.status(404).json(MOBILE_WEB_DISABLED_RESPONSE);
  }

  let alertContext: {
    customerId?: string | null;
    subscriptionId?: string | null;
  } = {};

  try {
    const profile = await resolveMobileBillingProfile(req);
    if (!profile.hasVerifiedEmail) {
      return res.status(200).json({ url: STRIPE_BILLING_PORTAL_LOGIN_URL });
    }
    let customerId = profile.stripe_customer_id;
    let subscriptionId = profile.stripe_subscription_id;
    alertContext = { customerId, subscriptionId };

    if (!customerId) {
      const recoveredBilling = await findManageableBillingByEmailStrict(
        stripe,
        profile.email,
      );
      // Only a receipt claim can move a guest's customer and subscription
      // together. A partial repair here would strand the paying browser.
      if (recoveredBilling?.guest)
        return res.status(200).json({ url: STRIPE_BILLING_PORTAL_LOGIN_URL });
      if (recoveredBilling) {
        customerId = recoveredBilling.customerId;
        subscriptionId = recoveredBilling.subscriptionId;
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

    if (!customerId) {
      return res
        .status(400)
        .json({ error: "No Stripe customer on file for this user." });
    }

    let customer;
    try {
      customer = await stripe.customers.retrieve(customerId);
    } catch (stripeErr: any) {
      if (!isConfirmedMissingStripeCustomerError(stripeErr)) {
        throw stripeErr;
      }
    }

    if (!customer || isDeletedStripeCustomer(customer)) {
      return res
        .status(400)
        .json({ error: "No Stripe customer on file for this user." });
    }

    if (!subscriptionId) {
      const manageableSubscription =
        await findManageableSubscriptionForCustomer(stripe, customerId);
      subscriptionId = manageableSubscription?.id || null;
    }

    const portalSession = await createBillingPortalSessionForProfile({
      stripe,
      profileId: profile.id,
      email: profile.email,
      customer,
      subscriptionId,
      updateSubscription: isMobile,
      returnUrl: isMobile
        ? getMobilePortalReturnUrl(getRequestOrigin(req))
        : process.env.STRIPE_PORTAL_RETURN_URL ||
          "https://autolister.app/pricing",
      context: "create_portal",
    });

    return res.status(200).json({ url: portalSession.url });
  } catch (err: any) {
    if (err instanceof MobileBillingRequestError) {
      return res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
      });
    }

    console.error("❌ create-portal error:", err);
    reportCriticalEndpointFailure({
      error: err,
      endpoint: "/api/stripe/create-portal",
      status: 500,
      details: {
        customerId: alertContext.customerId,
        subscriptionId: alertContext.subscriptionId,
        error: err?.message || String(err),
        errorName: err?.name,
      },
    });
    return res.status(500).json({ error: err.message });
  }
}
