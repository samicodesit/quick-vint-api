import type { VercelRequest, VercelResponse } from "@vercel/node";
import Stripe from "stripe";
import { supabase } from "../../utils/supabaseClient";
import {
  getBillingDriftReasons,
  logBillingEvent,
} from "../../utils/billingEvents";
import {
  getInvoiceSubscriptionId,
  getPaidSubscriptionPeriod,
} from "../../src/utils/subscriptionInvoice";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {});
const ACTIVE_LIKE_SUBSCRIPTION_STATUSES = new Set([
  "active",
  "trialing",
  "past_due",
  "unpaid",
  "incomplete",
]);
const USAGE_REPAIR_SUBSCRIPTION_STATUSES = new Set(["active", "trialing"]);

type BillingProfile = {
  id: string;
  email: string | null;
  subscription_status: string | null;
  subscription_tier: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
};

function hasBillingRisk(profile: BillingProfile) {
  return (
    Boolean(profile.stripe_customer_id) ||
    (profile.subscription_tier && profile.subscription_tier !== "free") ||
    ["active", "trialing", "past_due", "unpaid", "canceling"].includes(
      profile.subscription_status || "",
    )
  );
}

async function getStripeSnapshot(
  customerId: string,
  currentSubscriptionId: string | null,
) {
  const [subscriptions, invoices] = await Promise.all([
    stripe.subscriptions.list({
      customer: customerId,
      status: "all",
      limit: 100,
    }),
    stripe.invoices.list({
      customer: customerId,
      limit: 100,
    }),
  ]);

  const activeLikeSubscriptions = subscriptions.data.filter((subscription) =>
    ACTIVE_LIKE_SUBSCRIPTION_STATUSES.has(subscription.status),
  );
  const openInvoices = invoices.data.filter(
    (invoice) =>
      invoice.status === "open" && Number(invoice.amount_remaining || 0) > 0,
  );
  const canceledSubscriptionIds = new Set(
    subscriptions.data
      .filter((subscription) => subscription.status === "canceled")
      .map((subscription) => subscription.id),
  );
  const collectibleInvoices: Stripe.Invoice[] = [];
  const pausedOpenInvoices: Stripe.Invoice[] = [];
  for (const invoice of openInvoices) {
    const subscriptionId = getInvoiceSubscriptionId(invoice);
    if (
      invoices.has_more === false &&
      subscriptions.has_more === false &&
      invoice.auto_advance === false &&
      invoice.next_payment_attempt === null &&
      subscriptionId &&
      canceledSubscriptionIds.has(subscriptionId)
    ) {
      pausedOpenInvoices.push(invoice);
    } else {
      collectibleInvoices.push(invoice);
    }
  }
  const currentSubscription = activeLikeSubscriptions.find(
    (subscription) => subscription.id === currentSubscriptionId,
  );
  let latestPaidUsagePeriod: {
    invoiceId: string;
    subscriptionId: string;
    periodEnd: string;
  } | null = null;

  for (const invoice of invoices.data) {
    if (invoice.status !== "paid") continue;
    const subscriptionId = getInvoiceSubscriptionId(invoice as any);
    if (subscriptionId !== currentSubscriptionId) continue;
    const period = getPaidSubscriptionPeriod(invoice as any);
    if (!invoice.id || !subscriptionId || !period) continue;
    latestPaidUsagePeriod = {
      invoiceId: invoice.id,
      subscriptionId,
      periodEnd: period.end,
    };
    break;
  }

  return {
    activeLikeSubscriptionCount: activeLikeSubscriptions.length,
    collectibleInvoiceCount: collectibleInvoices.length,
    collectibleAmountRemaining: collectibleInvoices.reduce(
      (total, invoice) => total + Number(invoice.amount_remaining || 0),
      0,
    ),
    hasCancelAtPeriodEnd: activeLikeSubscriptions.some(
      (subscription) => subscription.cancel_at_period_end,
    ),
    currentSubscriptionStatus: currentSubscription?.status || null,
    latestPaidUsagePeriod,
    subscriptions: activeLikeSubscriptions.map((subscription) => ({
      id: subscription.id,
      status: subscription.status,
      cancel_at_period_end: subscription.cancel_at_period_end,
    })),
    invoices: collectibleInvoices.map(summarizeOpenInvoice),
    pausedOpenInvoices: pausedOpenInvoices.map(summarizeOpenInvoice),
  };
}

