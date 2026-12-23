// Only projections from signed webhook evidence and verified guest receipts.
// No catalog prices, account status inference, or FX estimates.
export type PaidGuestPack = {
  session_id: string;
  amount: number;
};

export type SaleEvent = {
  event_type: string;
  stripe_invoice_id: string | null;
  stripe_subscription_id: string | null;
  status: string | null;
  billing_reason: string | null;
  currency: string | null;
  live: boolean;
  object_id: string | null;
  amount_paid: number | null;
  amount_total: number | null;
  payment_status: string | null;
  purchase_type: string | null;
};

type SaleKind =
  | "guestPacks"
  | "memberPacks"
  | "newSubscriptions"
  | "renewals"
  | "unclassified"
  | "subscriptions";

type Sale = { kind: SaleKind; currency: string; minor: number };
type Sum = { count: number; totals: Record<string, number> };

function paidCheckout(event: SaleEvent) {
  return (
    event.live === true &&
    (event.event_type === "checkout.session.completed" ||
      event.event_type === "checkout.session.async_payment_succeeded") &&
    event.payment_status === "paid" &&
    !event.stripe_subscription_id
  );
}

// Older Checkout events predate the purchase_type field. Only look up
// unresolved sessions, never reclassify a guest after a wallet claim.
export function legacyCheckouts(guests: PaidGuestPack[], events: SaleEvent[]) {
  const known = new Set(guests.map((guest) => guest.session_id));
  const unknown = new Set<string>();
  for (const event of events) {
    if (!paidCheckout(event) || !event.object_id || !event.amount_total)
      continue;
    if (event.purchase_type === "credit_pack") known.add(event.object_id);
    else if (!event.purchase_type) unknown.add(event.object_id);
  }
  return [...unknown].filter((id) => !known.has(id));
}

export function summarizeSales(
  guests: PaidGuestPack[],
  events: SaleEvent[],
  legacyPurchases: Set<string>,
) {
  const receipts = new Map<string, Sale>();
  const record = (
    key: string | null,
    kind: SaleKind,
    currency: string | null,
    minor: number | null,
  ) => {
    if (minor === 0) return;
    if (
      !key ||
      !currency ||
      !/^[a-z]{3}$/i.test(currency) ||
      minor == null ||
      !Number.isSafeInteger(minor) ||
      minor < 0
    )
      throw new Error("Missing sale evidence");
    const code = currency.toUpperCase();
    const prior = receipts.get(key);
    if (prior) {
      if (prior.currency !== code || prior.minor !== minor)
        throw new Error("Conflicting payment evidence");
      if (prior.kind === "unclassified") prior.kind = kind;
      return;
    }
    receipts.set(key, { kind, currency: code, minor });
  };
  // recordGuestPayment intercepts these before the general webhook audit.
  // Its server-side checks bind each session to a settled EUR-only pack.
  for (const guest of guests) {
    if (guest.session_id?.startsWith("cs_live_"))
      record(guest.session_id, "guestPacks", "EUR", guest.amount);
  }
  for (const event of events) {
    if (event.live !== true) continue;
    if (event.event_type === "invoice.payment_succeeded") {
      if (!event.stripe_subscription_id || event.status !== "paid") continue;
      const kind =
        event.billing_reason === "subscription_create"
          ? "newSubscriptions"
          : event.billing_reason === "subscription_cycle"
            ? "renewals"
            : "subscriptions";
      record(
        event.stripe_invoice_id || event.object_id,
        kind,
        event.currency,
        event.amount_paid,
      );
    } else if (
      paidCheckout(event) &&
      (!event.purchase_type || event.purchase_type === "credit_pack")
    ) {
      // A paid subscription Checkout is already represented by its invoice.
      record(
        event.object_id,
        event.purchase_type === "credit_pack" ||
          (event.object_id && legacyPurchases.has(event.object_id))
          ? "memberPacks"
          : "unclassified",
        event.currency,
        event.amount_total,
      );
    }
  }
  const total: Sum = { count: 0, totals: {} };
  const groups = new Map<SaleKind, Sum>();
  for (const { kind, currency, minor } of receipts.values()) {
    const group: Sum = groups.get(kind) || { count: 0, totals: {} };
    for (const sum of [total, group]) {
      sum.count++;
      sum.totals[currency] = (sum.totals[currency] || 0) + minor;
      if (!Number.isSafeInteger(sum.totals[currency]))
        throw new Error("Sales total too large");
    }
    groups.set(kind, group);
  }
  return {
    ...total,
    breakdown: [...groups].map(([kind, group]) => ({ kind, ...group })),
  };
}
