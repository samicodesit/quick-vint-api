import type Stripe from "stripe";
import {
  guestReceiptAllowed,
  guestSessionId,
  matchesGuestMode,
  localGuestCheckoutEnabled,
  verifyGuestPurchase,
} from "./guestCheckout";
import { supabase } from "./supabaseClient";

export async function recoverGuestPurchases(
  owner: string,
  session: string | undefined,
  stripe: Stripe,
): Promise<{ claimed: boolean; code?: string }> {
  if (!localGuestCheckoutEnabled()) throw new Error("Guest recovery disabled");
  if (session) guestSessionId.parse(session);
  async function recover(
    sessionId?: string,
    verified?: Record<string, unknown>,
  ) {
    const { data, error } = await supabase.rpc("recover_guest_purchase", {
      p_owner: owner,
      p_session: sessionId ?? null,
      p_verified: verified ?? null,
    });
    if (error || !data || typeof data !== "object" || Array.isArray(data))
      throw new Error("Guest recovery unavailable");
    return data;
  }
  const found = await recover(session);
  if (found.code) return { claimed: false, code: found.code };
  let claimed = found.claimed === true;
  let code: string | undefined;
  for (const row of found.pending) {
    if (!guestReceiptAllowed(row)) {
      if (session) code = "payment_unavailable";
      continue;
    }
    const customer = await stripe.customers.retrieve(row.customer_id);
    if (
      customer.deleted ||
      !matchesGuestMode(customer.livemode) ||
      customer.id !== row.customer_id ||
      customer.email?.trim().toLowerCase() !== row.checkout_email ||
      customer.metadata?.guest_checkout_request !== row.request_id
    ) {
      if (session) code = "payment_unavailable";
      continue;
    }
    const payment = await verifyGuestPurchase(stripe, row);
    if (payment.code) {
      // Automatic sign-in can find old refunds and ended plans alongside
      // new purchases. Only report an unavailable past payment by session.
      if (session || payment.code !== "payment_unavailable")
        code = payment.code;
      continue;
    }
    const result = await recover(row.session_id, {
      request: row.request_id,
      payment: row.payment_id,
      customer: row.customer_id,
      ...payment,
    });
    if (result.claimed === true) claimed = true;
    else code = result.code || "payment_pending";
  }
  return { claimed, ...(code ? { code } : {}) };
}
