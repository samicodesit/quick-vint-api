import { GoogleAuth, OAuth2Client } from "google-auth-library";
import { z } from "zod";
import {
  digest,
  pack,
  productFor,
  requireStoreValue,
  storeMode,
  StoreError,
  type StoreCheck,
} from "./nativeStore";

const tokenShape = z.string().regex(/^[A-Za-z0-9._~+\-=]{10,4096}$/);
const shared = {
  acknowledgementState: z.string().optional(),
};
const oneTime = z.object({
  ...shared,
  purchaseStateContext: z.object({
    purchaseState: z.enum(["PENDING", "PURCHASED", "CANCELLED"]),
  }),
  productLineItem: z
    .array(
      z.object({
        productId: z.string(),
        productOfferDetails: z
          .object({
            quantity: z.number().int().optional(),
            refundableQuantity: z.number().int().optional(),
            consumptionState: z.string().optional(),
          })
          .optional(),
      }),
    )
    .length(1),
  obfuscatedExternalAccountId: z.uuid().optional(),
  testPurchaseContext: z.object({}).optional(),
});
const subscription = z.object({
  ...shared,
  subscriptionState: z.string(),
  linkedPurchaseToken: tokenShape.optional(),
  externalAccountIdentifiers: z
    .object({ obfuscatedExternalAccountId: z.uuid().optional() })
    .optional(),
  lineItems: z.array(
    z.object({
      productId: z.string(),
      expiryTime: z.string().optional(),
      latestSuccessfulOrderId: z.string().optional(),
      autoRenewingPlan: z
        .object({ autoRenewEnabled: z.boolean().optional() })
        .optional(),
    }),
  ),
  testPurchase: z.object({}).optional(),
});

export function playClient() {
  requireStoreValue("NATIVE_PLAY_PACKAGE");
  const account = z
    .object({
      type: z.literal("service_account"),
      client_email: z.email(),
      private_key: z.string().min(1),
    })
    .parse(JSON.parse(requireStoreValue("NATIVE_PLAY_SERVICE_ACCOUNT_JSON")));
  return new GoogleAuth({
    credentials: account,
    scopes: ["https://www.googleapis.com/auth/androidpublisher"],
  });
}
function verifyEnvironment(test: boolean) {
  if (test !== (storeMode() === "sandbox"))
    throw new StoreError("invalid_environment");
}
function checkProduct(actual: string, expected?: string) {
  if (expected && actual !== expected) throw new StoreError("product_mismatch");
  return productFor("android", actual);
}

