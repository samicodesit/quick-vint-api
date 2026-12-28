import { createHash } from "node:crypto";
import { z } from "zod";
import { supabase } from "./supabaseClient";
import { isOAuthToken } from "./chatgptAuth";

export const products = [
  "credits_10",
  "credits_30",
  "starter_monthly",
  "starter_annual",
  "pro_monthly",
  "pro_annual",
] as const;
export type StoreProduct = (typeof products)[number];
export type StorePlatform = "ios" | "android";

export class StoreError extends Error {
  constructor(
    public code: string,
    public status = 400,
  ) {
    super(code);
  }
}
export function requireStoreValue(key: string) {
  const value = process.env[key]?.trim();
  if (!value) throw new StoreError("billing_unavailable", 503);
  return value;
}
export function storeMode() {
  const mode = requireStoreValue("NATIVE_STORE_MODE");
  if (mode === "sandbox" && process.env.VERCEL_ENV === "production")
    throw new StoreError("billing_unavailable", 503);
  if (mode === "production" || mode === "sandbox") return mode;
  throw new StoreError("billing_unavailable", 503);
}

// Only the server designates a dedicated, confirmed sandbox buyer. Never
// select a wallet from a request field, an email address or an unsigned JWS.
export function iosSandboxBuyer() {
  if (
    process.env.VERCEL_ENV !== "production" ||
    process.env.NATIVE_STORE_MODE !== "production"
  )
    return undefined;
  return z.uuid().safeParse(process.env.NATIVE_IOS_SANDBOX_BUYER).data;
}

export type StoreMode = ReturnType<typeof storeMode>;
export function sku(platform: StorePlatform, product: StoreProduct) {
  return (
    process.env[
      `NATIVE_${platform.toUpperCase()}_${product.toUpperCase()}`
    ]?.trim() || product
  );
}
export function productFor(platform: StorePlatform, id: unknown) {
  const matches = products.filter((product) => sku(platform, product) === id);
  if (matches.length !== 1) throw new StoreError("unknown_product");
  return matches[0];
}
export function pack(product: StoreProduct) {
  return product === "credits_10" || product === "credits_30";
}

export function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export type Entitlement = {
  platform: StorePlatform;
  accountToken: string;
  product: StoreProduct;
  // Never send the raw Play purchase token to the database or logs.
  transaction: string;
  original: string;
  prior?: string;
  expires?: string;
  state: "active" | "canceling" | "inactive" | "revoked";
  // Compare observation start times so slower requests cannot win a race.
  observedAt: string;
};
export type StoreCheck =
  | {
      entitlement: Entitlement;
      acknowledge?: () => Promise<void>;
    }
  | { pending: true };

export async function nativeBuyer(token?: string) {
  if (!token || isOAuthToken(token))
    throw new StoreError("invalid_session", 401);
  const { data, error } = await supabase.auth.getUser(token);
  const user = data?.user;
  if (
    error ||
    !user?.id ||
    (user.is_anonymous
      ? user.app_metadata?.native_mobile !== true || user.phone || user.email
      : !user.email_confirmed_at || !user.email)
  ) {
    throw new StoreError("invalid_session", 401);
  }
  return user;
}

export async function billingRpc(
  action: string,
  input: object,
  mode?: StoreMode,
) {
  const { data, error } = await supabase.rpc("native_store_step", {
    p_action: action,
    p_input:
      action === "link" ? input : { ...input, mode: mode ?? storeMode() },
  });
  if (error || !data || typeof data !== "object")
    throw new StoreError("billing_unavailable", 503);
  if (data.code)
    throw new StoreError(data.code, data.code === "rate_limited" ? 429 : 409);
  return data;
}

export async function settle(
  check: StoreCheck,
  owner?: string,
  restore = false,
  mode: StoreMode = storeMode(),
) {
  if ("pending" in check) return { status: "pending", applied: false };
  const item = check.entitlement;
  if (
    !z.uuid().safeParse(item.accountToken).success ||
    !item.transaction ||
    !item.original ||
    (!pack(item.product) &&
      (!item.expires || !Number.isFinite(Date.parse(item.expires))))
  ) {
    throw new StoreError("invalid_purchase");
  }
  if (mode === "sandbox" && process.env.VERCEL_ENV === "production") {
    if (!owner || owner !== iosSandboxBuyer() || item.platform !== "ios")
      throw new StoreError("account_mismatch", 409);
    // Same-wallet restore works. Never transfer an anonymous wallet into a test account.
    restore = false;
  }
  const receipt = await billingRpc("settle", { owner, restore, ...item }, mode);
  if (receipt.status === "granted" && check.acknowledge) {
    // Retries re-read the store. A previous grant is never a reason to
    // skip a failed acknowledgement or to grant another pack.
    await check.acknowledge();
  }
  return { status: receipt.status, applied: receipt.applied === true };
}
export function storeFailure(error: unknown) {
  return error instanceof StoreError
    ? error
    : new StoreError("billing_unavailable", 503);
}
