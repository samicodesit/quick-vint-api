import { createHmac, randomUUID } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import type Stripe from "stripe";
import { z } from "zod";
import catalog from "../src/data/sellerPlans.json";
import { getTrustedTrialIp } from "./freeTrialIpQuota";
import {
  getInvoiceSubscriptionId,
  getPaidSubscriptionPeriod,
} from "../src/utils/subscriptionInvoice";
import { supabase } from "./supabaseClient";

const productionRef = "jqloiovdwjaornnfvmyu";
const productionProject = "prj_0QUxoXo1l1GA95t55hSKCQBJ5v6n";

// Legacy live guest sales are limited to one-time packs. None of the test flows
// may accept production credentials, receipts, or a production database.
export function liveGuestCheckoutEnabled() {
  const env = process.env;
  return (
    env.GUEST_CHECKOUT_LIVE === "true" &&
    env.HOSTED_GUEST_SANDBOX !== "true" &&
    env.LOCAL_GUEST_CHECKOUT_ENABLED !== "true" &&
    env.VERCEL_ENV === "production" &&
    env.VERCEL_PROJECT_ID === productionProject &&
    env.VERCEL_APP_SUPABASE_URL?.replace(/\/$/, "") ===
      `https://${productionRef}.supabase.co` &&
    /^sk_live_[a-zA-Z0-9]+$/.test(env.STRIPE_SECRET_KEY || "") &&
    /^whsec_[a-zA-Z0-9]+$/.test(env.STRIPE_WEBHOOK_SECRET || "")
  );
}

// Do not accept client-supplied forwarding headers or an email exemption.
// Group IPv6 privacy addresses by /64. Use separate HMAC domains from the
// trial counter and never persist or log the source address.
export async function admitLiveGuestPack(
  headers: IncomingHttpHeaders,
  request: string,
  deviceDigest: string,
  email: string,
  product: string,
  previous?: string,
) {
  const secret = process.env.FREE_TRIAL_IP_HASH_KEY;
  const ip = getTrustedTrialIp({
    "x-vercel-forwarded-for": headers["x-vercel-forwarded-for"],
  });
  if (!liveGuestCheckoutEnabled() || !secret || secret.length < 32 || !ip)
    throw new Error("Checkout admission unavailable");
  let network = ip;
  if (ip.includes(":")) {
    const [left, right] = ip.split("::");
    const start = left ? left.split(":") : [];
    const end = right ? right.split(":") : [];
    network =
      start
        .concat(Array(8 - start.length - end.length).fill("0"), end)
        .slice(0, 4)
        .join(":") + "::/64";
  }
  const digest = (purpose: string, value: string) =>
    createHmac("sha256", secret)
      .update("autolister:guest-pack:" + purpose + ":" + value)
      .digest("hex");
  const { data, error } = await supabase.rpc("admit_guest_pack_start", {
    p_network: digest("network", network),
    p_attempt: digest(
      "attempt",
      JSON.stringify([request, deviceDigest, email, product, previous]),
    ),
  });
  if (error || typeof data !== "boolean")
    throw new Error("Checkout admission unavailable");
  return data;
}

export function hostedGuestBuyer() {
  const ref = process.env.HOSTED_GUEST_SUPABASE_REF;
  const email = process.env.HOSTED_GUEST_BUYER?.trim().toLowerCase();
  if (
    process.env.HOSTED_GUEST_SANDBOX !== "true" ||
    process.env.GUEST_CHECKOUT_LIVE === "true" ||
    process.env.LOCAL_GUEST_CHECKOUT_ENABLED === "true" ||
    process.env.VERCEL_PROJECT_ID === productionProject ||
    !ref ||
    !/^[a-z]{20}$/.test(ref) ||
    ref === productionRef ||
    process.env.VERCEL_APP_SUPABASE_URL?.replace(/\/$/, "") !==
      `https://${ref}.supabase.co` ||
    !process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_") ||
    !process.env.STRIPE_SELLER_PACK_10_PRICE_ID?.trim() ||
    !email ||
    !z.email().safeParse(email).success
  )
    return null;
  return email;
}

