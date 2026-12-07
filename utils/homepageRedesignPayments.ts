import { supabase } from "./supabaseClient";
import type { FirstPaymentEvidence } from "./homepageRedesignOutcomes";

const invoiceEvent = "invoice.payment_succeeded";
const packEvents = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
];

type PaymentRow = {
  stripe_event_created_at: string;
  event_type: string;
  stripe_subscription_id: string | null;
  status: string | null;
  live: boolean;
  amount_paid: number | null;
  amount_total: number | null;
  payment_status: string | null;
  purchase_type: string | null;
};

export function classifyHomepagePayment(
  row: PaymentRow,
  userId: string,
): FirstPaymentEvidence | null {
  const time = Date.parse(row.stripe_event_created_at);
  if (row.live !== true || !Number.isFinite(time)) return null;
  if (
    row.event_type === invoiceEvent &&
    row.status === "paid" &&
    row.stripe_subscription_id &&
    Number(row.amount_paid) > 0
  ) {
    return { userId, kind: "subscription", time };
  }
  if (
    packEvents.includes(row.event_type) &&
    row.purchase_type === "credit_pack" &&
    row.payment_status === "paid" &&
    Number(row.amount_total) > 0
  ) {
    return { userId, kind: "pack", time };
  }
  return null;
}

type CustomerProfile = {
  id: string;
  created_at?: string;
  stripe_customer_id?: string | null;
};

/** Read the signed billing audit on demand. Fetch only relevant customer IDs and projected payment fields. */
export async function readHomepagePayments(
  profiles: CustomerProfile[],
  start: string,
  end: string,
) {
  const byCustomer = new Map<string, CustomerProfile[]>();
  for (const profile of profiles) {
    const customer = profile.stripe_customer_id;
    if (!customer) continue;
    const matches = byCustomer.get(customer) || [];
    matches.push(profile);
    byCustomer.set(customer, matches);
  }
  const customerIds = [...byCustomer]
    .filter(
      ([, matches]) =>
        matches.length === 1 &&
        Date.parse(matches[0].created_at || "") >= Date.parse(start),
    )
    .map(([customer]) => customer);
  const payments: FirstPaymentEvidence[] = [];
  for (let first = 0; first < customerIds.length; first += 250) {
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await supabase
        .from("billing_events")
        .select(
          "stripe_customer_id,stripe_event_created_at,event_type,stripe_subscription_id,status,live:raw_event->livemode,amount_paid:raw_event->amount_paid,amount_total:raw_event->amount_total,payment_status:raw_event->>payment_status,purchase_type:raw_event->>purchase_type",
        )
        .in("stripe_customer_id", customerIds.slice(first, first + 250))
        .eq("source", "stripe_webhook")
        .in("event_type", [invoiceEvent, ...packEvents])
        .gte("stripe_event_created_at", start)
        .lte("stripe_event_created_at", end)
        .order("stripe_event_created_at")
        .order("id")
        .range(offset, offset + 999);
      if (error) throw error;
      for (const row of data || []) {
        const profile = byCustomer.get(row.stripe_customer_id)?.[0];
        if (!profile) continue;
        const payment = classifyHomepagePayment(row as PaymentRow, profile.id);
        if (payment) payments.push(payment);
      }
      if (!data || data.length < 1000) break;
    }
  }
  return payments;
}
