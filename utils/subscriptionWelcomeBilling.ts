import type { PaidWelcomeBilling } from "./emailTemplates";

type WelcomeBillingInput = {
  subscription: any;
  status: string;
  checkoutSession?: any;
  invoice?: any;
  allowPriceFallback?: boolean;
};

function confirmationPricing(
  input: WelcomeBillingInput,
): Partial<PaidWelcomeBilling> {
  if (
    !["2026-10-28", "2026-12-22"].includes(
      input.checkoutSession?.metadata?.billing_policy_version || "",
    )
  )
    return {};
  const session = input.checkoutSession;
  const amount =
    session.presentment_details?.presentment_amount ?? session.amount_total;
  const currency = getValidCurrency(
    session.presentment_details?.presentment_currency ?? session.currency,
  );
  const items = input.subscription?.items?.data;
  const item = items?.[0];
  const price = item?.price;
  const baseAmount = price?.unit_amount * (item?.quantity ?? 1);
  if (
    !Number.isInteger(amount) ||
    amount < 0 ||
    !currency ||
    items?.length !== 1 ||
    !Number.isInteger(baseAmount) ||
    baseAmount < 0 ||
    !getValidCurrency(price?.currency) ||
    !["month", "year"].includes(price?.recurring?.interval) ||
    price?.recurring?.interval_count !== 1
  ) {
    throw new Error("Incomplete subscription confirmation pricing");
  }
  const discounts = input.subscription.discounts?.length
    ? input.subscription.discounts
    : input.subscription.discount
      ? [input.subscription.discount]
      : [];
  const descriptions = discounts.map((discount: any) => {
    const coupon = discount?.coupon;
    if (!coupon || typeof coupon !== "object")
      throw new Error(
        "Expand subscription discount coupon before confirmation",
      );
    const formatter = coupon.currency
      ? new Intl.NumberFormat("en-GB", {
          style: "currency",
          currency: coupon.currency,
        })
      : null;
    const reduction =
      coupon.percent_off != null
        ? `${coupon.percent_off}% off`
        : coupon.amount_off != null && formatter
          ? `${formatter.format(coupon.amount_off / 10 ** (formatter.resolvedOptions().maximumFractionDigits || 0))} off`
          : null;
    if (!reduction) throw new Error("Discount amount unavailable");
    if (coupon.duration === "once") return `${reduction} the first invoice.`;
    if (coupon.duration === "forever")
      return `${reduction} each invoice while this discount remains applicable.`;
    if (coupon.duration === "repeating" && discount.end)
      return `${reduction} until ${new Date(discount.end * 1000).toISOString().slice(0, 10)}.`;
    throw new Error("Discount duration unavailable");
  });
  if (!discounts.length && session.total_details?.amount_discount > 0)
    throw new Error("Checkout discount terms unavailable");
  return {
    initialCharge: { amountMinor: amount, currency },
    recurringBase: { amountMinor: baseAmount, currency: price.currency },
    discountDescription: descriptions.join(" ") || "No introductory discount.",
  };
}

function hasStripeDiscount(value: any): boolean {
  if (!value) return false;
  if (value.discount) return true;
  if (Array.isArray(value.discounts) && value.discounts.length > 0) {
    return true;
  }
  if (value.total_details?.amount_discount > 0) return true;
  return Array.isArray(value.total_details?.breakdown?.discounts)
    ? value.total_details.breakdown.discounts.length > 0
    : false;
}

function getPositiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : null;
}

function getValidCurrency(value: unknown): string | null {
  return typeof value === "string" && /^[a-zA-Z]{3}$/.test(value)
    ? value.toLowerCase()
    : null;
}

function getBillingPair(
  value: any,
  amountKey: string,
  currencyKey: string,
): [number | null, string | null] {
  const amount = getPositiveInteger(value?.[amountKey]);
  const currency = getValidCurrency(value?.[currencyKey]);
  return amount !== null && currency !== null
    ? [amount, currency]
    : [null, null];
}

function getSubscriptionCurrentPeriodEnd(subscription: any): string | null {
  const rawEnd =
    subscription?.items?.data?.[0]?.current_period_end ??
    subscription?.current_period_end;

  return typeof rawEnd === "number"
    ? new Date(rawEnd * 1000).toISOString()
    : null;
}

/**
 * Build customer-facing billing details from a Checkout Session or finalized
 * invoice. Stripe Price data is only used when explicitly allowed because it
 * can be in a different currency from an Adaptive Pricing charge.
 */