export async function verifyPlay(
  proof: string,
  isPack: boolean,
  expected?: string,
): Promise<StoreCheck> {
  if (!tokenShape.safeParse(proof).success)
    throw new StoreError("invalid_purchase");
  const api = playClient();
  const base =
    "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/" +
    encodeURIComponent(requireStoreValue("NATIVE_PLAY_PACKAGE")) +
    "/purchases/";
  const token = encodeURIComponent(proof);
  const observedAt = new Date().toISOString();
  const response = await api.request<unknown>({
    url:
      base + (isPack ? "productsv2" : "subscriptionsv2") + "/tokens/" + token,
    timeout: 10000,
  });
  const original = digest(proof);
  if (isPack) {
    const row = oneTime.parse(response.data);
    verifyEnvironment(!!row.testPurchaseContext);
    const line = row.productLineItem[0];
    const product = checkProduct(line.productId, expected);
    if (!pack(product)) throw new StoreError("product_mismatch");
    if (row.purchaseStateContext.purchaseState === "PENDING")
      return { pending: true };
    const details = line.productOfferDetails;
    if (!row.obfuscatedExternalAccountId || details?.quantity !== 1)
      throw new StoreError("invalid_purchase");
    const revoked =
      row.purchaseStateContext.purchaseState === "CANCELLED" ||
      details.refundableQuantity === 0;
    const consumed = details.consumptionState === "CONSUMPTION_STATE_CONSUMED";
    if (
      !revoked &&
      !consumed &&
      details.consumptionState !== "CONSUMPTION_STATE_YET_TO_BE_CONSUMED"
    )
      throw new StoreError("store_unavailable", 503);
    return {
      entitlement: {
        platform: "android",
        product,
        accountToken: row.obfuscatedExternalAccountId,
        transaction: original,
        original,
        observedAt,
        state: revoked ? "revoked" : "active",
      },
      acknowledge:
        consumed || revoked
          ? undefined
          : async () => {
              await api.request({
                method: "POST",
                url:
                  base +
                  "products/" +
                  encodeURIComponent(line.productId) +
                  "/tokens/" +
                  token +
                  ":consume",
                timeout: 10000,
              });
            },
    };
  }
  const row = subscription.parse(response.data);
  verifyEnvironment(!!row.testPurchase);
  if (row.subscriptionState === "SUBSCRIPTION_STATE_PENDING")
    return { pending: true };
  const owned = row.lineItems.filter((line) => line.latestSuccessfulOrderId);
  if (owned.length !== 1) throw new StoreError("unsupported_subscription");
  const [line] = owned;
  const product = checkProduct(line.productId, expected);
  const owner = row.externalAccountIdentifiers?.obfuscatedExternalAccountId;
  if (
    pack(product) ||
    !owner ||
    !line.expiryTime ||
    !Number.isFinite(Date.parse(line.expiryTime)) ||
    !line.latestSuccessfulOrderId
  )
    throw new StoreError("invalid_purchase");
  const active =
    [
      "SUBSCRIPTION_STATE_ACTIVE",
      "SUBSCRIPTION_STATE_CANCELED",
      "SUBSCRIPTION_STATE_IN_GRACE_PERIOD",
    ].includes(row.subscriptionState) &&
    Date.parse(line.expiryTime) > Date.now();
  const state = !active
    ? "inactive"
    : row.subscriptionState === "SUBSCRIPTION_STATE_CANCELED" ||
        line.autoRenewingPlan?.autoRenewEnabled === false
      ? "canceling"
      : "active";
  return {
    entitlement: {
      platform: "android",
      product,
      accountToken: owner,
      observedAt,
      transaction: digest(proof + "\n" + line.latestSuccessfulOrderId),
      original,
      prior: row.linkedPurchaseToken
        ? digest(row.linkedPurchaseToken)
        : undefined,
      state,
      expires: new Date(line.expiryTime).toISOString(),
    },
    acknowledge:
      !active ||
      row.acknowledgementState === "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED"
        ? undefined
        : async () => {
            await api.request({
              method: "POST",
              url:
                base +
                "subscriptions/" +
                encodeURIComponent(line.productId) +
                "/tokens/" +
                token +
                ":acknowledge",
              data: {},
              timeout: 10000,
            });
          },
  };
}

const purchaseMessage = z.object({ purchaseToken: tokenShape });
const notification = z.object({
  packageName: z.string(),
  subscriptionNotification: purchaseMessage.optional(),
  oneTimeProductNotification: purchaseMessage.optional(),
  voidedPurchaseNotification: purchaseMessage
    .extend({ productType: z.union([z.literal(1), z.literal(2)]) })
    .optional(),
  testNotification: z.object({}).optional(),
});

export async function playNotification(
  authorization: string | undefined,
  body: unknown,
) {
  const jwt = authorization?.match(/^Bearer (\S+)$/)?.[1];
  if (!jwt) throw new StoreError("invalid_notification", 401);
  const audience = requireStoreValue("NATIVE_PLAY_PUSH_AUDIENCE");
  const sender = requireStoreValue("NATIVE_PLAY_PUSH_EMAIL");
  const ticket = await new OAuth2Client()
    .verifyIdToken({ idToken: jwt, audience })
    .catch(() => {
      throw new StoreError("invalid_notification", 401);
    });
  const claims = ticket.getPayload();
  if (!claims?.email_verified || claims.email !== sender)
    throw new StoreError("invalid_notification", 403);
  const payload = z
    .object({ message: z.object({ data: z.string().min(1).max(50000) }) })
    .safeParse(body);
  if (!payload.success) throw new StoreError("invalid_notification");
  const message = notification.parse(
    JSON.parse(
      Buffer.from(payload.data.message.data, "base64").toString("utf8"),
    ),
  );
  if (message.packageName !== requireStoreValue("NATIVE_PLAY_PACKAGE"))
    throw new StoreError("invalid_notification");
  if (message.testNotification) return null;
  const event =
    message.oneTimeProductNotification ??
    message.subscriptionNotification ??
    message.voidedPurchaseNotification;
  if (!event) return null;
  // RTDN is only a wake-up. Never grant from the notification contents.
  return verifyPlay(
    event.purchaseToken,
    !!message.oneTimeProductNotification ||
      message.voidedPurchaseNotification?.productType === 2,
  );
}
