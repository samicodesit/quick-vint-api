import { createHash } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import Stripe from "stripe";
import { z } from "zod";
import catalog from "../../src/data/sellerPlans.json";
import { CHROME_EXTENSION_ORIGIN } from "../../utils/allowedOrigins";
import { handleCheckoutCors } from "../../utils/checkoutCors";
import {
  isAllowedMobileRedirectOrigin,
  isMobileWebEnabled,
} from "../../utils/mobileWeb";
import { supabase } from "../../utils/supabaseClient";
import { getDirectUser } from "../../utils/directUser";
import {
  admitLiveGuestPack,
  guestReceiptAllowed,
  hostedGuestBuyer,
  liveGuestCheckoutEnabled,
  matchesGuestMode,
  pollHostedGuestPack,
  guestSessionId,
  guestStep,
  localGuestCheckoutEnabled,
  reserveGuestCheckout,
  verifyGuestPurchase,
} from "../../utils/guestCheckout";
import { recoverGuestPurchases } from "../../utils/guestRecovery";
import { checkedSellerPrice } from "../../utils/sellerCheckout";
import { createDirectCheckout } from "../../utils/directCheckout";
import {
  AUTOLISTER_CHECKOUT_BRANDING,
  AUTOLISTER_CREDIT_PAYMENT_DATA,
} from "../../utils/stripeCheckoutBranding";
import { getSubscriptionCheckoutDisclosure } from "../../utils/subscriptionDisclosure";

// The signed webhook remains authoritative. Collapse rapid status polls from
// several open batch tabs into a single fallback Stripe read per warm worker.
const nextLookup = new Map<string, number>();
function allowFallback(session: string) {
  const now = Date.now();
  if ((nextLookup.get(session) ?? 0) > now) return false;
  if (nextLookup.size >= 512) {
    for (const [id, until] of nextLookup)
      if (until <= now) nextLookup.delete(id);
    if (nextLookup.size >= 512) return false;
  }
  nextLookup.set(session, now + 8000);
  return true;
}

const deviceDigest = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .transform((key) => createHash("sha256").update(key).digest("hex"));
const start = {
  deviceKey: deviceDigest,
  action: z.literal("start"),
  requestId: z.uuid(),
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
};
// Attribution is optional. Only the digest reaches the order transaction.
// The receipt never authorizes a payment, a sign-in or a transfer.
const draftReceipt = z
  .uuid()
  .transform((receipt) =>
    createHash("sha256").update(receipt.toLowerCase()).digest("hex"),
  )
  .optional();