export function guestReceiptAllowed(row: {
  direct_source?: string | null;
  checkout_email: string;
  price_id: string;
  amount: number;
  billing_interval: string;
  product?: string;
  credits?: number;
  session_id?: string | null;
}) {
  if (
    row.session_id != null &&
    !guestSessionId.safeParse(row.session_id).success
  )
    return false;
  if (process.env.GUEST_CHECKOUT_LIVE === "true") {
    if (row.direct_source) {
      const interval = row.billing_interval;
      return (
        liveGuestCheckoutEnabled() &&
        ["web_guest", "extension_guest"].includes(row.direct_source) &&
        (interval === "once" ||
          interval === "monthly" ||
          interval === "annual") &&
        catalog[interval].some(
          ([id, credits, amount]) =>
            id === row.product &&
            row.credits === credits &&
            row.amount === amount,
        )
      );
    }
    // Paid receipts retain their original price ID even if the catalog later
    // switches Stripe prices. The paid step matches it under the ledger lock.
    const credits = row.amount === 299 ? 10 : row.amount === 699 ? 30 : null;
    return (
      liveGuestCheckoutEnabled() &&
      credits !== null &&
      row.billing_interval === "once" &&
      (row.product === undefined || row.product === "credits_" + credits) &&
      (row.credits === undefined || row.credits === credits)
    );
  }
  if (process.env.HOSTED_GUEST_SANDBOX !== "true") return true;
  const buyer = hostedGuestBuyer();
  if (row.direct_source && buyer) {
    const interval = row.billing_interval;
    return (
      (!row.checkout_email || row.checkout_email === buyer) &&
      (interval === "once" ||
        interval === "monthly" ||
        interval === "annual") &&
      catalog[interval].some(
        ([id, credits, amount]) =>
          id === row.product &&
          row.credits === credits &&
          row.amount === amount,
      )
    );
  }
  return (
    !!buyer &&
    row.checkout_email === buyer &&
    row.billing_interval === "once" &&
    row.price_id === process.env.STRIPE_SELLER_PACK_10_PRICE_ID?.trim() &&
    row.amount === 299 &&
    (row.product === undefined || row.product === "credits_10") &&
    (row.credits === undefined || row.credits === 10)
  );
}

// Shared access predicate also called by directUser for an already paid
// anonymous identity. Keep its existing exported name for that caller.
export function localGuestCheckoutEnabled() {
  if (process.env.GUEST_CHECKOUT_LIVE === "true")
    return liveGuestCheckoutEnabled();
  if (process.env.HOSTED_GUEST_SANDBOX === "true") return !!hostedGuestBuyer();
  if (
    process.env.LOCAL_GUEST_CHECKOUT_ENABLED !== "true" ||
    process.env.VERCEL ||
    process.env.VERCEL_ENV === "production" ||
    !process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_") ||
    !process.env.STRIPE_WEBHOOK_SECRET
  )
    return false;
  if (process.env.NODE_ENV !== "development" && process.env.NODE_ENV !== "test")
    return false;
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(
      new URL(process.env.VERCEL_APP_SUPABASE_URL || "").hostname,
    );
  } catch {
    return false;
  }
}

export async function guestStep(
  action: string,
  input: Record<string, unknown>,
) {
  const { data, error } = await supabase.rpc("guest_checkout_step", {
    p_action: action,
    p_input: input,
  });
  if (error || !data || typeof data !== "object" || Array.isArray(data))
    throw new Error("Guest checkout unavailable");
  return data;
}

export async function directGuestStep(
  action: string,
  input: Record<string, unknown>,
) {
  const { data, error } = await supabase.rpc("direct_guest_step", {
    p_action: action,
    p_input: input,
  });
  if (error || !data || typeof data !== "object" || Array.isArray(data))
    throw new Error("Checkout unavailable");
  return data;
}

const objectId = (obj: string | { id?: string } | null) =>
  typeof obj === "string" ? obj : obj?.id || null;
export const guestSessionId = z
  .string()
  .refine((id) =>
    liveGuestCheckoutEnabled()
      ? /^cs_live_[a-zA-Z0-9]{1,220}$/.test(id)
      : /^cs_test_[a-zA-Z0-9]{1,220}$/.test(id),
  );

export function matchesGuestMode(livemode: boolean | undefined) {
  if (liveGuestCheckoutEnabled()) return livemode === true;
  if (!localGuestCheckoutEnabled()) return false;
  // The local fixtures predate the mode field on some nested objects.
  return (
    livemode === false ||
    (process.env.NODE_ENV === "test" &&
      process.env.LOCAL_GUEST_CHECKOUT_ENABLED === "true" &&
      livemode === undefined)
  );
}

