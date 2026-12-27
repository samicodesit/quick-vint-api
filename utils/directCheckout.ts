import type Stripe from "stripe";
import {
  directGuestStep,
  guestSessionId,
  matchesGuestMode,
  subscriptionConflict,
} from "./guestCheckout";
import { sellerSession } from "./sellerCheckout";
import {
  AUTOLISTER_CHECKOUT_BRANDING,
  AUTOLISTER_CREDIT_PAYMENT_DATA,
} from "./stripeCheckoutBranding";
import { getSubscriptionCheckoutDisclosure } from "./subscriptionDisclosure";

export async function createDirectCheckout(
  stripe: Stripe,
  input: {
    request: string;
    deviceDigest: string;
    draftDigest?: string;
    source: "web_guest" | "extension_guest";
    express: boolean;
    email?: string;
    product: string;
    interval: "once" | "monthly" | "annual";
    credits: number;
    price: string;
    amount: number;
  },
  success: string,
  cancel: string,
) {
  const {
    request,
    source,
    express,
    email,
    product,
    interval,
    price,
    credits,
    amount,
  } = input;
  const pack = interval === "once";
  if (
    (pack ? !!email : !email) ||
    (express &&
      (!pack ||
        source !== "web_guest" ||
        process.env.STRIPE_SELLER_EXPRESS !== "true"))
  )
    return null;
  if (
    email &&
    (await subscriptionConflict(stripe, email, { startingRequest: request }))
  )
    return null;
  let row = await directGuestStep("start", input);
  if (row.stale && email && guestSessionId.safeParse(row.stale).success) {
    const stale = await stripe.checkout.sessions.retrieve(row.stale);
    if (
      stale.id !== row.stale ||
      !matchesGuestMode(stale.livemode) ||
      stale.status !== "expired" ||
      stale.payment_status !== "unpaid" ||
      stale.metadata?.guest_checkout_request !== row.request ||
      stale.customer !== row.customer ||
      stale.mode !== "subscription"
    )
      return null;
    row = await directGuestStep("start", {
      ...input,
      expiredSession: stale.id,
    });
  }
  if (
    row.request_id !== request ||
    row.direct_source !== source ||
    row.express !== express ||
    row.device_digest !== input.deviceDigest ||
    row.product !== product ||
    row.billing_interval !== interval ||
    row.price_id !== price ||
    row.amount !== amount ||
    row.credits !== credits ||
    row.paid_at ||
    row.released_at ||
    (email && row.reserved_email !== email)
  )
    return null;
  const tag = { guest_checkout_request: request, direct_checkout: "1" };
  let customer: string | undefined;
  if (email) {
    // Never attach existing payment details to an unverified email.
    const owner = row.customer_id
      ? await stripe.customers.retrieve(row.customer_id)
      : await stripe.customers.create(
          { email, metadata: tag },
          { idempotencyKey: "direct_customer:" + request },
        );
    if (
      owner.deleted ||
      !matchesGuestMode(owner.livemode) ||
      owner.email?.toLowerCase() !== email ||
      owner.metadata?.guest_checkout_request !== request
    )
      return null;
    customer = owner.id;
    if (
      !(await directGuestStep("customer", { request, customer, email })).bound
    )
      return null;
  }
  const disclosure = pack
    ? undefined
    : getSubscriptionCheckoutDisclosure(interval);
  const session = row.session_id
    ? await stripe.checkout.sessions.retrieve(
        guestSessionId.parse(row.session_id),
      )
    : await sellerSession(
        stripe,
        {
          ...AUTOLISTER_CHECKOUT_BRANDING,
          ...(disclosure ?? {}),
          mode: pack ? "payment" : "subscription",
          line_items: [{ price, quantity: 1 }],
          success_url: success,
          cancel_url: cancel,
          adaptive_pricing: { enabled: false },
          ...(pack
            ? {
                customer_creation: "always",
                payment_intent_data: {
                  ...AUTOLISTER_CREDIT_PAYMENT_DATA,
                  metadata: tag,
                },
              }
            : {
                customer,
                subscription_data: { metadata: tag },
                expires_at:
                  Math.floor(Date.parse(row.created_at) / 1000) + 2100,
              }),
          metadata: {
            ...tag,
            source,
            ...(pack
              ? {
                  purchase_type: "credit_pack",
                  pack_id: product,
                  credits: String(credits),
                }
              : {
                  ...disclosure!.metadata,
                  tier: product,
                  seller_credits: String(credits),
                }),
          },
        },
        express,
        "direct_checkout:" + request,
      );
  if (
    !guestSessionId.safeParse(session.id).success ||
    !matchesGuestMode(session.livemode) ||
    (row.session_id && session.id !== row.session_id) ||
    session.status !== "open" ||
    session.payment_status !== "unpaid" ||
    session.mode !== (pack ? "payment" : "subscription") ||
    session.customer !== (customer ?? null) ||
    session.metadata?.guest_checkout_request !== request ||
    session.metadata.direct_checkout !== "1" ||
    session.metadata.source !== source ||
    session.amount_total !== amount ||
    session.currency !== "eur" ||
    (pack
      ? session.metadata.pack_id !== product ||
        session.metadata.credits !== String(credits)
      : session.metadata.tier !== product ||
        session.metadata.billing_interval !== interval ||
        session.metadata.seller_credits !== String(credits)) ||
    (express
      ? !session.client_secret?.startsWith(session.id + "_secret_") ||
        session.metadata.checkout_surface !== "express"
      : !session.url ||
        new URL(session.url).origin !== "https://checkout.stripe.com" ||
        new URL(session.url).username ||
        new URL(session.url).password)
  )
    throw new Error("Unusable checkout");
  const result = await directGuestStep("bind", {
    request,
    session: session.id,
    expiresAt: new Date(session.expires_at * 1000).toISOString(),
  });
  if (result.bound !== true) return null;
  return {
    requestId: request,
    sessionId: session.id,
    ...(express
      ? { clientSecret: session.client_secret }
      : { url: session.url }),
  };
}
