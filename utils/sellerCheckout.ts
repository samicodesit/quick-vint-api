import type Stripe from "stripe";
import catalog from "../src/data/sellerPlans.json";
import { sellerPriceId, isReservedPrice } from "./tierConfig";

export async function checkedSellerPrice(
  stripe: Stripe,
  id: string,
  mode: unknown,
) {
  if (mode !== "monthly" && mode !== "annual" && mode !== "once")
    throw new Error("Invalid seller interval");
  const row = catalog[mode].find(([key]) => key === id);
  if (!row) throw new Error("Invalid seller product");
  const key = (
    interval: keyof typeof catalog,
    tier: string,
    credits: number | string,
  ) =>
    interval === "once"
      ? process.env[`STRIPE_SELLER_PACK_${credits}_PRICE_ID`]?.trim()
      : sellerPriceId(tier, interval);
  const priceId = key(mode, id, row[1]);
  if (
    !priceId ||
    isReservedPrice(priceId) ||
    (Object.keys(catalog) as (keyof typeof catalog)[])
      .flatMap((interval) =>
        catalog[interval].map(([tier, n]) => key(interval, String(tier), n)),
      )
      .filter((v) => v === priceId).length !== 1
  )
    throw new Error("Missing or duplicate seller price");
  const price = await stripe.prices.retrieve(priceId);
  if (
    !price.active ||
    price.currency !== "eur" ||
    price.unit_amount !== row[2] ||
    (mode === "once"
      ? price.type !== "one_time"
      : price.recurring?.interval !== (mode === "annual" ? "year" : "month") ||
        price.recurring?.interval_count !== 1 ||
        price.recurring.usage_type === "metered")
  )
    throw new Error("Seller price does not match the catalog");
  return priceId;
}

// Keep the Elements API version isolated from the existing hosted integration.
export async function sellerSession(
  stripe: Stripe,
  params: Stripe.Checkout.SessionCreateParams,
  express: boolean,
  idempotencyKey?: string,
) {
  if (!express)
    return idempotencyKey
      ? stripe.checkout.sessions.create(params, { idempotencyKey })
      : stripe.checkout.sessions.create(params);
  if (process.env.STRIPE_SELLER_EXPRESS !== "true" || !params.success_url)
    throw new Error("Express checkout unavailable");
  const result = (await stripe.rawRequest(
    "POST",
    "/v1/checkout/sessions",
    {
      ui_mode: "elements",
      mode: params.mode,
      line_items: params.line_items,
      allowed_payment_method_types: ["card", "link"],
      ...(params.customer ? { customer: params.customer } : {}),
      ...(params.customer_creation
        ? { customer_creation: params.customer_creation }
        : {}),
      ...(params.subscription_data
        ? { subscription_data: params.subscription_data }
        : {}),
      return_url: params.success_url,
      adaptive_pricing: { enabled: false },
      ...(params.payment_intent_data
        ? { payment_intent_data: params.payment_intent_data }
        : {}),
      metadata: { ...params.metadata, checkout_surface: "express" },
    },
    {
      apiVersion: "2026-12-16.endive",
      ...(idempotencyKey ? { idempotencyKey } : {}),
    },
  )) as Stripe.Response<Stripe.Checkout.Session>;
  if (!result.client_secret) throw new Error("Express checkout unavailable");
  return result;
}