function ended(status: string) {
  return status === "canceled" || status === "incomplete_expired";
}

// Check every matching customer, including a profile's original customer when
// their email has changed. Partial Stripe results are not permission to sell.
export async function subscriptionConflict(
  stripe: Stripe,
  email: string,
  options: {
    customer?: string;
    excludeSubscription?: string;
    startingRequest?: string;
  },
) {
  const owners = await stripe.customers.list({ email, limit: 100 });
  if (
    owners.has_more ||
    owners.data.some(
      (owner) =>
        !owner.id ||
        !matchesGuestMode(owner.livemode) ||
        owner.email?.trim().toLowerCase() !== email,
    )
  )
    return true;
  const ids = new Set(owners.data.map((owner) => owner.id));
  if (options.customer) ids.add(options.customer);
  for (const customer of ids) {
    const subscriptions = await stripe.subscriptions.list({
      customer,
      status: "all",
      limit: 100,
    });
    if (
      subscriptions.has_more ||
      subscriptions.data.some(
        (s) => s.id !== options.excludeSubscription && !ended(s.status),
      )
    )
      return true;
    if (options.startingRequest) {
      const sessions = await stripe.checkout.sessions.list({
        customer,
        status: "open",
        limit: 100,
      });
      if (
        sessions.has_more ||
        sessions.data.some(
          (s) =>
            s.mode === "subscription" &&
            s.metadata?.guest_checkout_request !== options.startingRequest,
        )
      )
        return true;
    }
  }
  return false;
}

async function checkAddress(
  stripe: Stripe,
  action: "check" | "member-check",
  input: { email: string; request: string; interval: string },
) {
  let check = await guestStep(action, input);
  if (check.memberSession) {
    guestSessionId.parse(check.memberSession);
    const session = await stripe.checkout.sessions.retrieve(
      check.memberSession,
    );
    const expired =
      session.status === "expired" && session.payment_status === "unpaid";
    if (
      session.id !== check.memberSession ||
      !matchesGuestMode(session.livemode) ||
      (!expired &&
        !(session.status === "complete" && session.payment_status === "paid"))
    )
      return null;
    // A paid member session is held until its ledger entry or subscription
    // is visible locally. A missing session binding always fails closed.
    const result = await guestStep("member-clear", {
      email: input.email,
      session: session.id,
      subscription: objectId(session.subscription),
      expired,
    });
    if (!result.cleared) return null;
    check = await guestStep(action, input);
  }
  if (!check.checked) return null;
  if (check.stale) {
    guestSessionId.parse(check.stale);
    const previous = await stripe.checkout.sessions.retrieve(check.stale);
    if (
      previous.id !== check.stale ||
      !matchesGuestMode(previous.livemode) ||
      previous.status !== "expired" ||
      previous.payment_status !== "unpaid" ||
      previous.metadata?.guest_checkout_request !== check.request ||
      !check.customer ||
      objectId(previous.customer) !== check.customer
    )
      return null;
  }
  return check;
}

export async function prepareMemberCheckout(
  stripe: Stripe,
  email: string,
  pack: boolean,
) {
  if (process.env.HOSTED_GUEST_SANDBOX === "true") return null;
  // Never block a member on the strength of an unverified, unpaid intent.
  if (liveGuestCheckoutEnabled() && !pack) {
    const { data, error } = await supabase.rpc(
      "has_direct_guest_subscription",
      { p_email: email.trim().toLowerCase() },
    );
    if (error || data !== false) return null;
  }
  if (!localGuestCheckoutEnabled() || liveGuestCheckoutEnabled())
    return {
      reserve: async () => true,
      bind: async (_session: Stripe.Checkout.Session) => true,
    };
  const input = {
    email: email.trim().toLowerCase(),
    interval: pack ? "once" : "recurring",
    request: randomUUID(),
  };
  const check = await checkAddress(stripe, "member-check", input);
  if (!check) return null;
  return {
    // Only the local pilot uses cross-checkout holds. Finish all Stripe
    // preparation first. Never return the losing URL or client secret.
    reserve: async (session?: Stripe.Checkout.Session) => {
      if (
        session &&
        (!matchesGuestMode(session.livemode) ||
          !guestSessionId.safeParse(session.id).success)
      )
        return false;
      const result = await guestStep("member-start", {
        ...input,
        expiredSession: check.stale,
      });
      if (result.reserved === true) return true;
      if (session && session.status === "open")
        await stripe.checkout.sessions.expire(session.id);
      return false;
    },
    bind: async (session: Stripe.Checkout.Session) =>
      !session.livemode &&
      guestSessionId.safeParse(session.id).success &&
      (await guestStep("member-bind", { ...input, session: session.id }))
        .bound === true,
  };
}

