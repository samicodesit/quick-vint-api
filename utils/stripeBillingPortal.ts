import type Stripe from "stripe";
import { supabase } from "./supabaseClient";

// Stripe verifies email ownership before issuing a session from this public link.
export const STRIPE_BILLING_PORTAL_LOGIN_URL =
  "https://billing.stripe.com/p/login/eVqfZj3so5PE3lwcmdenS00";

type StripeClient = Stripe;

type CreatePortalInput = {
  stripe: StripeClient;
  email: string;
  customerId: string;
  subscriptionId?: string | null;
  returnUrl: string;
  context: string;
};

const MANAGEABLE_SUBSCRIPTION_STATUSES = new Set([
  "active",
  "trialing",
  "past_due",
  "unpaid",
]);

function normalizeEmail(email?: string | null) {
  return String(email || "")
    .trim()
    .toLowerCase();
}

function getCustomerId(customer: string | { id?: string } | null | undefined) {
  return typeof customer === "string" ? customer : customer?.id || "";
}

function getCustomerEmail(customer: Stripe.Customer | Stripe.DeletedCustomer) {
  if ("deleted" in customer && customer.deleted) return "";
  return customer.email || "";
}

async function persistResolvedCustomerId(email: string, customerId: string) {
  const { error } = await supabase
    .from("profiles")
    .update({ stripe_customer_id: customerId })
    .ilike("email", email);

  if (error) {
    console.error("Failed to repair stripe_customer_id:", {
      email,
      customerId,
      error,
    });
  }
}

export async function findManageableSubscriptionForCustomer(
  stripe: StripeClient,
  customerId: string,
) {
  const subscriptions = await stripe.subscriptions.list({
    customer: customerId,
    status: "all",
    limit: 10,
  });

  return (
    subscriptions.data.find((subscription) =>
      MANAGEABLE_SUBSCRIPTION_STATUSES.has(subscription.status),
    ) || null
  );
}

export async function findManageableBillingByEmail(
  stripe: StripeClient,
  email: string,
) {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) return null;

  const customers = await stripe.customers.list({
    email: normalizedEmail,
    limit: 10,
  });

  for (const customer of customers.data) {
    if (normalizeEmail(customer.email) !== normalizedEmail) continue;

    const subscription = await findManageableSubscriptionForCustomer(
      stripe,
      customer.id,
    );
    if (subscription) {
      return {
        customerId: customer.id,
        subscriptionId: subscription.id,
      };
    }
  }

  return null;
}

/**
 * Mobile billing uses the bearer profile email as a recovery key only when
 * Stripe can prove there is one unambiguous, still-owned billing record. The
 * legacy email flow intentionally keeps its historical lookup behavior.
 */
export async function findManageableBillingByEmailStrict(
  stripe: StripeClient,
  email: string,
) {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) return null;

  const customers = await stripe.customers.list({
    email: normalizedEmail,
    limit: 10,
  });
  if (customers.has_more) {
    throw new Error("Ambiguous Stripe billing records for this account.");
  }
  const candidates = customers.data.filter(
    (customer) => normalizeEmail(customer.email) === normalizedEmail,
  );
  const matches: Array<{ customerId: string; subscriptionId: string }> = [];

  for (const candidate of candidates) {
    let resolvedCustomer: Stripe.Customer | Stripe.DeletedCustomer;
    try {
      resolvedCustomer = await stripe.customers.retrieve(candidate.id);
    } catch (error: any) {
      if (error?.code === "resource_missing") continue;
      throw error;
    }

    if ("deleted" in resolvedCustomer && resolvedCustomer.deleted === true) {
      continue;
    }
    if (normalizeEmail(getCustomerEmail(resolvedCustomer)) !== normalizedEmail)
      continue;

    const manageableSubscription = await findManageableSubscriptionForCustomer(
      stripe,
      candidate.id,
    );
    if (!manageableSubscription) continue;

    const subscription = await stripe.subscriptions.retrieve(
      manageableSubscription.id,
    );
    if (getCustomerId(subscription.customer) !== candidate.id) continue;

    matches.push({
      customerId: candidate.id,
      subscriptionId: manageableSubscription.id,
    });
  }

  if (matches.length > 1) {
    throw new Error("Ambiguous Stripe billing records for this account.");
  }

  return matches[0] || null;
}

export async function createBillingPortalSessionForProfile({
  stripe,
  email,
  customerId,
  subscriptionId,
  returnUrl,
  context,
}: CreatePortalInput) {
  let portalCustomerId = customerId;

  const portalSessionConfig: Stripe.BillingPortal.SessionCreateParams = {
    customer: portalCustomerId,
    return_url: returnUrl,
  };

  if (!subscriptionId) {
    return stripe.billingPortal.sessions.create(portalSessionConfig);
  }

  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  const subscriptionCustomerId = getCustomerId(subscription.customer);

  if (!subscriptionCustomerId) {
    throw new Error("Stripe subscription has no customer.");
  }

  if (subscriptionCustomerId !== customerId) {
    const subscriptionCustomer = await stripe.customers.retrieve(
      subscriptionCustomerId,
    );
    const subscriptionCustomerEmail = getCustomerEmail(subscriptionCustomer);

    if (normalizeEmail(subscriptionCustomerEmail) !== normalizeEmail(email)) {
      console.error("Stripe customer/subscription mismatch:", {
        context,
        email,
        storedCustomerId: customerId,
        subscriptionId,
        subscriptionCustomerId,
        subscriptionCustomerEmail,
      });
      throw new Error(
        "Your billing record is out of sync. Please contact support.",
      );
    }

    console.warn("Repairing mismatched Stripe customer for subscription:", {
      context,
      email,
      storedCustomerId: customerId,
      subscriptionId,
      subscriptionCustomerId,
    });
    portalCustomerId = subscriptionCustomerId;
    portalSessionConfig.customer = portalCustomerId;
    await persistResolvedCustomerId(email, portalCustomerId);
  }

  portalSessionConfig.flow_data = {
    type: "subscription_update",
    subscription_update: {
      subscription: subscriptionId,
    },
  };

  return stripe.billingPortal.sessions.create(portalSessionConfig);
}
