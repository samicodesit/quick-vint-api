import {
  AppStoreServerAPIClient,
  Environment,
  SignedDataVerifier,
  Status,
  Type,
  AutoRenewStatus,
  VerificationException,
  VerificationStatus,
  type JWSTransactionDecodedPayload,
} from "@apple/app-store-server-library";
import {
  requireStoreValue,
  storeMode,
  StoreError,
  productFor,
  pack,
  type StoreCheck,
  type StoreMode,
} from "./nativeStore";

export function appleClient(mode: StoreMode = storeMode()) {
  const bundle = requireStoreValue("NATIVE_IOS_BUNDLE_ID");
  const environment =
    mode === "production" ? Environment.PRODUCTION : Environment.SANDBOX;
  const appId =
    environment === Environment.PRODUCTION
      ? Number(requireStoreValue("NATIVE_IOS_APP_ID"))
      : undefined;
  if (appId !== undefined && (!Number.isSafeInteger(appId) || appId <= 0))
    throw new StoreError("billing_unavailable", 503);
  const roots = requireStoreValue("NATIVE_IOS_ROOTS_BASE64")
    .split(",")
    .map((value) => Buffer.from(value.trim(), "base64"));
  const verifier = new SignedDataVerifier(
    roots,
    true,
    environment,
    bundle,
    appId,
  );
  const api = new AppStoreServerAPIClient(
    requireStoreValue("NATIVE_IOS_PRIVATE_KEY").replace(/\\n/g, "\n"),
    requireStoreValue("NATIVE_IOS_KEY_ID"),
    requireStoreValue("NATIVE_IOS_ISSUER_ID"),
    bundle,
    environment,
  );
  return { verifier, api };
}

export async function appleNotification(
  signedPayload: string,
  mode: StoreMode = storeMode(),
) {
  const { verifier } = appleClient(mode);
  const notice = await verified(
    verifier.verifyAndDecodeNotification(signedPayload),
  );
  if (notice.notificationType === "TEST" || !notice.data?.signedTransactionInfo)
    return null;
  return verifyApple(notice.data.signedTransactionInfo, undefined, mode);
}

async function verified<T>(promise: Promise<T>) {
  try {
    return await promise;
  } catch (error) {
    if (
      error instanceof VerificationException &&
      error.status !== VerificationStatus.RETRYABLE_VERIFICATION_FAILURE
    )
      throw new StoreError("invalid_signature");
    throw error;
  }
}
function requireTransaction(row: JWSTransactionDecodedPayload, kind: Type) {
  if (
    !row.appAccountToken ||
    !row.transactionId ||
    !row.originalTransactionId ||
    row.quantity !== 1 ||
    row.type !== kind ||
    row.inAppOwnershipType !== "PURCHASED"
  ) {
    throw new StoreError("invalid_purchase");
  }
  return {
    accountToken: row.appAccountToken.toLowerCase(),
    transaction: row.transactionId,
    original: row.originalTransactionId,
    product: productFor("ios", row.productId),
  };
}

export async function verifyApple(
  proof: string,
  requested?: string,
  mode: StoreMode = storeMode(),
): Promise<StoreCheck> {
  const { verifier, api } = appleClient(mode);
  const offered = await verified(verifier.verifyAndDecodeTransaction(proof));
  if (requested && requested !== offered.productId)
    throw new StoreError("product_mismatch");
  const isPack = pack(productFor("ios", offered.productId));
  const kind = isPack ? Type.CONSUMABLE : Type.AUTO_RENEWABLE_SUBSCRIPTION;
  const initial = requireTransaction(offered, kind);
  // A valid historical JWS may have been refunded since issuance. Re-read
  // Apple's latest signed state before touching the seller's balance.
  const observedAt = new Date().toISOString();
  if (isPack) {
    const { signedTransactionInfo } = await api.getTransactionInfo(
      initial.transaction,
    );
    if (!signedTransactionInfo) throw new StoreError("store_unavailable", 503);
    const current = await verified(
      verifier.verifyAndDecodeTransaction(signedTransactionInfo),
    );
    const receipt = requireTransaction(current, kind);
    if (
      receipt.transaction !== initial.transaction ||
      receipt.product !== initial.product ||
      receipt.accountToken !== initial.accountToken
    )
      throw new StoreError("invalid_purchase");
    return {
      entitlement: {
        platform: "ios",
        observedAt,
        ...receipt,
        state: current.revocationDate ? "revoked" : "active",
      },
    };
  }

  const response = await api.getAllSubscriptionStatuses(initial.original);
  const latest = response.data
    ?.flatMap((group) => group.lastTransactions ?? [])
    .find((tx) => tx.originalTransactionId === initial.original);
  if (!latest?.signedTransactionInfo || !latest.status)
    throw new StoreError("store_unavailable", 503);
  const current = await verified(
    verifier.verifyAndDecodeTransaction(latest.signedTransactionInfo),
  );
  const receipt = requireTransaction(current, kind);
  if (
    receipt.original !== initial.original ||
    receipt.accountToken !== initial.accountToken ||
    pack(receipt.product) ||
    !current.expiresDate
  )
    throw new StoreError("invalid_purchase");
  const renewal = latest.signedRenewalInfo
    ? await verified(
        verifier.verifyAndDecodeRenewalInfo(latest.signedRenewalInfo),
      )
    : null;
  if (renewal && renewal.originalTransactionId !== initial.original)
    throw new StoreError("invalid_purchase");
  const grace = latest.status === Status.BILLING_GRACE_PERIOD;
  const expiry = grace ? renewal?.gracePeriodExpiresDate : current.expiresDate;
  if (!expiry) throw new StoreError("store_unavailable", 503);
  const state =
    current.revocationDate || latest.status === Status.REVOKED
      ? "revoked"
      : current.isUpgraded ||
          expiry <= Date.now() ||
          (!grace && latest.status !== Status.ACTIVE)
        ? "inactive"
        : renewal?.autoRenewStatus === AutoRenewStatus.OFF
          ? "canceling"
          : "active";
  return {
    entitlement: {
      platform: "ios",
      observedAt,
      ...receipt,
      state,
      expires: new Date(expiry).toISOString(),
    },
  };
}