export async function reserveGuestCheckout(
  stripe: Stripe,
  input: {
    request: string;
    email: string;
    deviceDigest: string;
    owner?: string;
    previousSession?: string;
    product: string;
    interval: string;
    price: string;
    amount: string | number;
    credits: string | number;
  },
) {
  if (
    !localGuestCheckoutEnabled() ||
    !guestReceiptAllowed({
      checkout_email: input.email,
      price_id: input.price,
      amount: Number(input.amount),
      billing_interval: input.interval,
      product: input.product,
      credits: Number(input.credits),
    })
  )
    return null;
  const check = await checkAddress(stripe, "check", input);
  if (!check) return null;
  // Only an authenticated repeat purchase can recover its own already-open
  // session. Keep the original UUID in all Stripe idempotency keys and tags.
  if (input.previousSession && check.reuse) {
    input = { ...input, request: z.uuid().parse(check.reuse) };
  }
  if (input.interval !== "once") {
    if (check.existingSubscription) {
      const previous = await stripe.subscriptions.retrieve(
        check.existingSubscription,
      );
      if (previous.id !== check.existingSubscription || !ended(previous.status))
        return null;
    }
    if (
      await subscriptionConflict(stripe, input.email, {
        customer: check.existingCustomer,
        startingRequest: input.request,
      })
    )
      return null;
  }
  const row = await guestStep("start", {
    ...input,
    existingCustomer: check.existingCustomer,
    existingSubscription: check.existingSubscription,
    expiredSession: check.stale,
  });
  if (
    !guestReceiptAllowed(row) ||
    row.request_id !== input.request ||
    row.checkout_email !== input.email
  )
    return null;
  // Never reuse a pre-existing customer's saved details in a guest checkout.
  const customer = row.customer_id
    ? await stripe.customers.retrieve(row.customer_id)
    : await stripe.customers.create(
        {
          email: input.email,
          metadata: { guest_checkout_request: input.request },
        },
        { idempotencyKey: "guest_customer:" + input.request },
      );
  if (
    customer.deleted ||
    !matchesGuestMode(customer.livemode) ||
    !customer.id ||
    customer.email?.trim().toLowerCase() !== input.email ||
    customer.metadata?.guest_checkout_request !== input.request
  )
    return null;
  const result = await guestStep("customer", {
    request: input.request,
    email: input.email,
    customer: customer.id,
  });
  if (!result.bound) return null;
  return {
    request: input.request,
    customer: customer.id,
    sessionId: row.session_id as string | null,
  };
}

export async function recordGuestPayment(stripe: Stripe, event: Stripe.Event) {
  if (
    event.type !== "checkout.session.completed" &&
    event.type !== "checkout.session.async_payment_succeeded"
  )
    return false;
  const checkout = event.data.object;
  const request = checkout.metadata?.guest_checkout_request;
  // Member clients can supply their own attribution source. Only the
  // server-issued guest request tag routes payment into the receipt ledger.
  if (!request) return false;
  if (
    !matchesGuestMode(event.livemode) ||
    !matchesGuestMode(checkout.livemode) ||
    !z.uuid().safeParse(request).success
  )
    throw new Error("Guest payment gated");
  guestSessionId.parse(checkout.id);
  if (checkout.payment_status !== "paid") return true;
  await settleGuestPayment(stripe, checkout.id, request);
  return true;
}

// The sandbox can poll a session already bound in the ledger if the signed
// event is delayed. Both paths retrieve the full receipt directly from Stripe.
export async function pollHostedGuestPack(
  stripe: Stripe,
  id: string,
  request: string,
) {
  if (!localGuestCheckoutEnabled()) throw new Error("Guest payment gated");
  guestSessionId.parse(id);
  z.uuid().parse(request);
  return settleGuestPayment(stripe, id, request, true);
}