export function getWelcomeBillingDetails(
  input: WelcomeBillingInput,
): PaidWelcomeBilling | undefined {
  const confirmation = ["2026-10-28", "2026-12-22"].includes(
    input.checkoutSession?.metadata?.billing_policy_version || "",
  );
  if (
    (!confirmation &&
      (input.status !== "active" ||
        input.subscription?.cancel_at_period_end)) ||
    (confirmation &&
      !["active", "canceled"].includes(
        input.subscription?.status || input.status,
      ))
  ) {
    return undefined;
  }

  const item = input.subscription?.items?.data?.[0];
  const price = item?.price;
  const discounted =
    hasStripeDiscount(input.subscription) ||
    hasStripeDiscount(input.checkoutSession) ||
    hasStripeDiscount(input.invoice);

  let amountMinor: number | null = null;
  let currency: string | null = null;
  let source: PaidWelcomeBilling["source"] = undefined;

  if (input.checkoutSession) {
    source = "checkout";
    if (!discounted) {
      const presentmentDetails =
        input.checkoutSession.presentment_details ?? null;
      [amountMinor, currency] = presentmentDetails
        ? getBillingPair(
            presentmentDetails,
            "presentment_amount",
            "presentment_currency",
          )
        : getBillingPair(input.checkoutSession, "amount_total", "currency");
    }
  } else if (input.invoice) {
    source = "invoice";
    if (!discounted) {
      const invoiceAmount =
        input.invoice.amount_paid ??
        input.invoice.amount_due ??
        input.invoice.total;
      [amountMinor, currency] = getBillingPair(
        { amount: invoiceAmount, currency: input.invoice.currency },
        "amount",
        "currency",
      );
    }
  } else if (input.allowPriceFallback) {
    source = "price";
    if (!discounted) {
      [amountMinor, currency] = getBillingPair(
        price,
        "unit_amount",
        "currency",
      );
    }
  }

  const renewalStopped = Boolean(
    input.subscription?.cancel_at_period_end ||
    input.subscription?.cancel_at ||
    input.subscription?.status === "canceled",
  );
  const endedAt =
    input.subscription?.ended_at || input.subscription?.canceled_at;
  const nextRenewalAt = renewalStopped
    ? null
    : getSubscriptionCurrentPeriodEnd(input.subscription);
  const statementDescriptor = process.env.STRIPE_STATEMENT_DESCRIPTOR || null;

  if (!confirmation && !amountMinor && !nextRenewalAt && !statementDescriptor)
    return undefined;

  return {
    amountMinor,
    currency,
    nextRenewalAt,
    statementDescriptor,
    source,
    ...confirmationPricing(input),
    ...(confirmation
      ? {
          renewalStopped,
          accessEndsAt:
            input.subscription.status === "canceled"
              ? typeof endedAt === "number"
                ? new Date(endedAt * 1000).toISOString()
                : null
              : input.subscription.cancel_at
                ? new Date(input.subscription.cancel_at * 1000).toISOString()
                : getSubscriptionCurrentPeriodEnd(input.subscription),
        }
      : {}),
    ...(input.checkoutSession?.metadata?.billing_policy_version
      ? {
          policyVersion: input.checkoutSession.metadata.billing_policy_version,
          annual: price?.recurring?.interval === "year",
          sellerCredits: input.checkoutSession.metadata.seller_credits
            ? Number(input.checkoutSession.metadata.seller_credits)
            : undefined,
        }
      : {}),
  };
}

/**
 * Resolve billing evidence without falling back to a Stripe Price. This is
 * used by event handlers and retries so the welcome email cannot claim a
 * currency that differs from the customer-facing charge.
 */
export async function resolveWelcomeBillingDetails(input: {
  stripe: {
    invoices?: { retrieve: (id: string) => Promise<any> };
    subscriptions?: { retrieve: (id: string, params?: any) => Promise<any> };
  };
  subscription: any;
  status: string;
  checkoutSession?: any;
  allowPriceFallback?: boolean;
}): Promise<PaidWelcomeBilling | undefined> {
  if (input.checkoutSession) {
    if (
      ["2026-10-28", "2026-12-22"].includes(
        input.checkoutSession.metadata?.billing_policy_version || "",
      ) &&
      input.stripe.subscriptions?.retrieve
    ) {
      const subscription = await input.stripe.subscriptions.retrieve(
        input.subscription.id,
        { expand: ["discounts.coupon"] },
      );
      return getWelcomeBillingDetails({ ...input, subscription });
    }
    return getWelcomeBillingDetails(input);
  }

  const latestInvoice = input.subscription?.latest_invoice;
  if (latestInvoice && typeof latestInvoice === "object") {
    return getWelcomeBillingDetails({ ...input, invoice: latestInvoice });
  }

  if (typeof latestInvoice === "string" && input.stripe.invoices?.retrieve) {
    try {
      const invoice = await input.stripe.invoices.retrieve(latestInvoice);
      return getWelcomeBillingDetails({ ...input, invoice });
    } catch (error) {
      console.error(
        "Failed to retrieve invoice for subscription welcome email:",
        error,
      );
      return undefined;
    }
  }

  if (input.allowPriceFallback) {
    return getWelcomeBillingDetails(input);
  }

  return undefined;
}

export function isSendableWelcomeSubscription(
  subscription: any,
  contractConfirmation = false,
): boolean {
  if (contractConfirmation)
    return ["active", "canceled"].includes(subscription?.status);
  return (
    subscription?.status === "active" &&
    subscription?.cancel_at_period_end !== true
  );
}

export function hasCustomerFacingWelcomeBilling(
  billing?: PaidWelcomeBilling,
): boolean {
  return billing?.source === "checkout" || billing?.source === "invoice";
}