function summarizeOpenInvoice(invoice: Stripe.Invoice) {
  return {
    id: invoice.id,
    status: invoice.status,
    subscription_id: getInvoiceSubscriptionId(invoice),
    amount_remaining: invoice.amount_remaining,
    currency: invoice.currency,
    auto_advance: invoice.auto_advance,
    next_payment_attempt: invoice.next_payment_attempt,
  };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || req.headers.authorization !== `Bearer ${cronSecret}`) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const { data, error } = await supabase
    .from("profiles")
    .select(
      "id,email,subscription_status,subscription_tier,stripe_customer_id,stripe_subscription_id",
    )
    .or(
      "stripe_customer_id.not.is.null,subscription_tier.neq.free,subscription_status.in.(active,trialing,past_due,unpaid,canceling)",
    )
    .limit(1000);

  if (error) {
    console.error("Billing reconciliation profile query failed:", error);
    return res.status(500).json({ ok: false, error: error.message });
  }

  const profiles = ((data || []) as BillingProfile[]).filter(hasBillingRisk);
  const mismatches = [];
  let usageResets = 0;
  let usageResetErrors = 0;
  let stripeLookupErrors = 0;
  let pausedOpenInvoices = 0;

  // ponytail: sequential snapshots cap Stripe concurrency at two; add
  // cursor-based batches when measured cron duration approaches its limit.
  for (const profile of profiles) {
    if (!profile.stripe_customer_id) {
      if (profile.subscription_tier && profile.subscription_tier !== "free") {
        const reasons = ["paid_profile_missing_stripe_customer_id"];
        mismatches.push({ profile, reasons });
        await logBillingEvent({
          user_id: profile.id,
          user_email: profile.email,
          source: "reconciliation",
          event_type: "billing.reconciliation_mismatch",
          drift_reasons: reasons,
          raw_event: { profile },
        });
      }
      continue;
    }

    let snapshot: Awaited<ReturnType<typeof getStripeSnapshot>>;
    try {
      snapshot = await getStripeSnapshot(
        profile.stripe_customer_id,
        profile.stripe_subscription_id,
      );
    } catch (error) {
      const stripeError = error as Partial<Stripe.errors.StripeError> | null;
      const missingCustomer =
        stripeError?.code === "resource_missing" &&
        stripeError.param === "customer";
      const staleFreeCustomer =
        missingCustomer &&
        profile.subscription_tier === "free" &&
        profile.subscription_status === "free" &&
        !profile.stripe_subscription_id;
      const reasons = [
        missingCustomer
          ? "stripe_customer_not_found"
          : "stripe_customer_lookup_failed",
      ];
      mismatches.push({ profile, reasons });
      if (!staleFreeCustomer) stripeLookupErrors += 1;
      await logBillingEvent({
        user_id: profile.id,
        user_email: profile.email,
        source: "reconciliation",
        event_type: "billing.reconciliation_mismatch",
        stripe_customer_id: profile.stripe_customer_id,
        stripe_subscription_id: profile.stripe_subscription_id,
        drift_reasons: reasons,
      });
      continue;
    }

    if (
      snapshot.latestPaidUsagePeriod &&
      USAGE_REPAIR_SUBSCRIPTION_STATUSES.has(
        snapshot.currentSubscriptionStatus || "",
      )
    ) {
      const paidPeriod = snapshot.latestPaidUsagePeriod;
      const { data: resetResult, error: resetError } = await supabase.rpc(
        "reset_monthly_usage_for_paid_invoice",
        {
          p_user_id: profile.id,
          p_stripe_subscription_id: paidPeriod.subscriptionId,
          p_stripe_invoice_id: paidPeriod.invoiceId,
          p_period_end: paidPeriod.periodEnd,
        },
      );

      if (resetError) {
        usageResetErrors += 1;
        await logBillingEvent({
          user_id: profile.id,
          user_email: profile.email,
          source: "reconciliation",
          event_type: "billing.reconciliation_usage_reset_failed",
          stripe_customer_id: profile.stripe_customer_id,
          stripe_subscription_id: paidPeriod.subscriptionId,
          stripe_invoice_id: paidPeriod.invoiceId,
          raw_event: { error: resetError.message || String(resetError) },
        });
      } else if (resetResult?.reset === true) {
        usageResets += 1;
        await logBillingEvent({
          user_id: profile.id,
          user_email: profile.email,
          source: "reconciliation",
          event_type: "billing.reconciliation_usage_reset",
          stripe_customer_id: profile.stripe_customer_id,
          stripe_subscription_id: paidPeriod.subscriptionId,
          stripe_invoice_id: paidPeriod.invoiceId,
          raw_event: { periodEnd: paidPeriod.periodEnd },
        });
      }
    }

    if (
      (profile.subscription_tier === "free" ||
        profile.subscription_status === "canceled") &&
      snapshot.pausedOpenInvoices.length > 0
    ) {
      pausedOpenInvoices += snapshot.pausedOpenInvoices.length;
      await logBillingEvent({
        user_id: profile.id,
        user_email: profile.email,
        source: "reconciliation",
        event_type: "billing.reconciliation_paused_open_invoices",
        stripe_customer_id: profile.stripe_customer_id,
        raw_event: { invoices: snapshot.pausedOpenInvoices },
      });
    }

    const reasons = getBillingDriftReasons({
      profile,
      stripe: snapshot,
    });

    if (!reasons.length) continue;

    mismatches.push({ profile, reasons, stripe: snapshot });
    await logBillingEvent({
      user_id: profile.id,
      user_email: profile.email,
      source: "reconciliation",
      event_type: "billing.reconciliation_mismatch",
      stripe_customer_id: profile.stripe_customer_id,
      stripe_subscription_id: profile.stripe_subscription_id,
      drift_reasons: reasons,
      raw_event: {
        profile,
        stripe: snapshot,
      },
    });
  }

  // Vercel does not retry failed cron invocations. Preserve a non-2xx status so
  // partial billing repair failures remain visible to monitoring.
  const ok = usageResetErrors === 0 && stripeLookupErrors === 0;
  return res.status(ok ? 200 : 500).json({
    ok,
    checked: profiles.length,
    mismatches: mismatches.length,
    usageResets,
    usageResetErrors,
    stripeLookupErrors,
    pausedOpenInvoices,
    mismatchDetails: mismatches.map((item) => ({
      user_id: item.profile.id,
      user_email: item.profile.email,
      reasons: item.reasons,
    })),
  });
}