const topup = {
  action: z.literal("topup"),
  requestId: z.uuid(),
  deviceKey: deviceDigest,
  previousSessionId: guestSessionId,
};
const subscription = {
  checkoutType: z.literal("subscription"),
  tier: z.enum(["starter", "pro"]),
  interval: z.enum(["monthly", "annual"]),
};
const creditPack = {
  checkoutType: z.literal("credit_pack"),
  packId: z.enum(["credits_10", "credits_30"]),
};
const schema = z.union([
  z.strictObject({
    ...start,
    ...creditPack,
    direct: z.literal(true),
    draftReceipt,
    email: z.never().optional(),
    express: z.boolean().optional(),
  }),
  z.strictObject({
    ...start,
    ...subscription,
    direct: z.literal(true),
    draftReceipt,
  }),
  z.strictObject({ ...start, ...subscription }),
  z.strictObject({ ...start, ...creditPack }),
  z.strictObject({ ...topup, ...subscription }),
  z.strictObject({ ...topup, ...creditPack }),
  z.strictObject({ action: z.literal("status"), sessionId: guestSessionId }),
  z.strictObject({
    action: z.literal("cancel"),
    sessionId: guestSessionId,
    deviceKey: deviceDigest,
  }),
  z.strictObject({
    action: z.literal("claim"),
    sessionId: guestSessionId.optional(),
    deviceKey: deviceDigest.optional(),
  }),
]);
function redirect(path: "success" | "cancel", base: string | undefined) {
  // The installed extension accepts the exact production origin and /success.
  if (liveGuestCheckoutEnabled())
    return `https://autolister.app/${path}?session_id={CHECKOUT_SESSION_ID}`;
  if (!base) throw new Error("Missing redirect");
  const url = new URL(base);
  if (
    url.protocol !== "https:" &&
    !["localhost", "127.0.0.1"].includes(url.hostname)
  )
    throw new Error("Invalid redirect");
  return base + "?session_id={CHECKOUT_SESSION_ID}";
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  const fail = (status: number, code: string) =>
    res.status(status).json({ code });
  if (!localGuestCheckoutEnabled()) return fail(404, "checkout_unavailable");
  const origin = req.headers.origin;
  const web =
    isMobileWebEnabled() &&
    isAllowedMobileRedirectOrigin(origin) &&
    (!liveGuestCheckoutEnabled() || origin === "https://autolister.app");
  if (!web && origin !== CHROME_EXTENSION_ORIGIN)
    return fail(403, "origin_denied");
  if (!(await handleCheckoutCors(req, res))) return;
  if (req.method !== "POST") return fail(405, "invalid_request");
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json")
    return fail(415, "invalid_request");
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return fail(400, "invalid_request");
  const body = parsed.data;
  const sandboxBuyer = hostedGuestBuyer();
  try {
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {});
    const token = req.headers.authorization?.match(/^Bearer\s+(\S+)$/)?.[1];
    if (body.action === "start" || body.action === "topup") {
      const live = liveGuestCheckoutEnabled();
      // Keep fulfillment and verified recovery active during a sales pause.
      if (live && process.env.GUEST_CHECKOUT_PAUSED === "true")
        return fail(503, "checkout_unavailable");
      if (body.action === "start" && "direct" in body) {
        if (token) return fail(409, "account_changed");
        const express = "express" in body && body.express === true;
        if (express && (!web || process.env.STRIPE_SELLER_EXPRESS !== "true"))
          return fail(403, "checkout_unavailable");
        const product =
          body.checkoutType === "credit_pack" ? body.packId : body.tier;
        const interval =
          body.checkoutType === "credit_pack" ? "once" : body.interval;
        if (sandboxBuyer && body.email && body.email !== sandboxBuyer)
          return fail(403, "checkout_unavailable");
        if (
          live &&
          !(await admitLiveGuestPack(
            req.headers,
            body.requestId,
            body.deviceKey,
            body.email || "",
            product + (express ? ":express" : ""),
          ))
        ) {
          res.setHeader("Retry-After", "60");
          return fail(429, "checkout_limited");
        }
        const price = await checkedSellerPrice(stripe, product, interval);
        const [, credits, amount] = catalog[interval].find(
          ([key]) => key === product,
        )!;
        const destination = (outcome: "success" | "cancel") =>
          web
            ? origin +
              "/app?checkout=" +
              outcome +
              "&guest_pack=" +
              body.requestId
            : redirect(
                outcome,
                outcome === "success"
                  ? process.env.STRIPE_SUCCESS_URL
                  : process.env.STRIPE_CANCEL_URL,
              );
        const checkout = await createDirectCheckout(
          stripe,
          {
            request: body.requestId,
            deviceDigest: body.deviceKey,
            ...(body.draftReceipt ? { draftDigest: body.draftReceipt } : {}),
            source: web ? "web_guest" : "extension_guest",
            express,
            email: body.email,
            product,
            interval,
            price,
            credits: Number(credits),
            amount: Number(amount),
          },
          destination("success"),
          destination("cancel"),
        );
        return checkout
          ? res.status(200).json(checkout)
          : fail(409, "purchase_exists");
      }
      // A subscription requires a verified account for confirmation and
      // ongoing access to the billing portal.
      if ((live || web) && body.checkoutType !== "credit_pack")
        return fail(401, "signin_required");
      if (web && body.action === "start" && token)
        return fail(409, "account_changed");
      let buyer: { email: string; previousSession?: string; owner?: string };
      if (body.action === "topup") {
        if (!token) return fail(401, "signin_required");
        const {
          data: { user },
          error,
        } = await getDirectUser(token);
        if (error || !user?.id) return fail(401, "signin_required");
        if (user.is_anonymous !== true || user.phone || user.email)
          return fail(403, "device_mismatch");
        const previous = await guestStep("state", {
          session: body.previousSessionId,
        });
        if (
          !guestReceiptAllowed(previous) ||
          previous.session_id !== body.previousSessionId ||
          previous.billing_interval !== "once" ||
          previous.claimed_by !== user.id ||
          previous.device_digest !== body.deviceKey ||
          !previous.paid_at ||
          !previous.checkout_email
        )
          return fail(403, "device_mismatch");
        buyer = {
          email: previous.checkout_email,
          previousSession: body.previousSessionId,
          owner: user.id,
        };
      } else {
        buyer = { email: body.email };
      }
      const pack = body.checkoutType === "credit_pack";
      const product = pack ? body.packId : body.tier;
      const interval = pack ? "once" : body.interval;
      if (
        sandboxBuyer &&
        (buyer.email !== sandboxBuyer || product !== "credits_10")
      )
        return fail(403, "checkout_unavailable");
      if (
        live &&
        !(await admitLiveGuestPack(
          req.headers,
          body.requestId,
          body.deviceKey,
          buyer.email,
          product,
          buyer.previousSession,
        ))
      ) {
        res.setHeader("Retry-After", "60");
        return fail(429, "checkout_limited");
      }
      const price = await checkedSellerPrice(stripe, product, interval);
      const [, credits, amount] = catalog[interval].find(
        ([key]) => key === product,
      )!;
      const row = await reserveGuestCheckout(stripe, {
        request: body.requestId,
        ...buyer,
        deviceDigest: body.deviceKey,
        product,
        interval,
        price,
        credits,
        amount,
      });
      if (!row) return fail(409, "purchase_exists");
      const request = row.request;
      const source = web ? "web_guest" : "extension_guest";
      const returnUrl = (outcome: "success" | "cancel") =>
        web
          ? origin + "/app?checkout=" + outcome + "&guest_pack=" + request
          : redirect(
              outcome,
              outcome === "success"
                ? process.env.STRIPE_SUCCESS_URL
                : process.env.STRIPE_CANCEL_URL,
            );
      const tag = { guest_checkout_request: request };
      const disclosure = pack
        ? null
        : getSubscriptionCheckoutDisclosure(interval);
      const session = row.sessionId
        ? await stripe.checkout.sessions.retrieve(row.sessionId)
        : await stripe.checkout.sessions.create(
            {
              ...AUTOLISTER_CHECKOUT_BRANDING,
              ...(disclosure || {}),
              mode: pack ? "payment" : "subscription",
              customer: row.customer,
              line_items: [{ price, quantity: 1 }],
              adaptive_pricing: { enabled: false },
              success_url: returnUrl("success"),
              cancel_url: returnUrl("cancel"),
              ...(pack
                ? {
                    payment_intent_data: {
                      ...AUTOLISTER_CREDIT_PAYMENT_DATA,
                      metadata: tag,
                    },
                  }
                : { subscription_data: { metadata: tag } }),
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
            { idempotencyKey: "guest_checkout:" + request },
          );
      if (session.status !== "open" || session.payment_status !== "unpaid")
        return fail(409, "purchase_exists");
      const checkoutUrl = session.url ? new URL(session.url) : null;
      if (
        !guestSessionId.safeParse(session.id).success ||
        (row.sessionId && session.id !== row.sessionId) ||
        !matchesGuestMode(session.livemode) ||
        ((sandboxBuyer || live || web) &&
          (session.mode !== "payment" ||
            session.metadata?.pack_id !== product ||
            session.metadata.credits !== String(credits) ||
            session.metadata.source !== source ||
            session.metadata.purchase_type !== "credit_pack" ||
            session.currency !== "eur" ||
            session.amount_total !== amount)) ||
        session.customer !== row.customer ||
        session.metadata?.guest_checkout_request !== request ||
        !session.url ||
        checkoutUrl?.origin !== "https://checkout.stripe.com" ||
        checkoutUrl.username ||
        checkoutUrl.password
      )
        return fail(503, "service_unavailable");
      const result = await guestStep("bind", {
        request,
        session: session.id,
        customer: row.customer,
        expiresAt: new Date(session.expires_at * 1000).toISOString(),
      });
      if (!result.bound) return fail(409, "purchase_exists");
      return res.status(200).json({
        url: session.url,
        sessionId: session.id,
        ...(web ? { requestId: request } : {}),
      });
    }

    if (body.action === "cancel") {
      const row = await guestStep("state", { session: body.sessionId });
      if (
        row.direct_source
          ? row.direct_source !== (web ? "web_guest" : "extension_guest")
          : !web
      )
        return fail(403, "origin_denied");
      if (
        !guestReceiptAllowed(row) ||
        row.session_id !== body.sessionId ||
        row.device_digest !== body.deviceKey ||
        (!row.direct_source && row.billing_interval !== "once")
      )
        return fail(403, "device_mismatch");
      if (row.paid_at || row.claimed_by)
        return res.status(200).json({ expired: false });
      if (row.released_at) return res.status(200).json({ expired: true });
      const session = await stripe.checkout.sessions.retrieve(body.sessionId);
      if (
        session.id !== body.sessionId ||
        !matchesGuestMode(session.livemode) ||
        session.metadata?.source !== (row.direct_source || "web_guest") ||
        session.metadata?.guest_checkout_request !== row.request_id ||
        session.customer !== row.customer_id ||
        session.mode !==
          (row.billing_interval === "once" ? "payment" : "subscription")
      )
        return fail(409, "checkout_unavailable");
      const current =
        session.status === "open" && session.payment_status === "unpaid"
          ? await stripe.checkout.sessions.expire(session.id)
          : session;
      if (
        current.id !== session.id ||
        current.status !== "expired" ||
        !matchesGuestMode(current.livemode) ||
        current.payment_status !== "unpaid"
      )
        return res.status(200).json({ expired: false });
      const { data, error } = await supabase.rpc("release_web_checkout", {
        p_session: session.id,
        p_request: row.request_id,
        p_digest: body.deviceKey,
      });
      if (error || data !== true) return fail(503, "service_unavailable");
      return res.status(200).json({ expired: true });
    }

    if (body.action === "status") {
      const session = body.sessionId;
      const row = await guestStep("state", { session });
      if (row.session_id !== session || !guestReceiptAllowed(row))
        return fail(404, "checkout_unavailable");
      if (row.released_at && !row.paid_at)
        return res
          .status(200)
          .json({ paid: false, expired: true, claimed: false });
      if (
        !row.paid_at &&
        (sandboxBuyer ||
          (row.direct_source &&
            Date.parse(row.created_at) + 2000 <= Date.now() &&
            (!liveGuestCheckoutEnabled() || allowFallback(session))))
      ) {
        const status = await pollHostedGuestPack(
          stripe,
          session,
          row.request_id,
        );
        return res
          .status(200)
          .json({ ...status, claimed: Boolean(row.claimed_by) });
      }
      const paid = !!row.paid_at;
      // An async payment or late webhook can outlive the Checkout URL.
      // Never invite a second payment solely because the clock elapsed.
      let expired = false;
      if (!paid && Date.parse(row.expires_at) <= Date.now()) {
        const current = await stripe.checkout.sessions.retrieve(session);
        if (
          current.id !== session ||
          !matchesGuestMode(current.livemode) ||
          current.metadata?.guest_checkout_request !== row.request_id
        )
          return fail(503, "service_unavailable");
        expired =
          current.status === "expired" && current.payment_status === "unpaid";
      }
      return res
        .status(200)
        .json({ paid, expired, claimed: Boolean(row.claimed_by) });
    }
    if (!token) return fail(401, "signin_required");
    const {
      data: { user },
      error,
    } = await getDirectUser(token, { guestCheckout: true });
    if (error || !user?.id) return fail(401, "signin_required");
    const anonymous = user.is_anonymous === true;
    let recovered = false;
    if (anonymous) {
      if (!body.sessionId || !body.deviceKey || user.email || user.phone)
        return fail(403, "device_mismatch");
    } else {
      if (!user.email_confirmed_at || !user.email)
        return fail(401, "signin_required");
      if (sandboxBuyer && user.email.trim().toLowerCase() !== sandboxBuyer)
        return fail(403, "email_mismatch");
      const recovery = await recoverGuestPurchases(
        user.id,
        body.sessionId,
        stripe,
      );
      if (recovery.code)
        return fail(
          recovery.code === "email_mismatch" ? 403 : 409,
          recovery.code,
        );
      recovered = recovery.claimed;
      if (recovered && process.env.USER_MODELS_ENABLED === "true") {
        // A temporary model outage must never roll back or reject a paid checkout.
        try {
          const { error } = await supabase.rpc("guest_model_step", {
            p_digest: null,
            p_action: "recover",
            p_input: { owner: user.id },
          });
          if (error) throw error;
        } catch {
          console.warn("Guest model transfer deferred");
        }
      }
    }
    // Reopening the browser may lose the session ID. In that case the
    // database looks up receipts via the authenticated user's verified email.
    const rows = body.sessionId
      ? [await guestStep("state", { session: body.sessionId })]
      : (await guestStep("recover", { owner: user.id })).pending;
    let conflict: string | undefined;
    for (const row of rows) {
      if (
        !guestReceiptAllowed(row) ||
        !row.session_id ||
        (body.sessionId && row.session_id !== body.sessionId)
      )
        return fail(404, "checkout_unavailable");
      if (!row.paid_at) return fail(409, "payment_pending");
      const mismatch = anonymous ? "device_mismatch" : "email_mismatch";
      if (
        (anonymous
          ? row.device_digest !== body.deviceKey
          : user.email?.trim().toLowerCase() !== row.checkout_email) ||
        (row.claimed_by && row.claimed_by !== user.id)
      )
        return fail(403, mismatch);
      // Recheck the device identity inside the SQL lock even on a replay.
      if (!anonymous && row.claimed_by === user.id) continue;
      const payment =
        row.claimed_by === user.id
          ? { code: undefined }
          : await verifyGuestPurchase(stripe, row);
      if (payment.code) {
        conflict = payment.code;
        continue;
      }
      const result = await guestStep("claim", {
        session: row.session_id,
        owner: user.id,
        ...(anonymous ? { deviceDigest: body.deviceKey } : {}),
        revision: row.revision,
        ...payment,
      });
      if (
        result.code === "email_mismatch" ||
        result.code === "device_mismatch" ||
        result.claimed === false
      )
        return fail(403, mismatch);
      if (result.claimed !== true) conflict = result.code || "payment_pending";
    }
    if (conflict) return fail(409, conflict);
    // Only the authenticated paying device, after the locked claim, may
    // display its checkout address. Never include it in public status polls
    // or use it as an Auth identity.
    const checkoutEmail =
      anonymous && rows[0]?.direct_source ? rows[0].checkout_email : undefined;
    return res.status(200).json({
      claimed: recovered || rows.length > 0,
      ...(checkoutEmail ? { checkoutEmail } : {}),
    });
  } catch {
    return fail(503, "service_unavailable");
  }
}