async function settleGuestPayment(
  stripe: Stripe,
  id: string,
  request: string,
  polling = false,
) {
  const session = await stripe.checkout.sessions.retrieve(id, {
    expand: ["line_items.data.price"],
  });
  const hosted = !!hostedGuestBuyer() || liveGuestCheckoutEnabled();
  const direct = session.metadata?.direct_checkout === "1";
  if (
    hosted &&
    (session.id !== id ||
      !matchesGuestMode(session.livemode) ||
      (session.mode !== "payment" &&
        !(direct && session.mode === "subscription")) ||
      session.metadata?.guest_checkout_request !== request ||
      !["extension_guest", "web_guest"].includes(session.metadata.source) ||
      (session.mode === "payment" &&
        session.metadata.purchase_type !== "credit_pack"))
  )
    throw new Error("Guest payment mismatch");
  if (polling && session.payment_status !== "paid")
    return {
      paid: false,
      expired:
        session.status === "expired" && session.payment_status === "unpaid",
    };
  const line = session.line_items?.data[0];
  const pack = session.mode === "payment";
  const payment = objectId(
    pack ? session.payment_intent : session.subscription,
  );
  const email = session.customer_details?.email?.trim().toLowerCase();
  if (
    session.id !== id ||
    !matchesGuestMode(session.livemode) ||
    session.metadata?.guest_checkout_request !== request ||
    session.status !== "complete" ||
    session.payment_status !== "paid" ||
    !email ||
    !payment ||
    (!pack && session.mode !== "subscription") ||
    session.currency !== "eur" ||
    !line?.price ||
    session.line_items?.has_more ||
    session.line_items?.data.length !== 1 ||
    line.quantity !== 1 ||
    line.price.type !== (pack ? "one_time" : "recurring") ||
    line.amount_total !== session.amount_total ||
    (pack ? !payment.startsWith("pi_") : !payment.startsWith("sub_"))
  )
    throw new Error("Guest payment mismatch");
  if (hosted || direct) {
    const row = await guestStep("state", { request });
    const customer = objectId(session.customer);
    if (
      !guestReceiptAllowed(row) ||
      !customer ||
      Boolean(row.direct_source) !== direct ||
      (direct &&
        (row.direct_source !== session.metadata.source ||
          row.express !== (session.metadata.checkout_surface === "express") ||
          (row.billing_interval === "once") !== pack ||
          (hostedGuestBuyer() && hostedGuestBuyer() !== email))) ||
      row.session_id !== id ||
      row.request_id !== request ||
      ((!direct || row.checkout_email) && row.checkout_email !== email) ||
      ((!direct || row.customer_id) && row.customer_id !== customer) ||
      row.price_id !== line.price.id ||
      row.amount !== session.amount_total ||
      (pack
        ? session.metadata?.pack_id !== row.product ||
          session.metadata?.credits !== String(row.credits)
        : session.metadata?.tier !== row.product ||
          session.metadata?.seller_credits !== String(row.credits) ||
          session.metadata?.billing_interval !== row.billing_interval ||
          session.consent?.terms_of_service !== "accepted" ||
          line.price.recurring?.interval !==
            (row.billing_interval === "annual" ? "year" : "month")) ||
      !matchesGuestMode(line.price.livemode) ||
      line.price.currency !== "eur" ||
      line.price.unit_amount !== row.amount ||
      row.released_at ||
      (
        await verifyGuestPurchase(stripe, {
          ...row,
          payment_id: payment,
          customer_id: customer,
          checkout_email: email,
        })
      ).code
    )
      throw new Error("Guest receipt mismatch");
  }
  const result = await (direct ? directGuestStep : guestStep)("paid", {
    request,
    session: id,
    email,
    payment,
    customer: objectId(session.customer),
    amount: session.amount_total,
    price: line.price.id,
  });
  if (!result.paid) throw new Error("Guest receipt not recorded");
  return { paid: true, expired: false };
}

