import type Stripe from "stripe";
import { supabase } from "./supabaseClient";

// Stripe verifies email ownership before issuing a session from this public link.
export const STRIPE_BILLING_PORTAL_LOGIN_URL =
  "https://billing.stripe.com/p/login/eVqfZj3so5PE3lwcmdenS00";

type StripeClient = Stripe;

type CreatePortalInput = {
  stripe: StripeClient;
  profileId: string;
  email: string;
  customer: Stripe.Customer | Stripe.DeletedCustomer;
  subscriptionId?: string | null;
  updateSubscription?: boolean;
  returnUrl: string;
  context: string;
};

const MANAGEABLE_SUBSCRIPTION_STATUSES = new Set([
  "active",
  "trialing",
  "past_due",
  "unpaid",
  "paused",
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

async function persistResolvedCustomerId(
  profileId: string,
  expectedCustomerId: string,
  customerId: string,
) {
  const { error } = await supabase
    .from("profiles")
    .update({ stripe_customer_id: customerId })
    .eq("id", profileId)
    .eq("stripe_customer_id", expectedCustomerId);

  if (error) {
    console.error("Failed to repair stripe_customer_id:", {
      profileId,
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
  const matches: Array<{
    customerId: string;
    subscriptionId: string;
    guest: boolean;
  }> = [];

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
      guest: Boolean(subscription.metadata?.guest_checkout_request),
    });
  }

  if (matches.length > 1) {
    throw new Error("Ambiguous Stripe billing records for this account.");
  }

  return matches[0] || null;
}

export async function createBillingPortalSessionForProfile({
  stripe,
  profileId,
  email,
  customer,
  subscriptionId,
  updateSubscription,
  returnUrl,
  context,
}: CreatePortalInput) {
  const subscription = subscriptionId
    ? await stripe.subscriptions.retrieve(subscriptionId)
    : null;
  const portalCustomerId = subscription
    ? getCustomerId(subscription.customer)
    : customer.id;
  if (!portalCustomerId) {
    throw new Error("Stripe subscription has no customer.");
  }

  const portalCustomer =
    portalCustomerId === customer.id
      ? customer
      : await stripe.customers.retrieve(portalCustomerId);
  if (
    normalizeEmail(getCustomerEmail(portalCustomer)) !== normalizeEmail(email)
  ) {
    console.warn("Stripe billing email requires verification:", {
      context,
      profileId,
    });
    return { url: STRIPE_BILLING_PORTAL_LOGIN_URL };
  }

  if (portalCustomerId !== customer.id) {
    await persistResolvedCustomerId(profileId, customer.id, portalCustomerId);
  }

  return stripe.billingPortal.sessions.create({
    customer: portalCustomerId,
    return_url: returnUrl,
    ...(updateSubscription && subscriptionId
      ? {
          flow_data: {
            type: "subscription_update",
            subscription_update: { subscription: subscriptionId },
          },
        }
      : {}),
  });
}