// Guest subscriptions can arrive before Checkout, before signup or even
// before the browser receives its URL. Hold these events for a verified
// owner. A claim settles the current subscription and most recent invoice.
export async function pendingGuestSubscription(
  subscription: Stripe.Subscription,
) {
  const request = subscription.metadata?.guest_checkout_request;
  if (!request) return false;
  if (!localGuestCheckoutEnabled() || !matchesGuestMode(subscription.livemode))
    throw new Error("Guest subscription gated");
  if (liveGuestCheckoutEnabled() || hostedGuestBuyer()) {
    const row = await guestStep("state", { request });
    if (
      !row.direct_source ||
      !guestReceiptAllowed(row) ||
      row.billing_interval === "once" ||
      row.request_id !== request ||
      (row.payment_id && row.payment_id !== subscription.id) ||
      (row.customer_id && row.customer_id !== objectId(subscription.customer))
    )
      throw new Error("Guest subscription mismatch");
  }
  const result = await guestStep("observe", {
    request,
    subscription: subscription.id,
  });
  if (typeof result.pending !== "boolean")
    throw new Error("Missing guest subscription");
  return result.pending;
}

export async function verifyGuestPurchase(
  stripe: Stripe,
  row: {
    direct_source?: string | null;
    product?: string;
    credits?: number;
    payment_id: string;
    customer_id: string;
    checkout_email: string;
    price_id: string;
    amount: number;
    billing_interval: string;
    request_id: string;
  },
) {
  if (!localGuestCheckoutEnabled() || !guestReceiptAllowed(row))
    return { code: "payment_unavailable" };
  if (row.billing_interval === "once") {
    const intent = await stripe.paymentIntents.retrieve(row.payment_id, {
      expand: ["latest_charge"],
    });
    const charge = intent.latest_charge;
    if (
      intent.id !== row.payment_id ||
      objectId(intent.customer) !== row.customer_id ||
      !matchesGuestMode(intent.livemode) ||
      intent.currency !== "eur" ||
      intent.status !== "succeeded" ||
      intent.amount_received !== row.amount ||
      !charge ||
      typeof charge === "string" ||
      ((hostedGuestBuyer() || liveGuestCheckoutEnabled()) &&
        (!matchesGuestMode(charge.livemode) ||
          objectId(charge.customer) !== row.customer_id ||
          charge.status !== "succeeded" ||
          charge.captured !== true ||
          charge.amount_captured !== row.amount ||
          intent.metadata?.guest_checkout_request !== row.request_id ||
          objectId(charge.payment_intent) !== intent.id ||
          charge.currency !== "eur" ||
          charge.amount !== row.amount ||
          charge.refunded !== false ||
          charge.disputed !== false)) ||
      !charge.paid ||
      charge.amount_refunded !== 0 ||
      charge.disputed
    )
      return { code: "payment_unavailable" };
    return {};
  }
  const sub = await stripe.subscriptions.retrieve(row.payment_id);
  const item = sub.items.data[0];
  const invoiceId = objectId(sub.latest_invoice);
  if (
    !invoiceId ||
    !matchesGuestMode(sub.livemode) ||
    sub.id !== row.payment_id ||
    sub.status !== "active" ||
    sub.metadata.guest_checkout_request !== row.request_id ||
    objectId(sub.customer) !== row.customer_id ||
    sub.items.has_more ||
    sub.items.data.length !== 1 ||
    item?.price.id !== row.price_id ||
    item.quantity !== 1
  )
    return { code: "payment_unavailable" };
  const invoice = await stripe.invoices.retrieve(invoiceId);
  const period = getPaidSubscriptionPeriod(invoice);
  if (
    invoice.id !== invoiceId ||
    !matchesGuestMode(invoice.livemode) ||
    invoice.status !== "paid" ||
    invoice.amount_paid <= 0 ||
    (row.direct_source &&
      (invoice.amount_paid !== row.amount || invoice.currency !== "eur")) ||
    getInvoiceSubscriptionId(invoice) !== sub.id ||
    objectId(invoice.customer) !== row.customer_id ||
    !period ||
    Date.parse(period.end) !== item.current_period_end * 1000 ||
    Date.parse(period.end) <= Date.now()
  )
    return { code: "payment_unavailable" };
  if (
    await subscriptionConflict(stripe, row.checkout_email, {
      customer: row.customer_id,
      excludeSubscription: sub.id,
    })
  )
    return { code: "subscription_conflict" };
  return {
    invoice: invoiceId,
    periodEnd: period.end,
    canceling: sub.cancel_at_period_end,
  };
}
