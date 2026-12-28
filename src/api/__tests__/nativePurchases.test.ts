import { createHash, randomUUID } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { beforeEach, afterEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  appleEnvironment: vi.fn(),
  apiEnvironment: vi.fn(),
  getUser: vi.fn(),
  rpc: vi.fn(),
  request: vi.fn(),
  verifyIdToken: vi.fn(),
  verifyAndDecodeTransaction: vi.fn(),
  verifyAndDecodeNotification: vi.fn(),
  verifyAndDecodeRenewalInfo: vi.fn(),
  getTransactionInfo: vi.fn(),
  getAllSubscriptionStatuses: vi.fn(),
}));
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: { auth: { getUser: mock.getUser }, rpc: mock.rpc },
}));
vi.mock("google-auth-library", () => ({
  GoogleAuth: class {
    request = mock.request;
  },
  OAuth2Client: class {
    verifyIdToken = mock.verifyIdToken;
  },
}));
vi.mock("@apple/app-store-server-library", async (importOriginal) => {
  const lib =
    await importOriginal<typeof import("@apple/app-store-server-library")>();
  return {
    ...lib,
    SignedDataVerifier: class {
      constructor(_roots: unknown, _online: boolean, environment: string) {
        mock.appleEnvironment(environment);
      }
      verifyAndDecodeTransaction = mock.verifyAndDecodeTransaction;
      verifyAndDecodeNotification = mock.verifyAndDecodeNotification;
      verifyAndDecodeRenewalInfo = mock.verifyAndDecodeRenewalInfo;
    },
    AppStoreServerAPIClient: class {
      constructor(...args: unknown[]) {
        mock.apiEnvironment(args.at(-1));
      }
      getTransactionInfo = mock.getTransactionInfo;
      getAllSubscriptionStatuses = mock.getAllSubscriptionStatuses;
    },
  };
});

import {
  VerificationException,
  VerificationStatus,
} from "@apple/app-store-server-library";
import purchases from "../../../api/mobile/purchases";
import link from "../../../api/mobile/link-account";
import notifications from "../../../api/mobile/store-notifications";
import { getDirectUser } from "../../../utils/directUser";
import { digest } from "../../../utils/nativeStore";

const owner = randomUUID(),
  accountToken = randomUUID(),
  member = randomUUID();
const android = {
  action: "verify",
  platform: "android",
  productId: "credits_10",
  proof: "a-safe-fixture-token-not-a-purchase",
};
const ios = { ...android, platform: "ios" };
const apple = {
  appAccountToken: accountToken,
  transactionId: "tx",
  originalTransactionId: "tx",
  inAppOwnershipType: "PURCHASED",
  type: "Consumable",
  quantity: 1,
  productId: "credits_10",
};
const play = {
  obfuscatedExternalAccountId: accountToken,
  testPurchaseContext: {},
  purchaseStateContext: { purchaseState: "PURCHASED" },
  productLineItem: [
    {
      productId: "credits_10",
      productOfferDetails: {
        quantity: 1,
        consumptionState: "CONSUMPTION_STATE_YET_TO_BE_CONSUMED",
        refundableQuantity: 1,
      },
    },
  ],
};
const rows = (action: string) =>
  mock.rpc.mock.calls
    .filter((call) => call[1].p_action === action)
    .map((call) => call[1].p_input);
async function invoke(
  body: object,
  handler = purchases,
  platform = "android",
  authorization = "Bearer guest",
) {
  const req = {
    method: "POST",
    body,
    query: { platform },
    headers: {
      authorization,
      "x-autolister-client": platform,
      "x-vercel-forwarded-for": "192.0.2.2",
      "content-type": "application/json",
    },
  } as unknown as VercelRequest;
  const res = {
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    end: vi.fn(),
    json: vi.fn(),
  };
  await handler(req, res as unknown as VercelResponse);
  return {
    status: res.status.mock.calls[0]?.[0],
    body: res.json.mock.calls[0]?.[0],
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NATIVE_MOBILE_ENABLED", "true");
  vi.stubEnv("NATIVE_STORE_MODE", "sandbox");
  vi.stubEnv("NATIVE_STORE_SALES_ENABLED", "true");
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("NATIVE_MOBILE_AUDIENCE", "public");
  vi.stubEnv("NATIVE_PLAY_PACKAGE", "app.fixture.test");
  vi.stubEnv("NATIVE_PLAY_PUSH_AUDIENCE", "https://fixture.invalid");
  vi.stubEnv("NATIVE_PLAY_PUSH_EMAIL", "notify@fixture.invalid");
  vi.stubEnv(
    "NATIVE_PLAY_SERVICE_ACCOUNT_JSON",
    JSON.stringify({
      type: "service_account",
      client_email: "play@fixture.invalid",
      private_key: "fixture",
    }),
  );
  for (const key of [
    "BUNDLE_ID",
    "ROOTS_BASE64",
    "PRIVATE_KEY",
    "KEY_ID",
    "ISSUER_ID",
  ])
    vi.stubEnv("NATIVE_IOS_" + key, "fixture");
  mock.getUser.mockImplementation(async (token: string) => ({
    data: {
      user:
        token === "member"
          ? {
              id: member,
              email: "verified@fixture.invalid",
              email_confirmed_at: "2026-01-01",
            }
          : {
              id: owner,
              is_anonymous: true,
              app_metadata: { native_mobile: true },
            },
    },
  }));
  mock.rpc.mockImplementation(
    async (_name: string, request: { p_action: string }) => ({
      data:
        request.p_action === "settle"
          ? { status: "granted", applied: true }
          : request.p_action === "link"
            ? { linked: true }
            : { accountToken },
    }),
  );
});
afterEach(() => vi.unstubAllEnvs());

it("keeps new sales paused in private production even with the sales flag set", async () => {
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("NATIVE_STORE_MODE", "production");
  vi.stubEnv("NATIVE_MOBILE_AUDIENCE", "internal");
  vi.stubEnv(
    "NATIVE_MOBILE_TEST_NETWORKS",
    createHash("sha256").update("mobile-test:192.0.2.2").digest("hex"),
  );
  expect(
    await invoke({
      action: "start",
      platform: "android",
      productId: "credits_10",
    }),
  ).toEqual({ status: 503, body: { code: "sales_paused" } });
  expect(rows("start")).toEqual([]);
});

function releaseWithTestBuyer() {
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("NATIVE_STORE_MODE", "production");
  vi.stubEnv("NATIVE_STORE_SALES_ENABLED", "false");
  vi.stubEnv("NATIVE_IOS_APP_ID", "12345");
  vi.stubEnv("NATIVE_IOS_SANDBOX_BUYER", member);
}

it("keeps live checkout closed while an authenticated Apple test buyer can start all six sandbox products", async () => {
  releaseWithTestBuyer();
  const start = { action: "start", platform: "ios", productId: "credits_10" };
  const buyer = "Bearer member";
  expect((await invoke(start, purchases, "ios")).status).toBe(503);
  expect(
    (
      await invoke(
        { ...start, platform: "android" },
        purchases,
        "android",
        buyer,
      )
    ).status,
  ).toBe(503);
  expect(
    (await invoke({ ...start, mode: "sandbox" }, purchases, "ios", buyer))
      .status,
  ).toBe(400);
  expect(rows("start")).toEqual([]);
  for (const productId of [
    "credits_10",
    "credits_30",
    "starter_monthly",
    "pro_monthly",
    "starter_annual",
    "pro_annual",
  ]) {
    expect(
      await invoke({ ...start, productId }, purchases, "ios", buyer),
    ).toEqual({ status: 200, body: { accountToken } });
  }
  expect(
    rows("start").every(
      (row) => row.mode === "sandbox" && row.owner === member,
    ),
  ).toBe(true);
  expect(mock.apiEnvironment.mock.calls).toEqual(Array(6).fill(["Sandbox"]));
  vi.stubEnv("NATIVE_STORE_SALES_ENABLED", "true");
  expect((await invoke(start, purchases, "ios", buyer)).status).toBe(503);
  expect((await invoke(start, purchases, "ios")).status).toBe(200);
  expect(rows("start").at(-1)).toMatchObject({ mode: "production", owner });
  vi.stubEnv("NATIVE_STORE_SALES_ENABLED", "false");
  vi.stubEnv("NATIVE_IOS_SANDBOX_BUYER", owner);
  expect((await invoke(start, purchases, "ios")).status).toBe(503);
});

it("binds signed test transactions and restores to the test wallet, with no transfer or production fallback", async () => {
  releaseWithTestBuyer();
  mock.verifyAndDecodeTransaction.mockResolvedValue(apple);
  mock.getTransactionInfo.mockResolvedValue({
    signedTransactionInfo: "current",
  });
  for (const action of ["verify", "restore"]) {
    expect(
      (await invoke({ ...ios, action }, purchases, "ios", "Bearer member"))
        .status,
    ).toBe(200);
    expect(rows("settle").at(-1)).toMatchObject({
      mode: "sandbox",
      owner: member,
      restore: false,
      accountToken,
    });
  }
  mock.verifyAndDecodeTransaction.mockRejectedValue(
    new VerificationException(VerificationStatus.INVALID_ENVIRONMENT),
  );
  expect((await invoke(ios, purchases, "ios")).body.code).toBe(
    "invalid_signature",
  );
  expect(mock.appleEnvironment.mock.calls).toEqual([
    ["Sandbox"],
    ["Sandbox"],
    ["Production"],
  ]);
  expect(mock.apiEnvironment.mock.calls).toEqual(
    mock.appleEnvironment.mock.calls,
  );
  expect(rows("settle")).toHaveLength(2);
});

it("verifies sandbox alerts separately and enforces the same wallet owner for refunds", async () => {
  releaseWithTestBuyer();
  const body = { signedPayload: "notification" };
  mock.verifyAndDecodeNotification.mockResolvedValue({
    data: { signedTransactionInfo: "initial" },
  });
  mock.verifyAndDecodeTransaction
    .mockResolvedValue(apple)
    .mockResolvedValueOnce(apple)
    .mockResolvedValueOnce({ ...apple, revocationDate: 20 });
  mock.getTransactionInfo.mockResolvedValue({
    signedTransactionInfo: "current",
  });
  expect((await invoke(body, notifications, "ios-sandbox")).status).toBe(200);
  expect(rows("settle")[0]).toMatchObject({
    owner: member,
    mode: "sandbox",
    restore: false,
    state: "revoked",
  });
  expect(mock.appleEnvironment.mock.calls).toEqual([["Sandbox"], ["Sandbox"]]);
  vi.stubEnv("NATIVE_IOS_SANDBOX_BUYER", "");
  expect((await invoke(body, notifications, "ios-sandbox")).status).toBe(400);
  expect(rows("settle")).toHaveLength(1);
});

it("returns a billing account token only to authenticated buyers before purchase", async () => {
  expect(
    await invoke({
      action: "start",
      platform: "android",
      productId: "credits_10",
    }),
  ).toEqual({ status: 200, body: { accountToken } });
  expect(rows("start")).toEqual([
    { owner, product: "credits_10", mode: "sandbox" },
  ]);
  vi.stubEnv("NATIVE_STORE_SALES_ENABLED", "false");
  expect((await invoke({ action: "start", platform: "android" })).status).toBe(
    503,
  );
  expect((await invoke(android, purchases, "android", "")).status).toBe(401);
  expect((await invoke({ ...android, productId: "credits_900" })).status).toBe(
    400,
  );
  expect((await invoke({ ...android, owner: member })).status).toBe(400);
  expect((await invoke(android, purchases, "ios")).status).toBe(403);
  expect(mock.request).not.toHaveBeenCalled();
});
it("never uses a sandbox receipt on production, even when the access RPC would approve it", async () => {
  vi.stubEnv("VERCEL_ENV", "production");
  mock.rpc.mockResolvedValue({ data: { paid: true } });
  for (const mode of ["sandbox", "", "unexpected"]) {
    vi.stubEnv("NATIVE_STORE_MODE", mode);
    expect((await getDirectUser("guest")).data.user).toBeNull();
  }
  expect(mock.rpc).not.toHaveBeenCalled();
  vi.stubEnv("NATIVE_STORE_MODE", "production");
  expect((await getDirectUser("guest")).data.user?.id).toBe(owner);
  expect(rows("access")).toEqual([{ owner, mode: "production" }]);
});

it("never authorizes an unpaid guest from its metadata or from a failed lookup", async () => {
  expect((await getDirectUser("guest")).data.user).toBeNull();
  mock.rpc.mockResolvedValueOnce({ data: { paid: true }, error: {} });
  expect((await getDirectUser("guest")).data.user).toBeNull();
  mock.rpc.mockResolvedValueOnce({ data: { paid: true } });
  expect((await getDirectUser("guest")).data.user?.id).toBe(owner);
});
it("grants a verified pack before consuming, retains no raw token and rejects injected product swaps", async () => {
  mock.request.mockResolvedValue({ data: play });
  expect(await invoke(android)).toEqual({
    status: 200,
    body: { status: "granted", applied: true },
  });
  expect(rows("settle")[0]).toMatchObject({
    product: "credits_10",
    accountToken,
    owner,
    transaction: digest(android.proof),
  });
  expect(JSON.stringify(mock.rpc.mock.calls)).not.toContain(android.proof);
  expect(mock.request.mock.calls[1][0].url).toMatch(/:consume$/);
  expect(mock.rpc.mock.invocationCallOrder[1]).toBeLessThan(
    mock.request.mock.invocationCallOrder[1],
  );
  expect((await invoke({ ...android, productId: "credits_30" })).status).toBe(
    400,
  );
  expect(rows("settle")).toHaveLength(1);
});
it("rejects pending, mixed-environment and unpersisted Play purchases before consumption", async () => {
  mock.request.mockResolvedValueOnce({
    data: { ...play, purchaseStateContext: { purchaseState: "PENDING" } },
  });
  expect((await invoke(android)).body).toMatchObject({ status: "pending" });
  mock.request.mockResolvedValueOnce({
    data: { ...play, testPurchaseContext: undefined },
  });
  expect((await invoke(android)).body).toMatchObject({
    code: "invalid_environment",
  });
  expect(rows("settle")).toHaveLength(0);
  mock.request.mockResolvedValueOnce({ data: play });
  mock.rpc
    .mockResolvedValueOnce({ data: { accountToken } })
    .mockResolvedValueOnce({ error: {} });
  expect((await invoke(android)).status).toBe(503);
  expect(mock.request).toHaveBeenCalledTimes(3);
});
it("recognizes canceled but paid-through Play subscriptions and acknowledges their current purchase", async () => {
  const expiryTime = new Date(Date.now() + 86400000).toISOString();
  mock.request.mockResolvedValueOnce({
    data: {
      subscriptionState: "SUBSCRIPTION_STATE_CANCELED",
      testPurchase: {},
      externalAccountIdentifiers: { obfuscatedExternalAccountId: accountToken },
      lineItems: [
        {
          productId: "pro_annual",
          latestSuccessfulOrderId: "line-2",
          expiryTime,
        },
      ],
      acknowledgementState: "ACKNOWLEDGEMENT_STATE_PENDING",
    },
  });
  expect((await invoke({ ...android, productId: "pro_annual" })).status).toBe(
    200,
  );
  expect(rows("settle")[0]).toMatchObject({
    product: "pro_annual",
    state: "canceling",
    expires: expiryTime,
  });
  expect(mock.request.mock.calls[1][0].url).toMatch(/:acknowledge$/);
});
it("requires a real Apple signature check and refreshes the transaction before restoring", async () => {
  mock.verifyAndDecodeTransaction.mockRejectedValueOnce(
    new VerificationException(VerificationStatus.INVALID_CHAIN_LENGTH),
  );
  expect((await invoke(ios, purchases, "ios")).body).toMatchObject({
    code: "invalid_signature",
  });
  expect(mock.getTransactionInfo).not.toHaveBeenCalled();
  mock.verifyAndDecodeTransaction
    .mockResolvedValueOnce(apple)
    .mockResolvedValueOnce({ ...apple, revocationDate: 20 });
  mock.getTransactionInfo.mockResolvedValue({ signedTransactionInfo: "newer" });
  await invoke({ ...ios, action: "restore" }, purchases, "ios");
  expect(mock.getTransactionInfo).toHaveBeenCalledWith("tx");
  expect(rows("settle")[0]).toMatchObject({
    state: "revoked",
    restore: true,
    accountToken,
    owner,
  });
});
it.each(["starter_monthly", "starter_annual", "pro_monthly", "pro_annual"])(
  "restores the latest Apple %s renewal only in the designated sandbox wallet",
  async (productId) => {
    releaseWithTestBuyer();
    const sub = {
      ...apple,
      type: "Auto-Renewable Subscription",
      productId,
      expiresDate: Date.now() + 86400000,
    };
    mock.verifyAndDecodeTransaction
      .mockResolvedValueOnce(sub)
      .mockResolvedValueOnce({ ...sub, transactionId: "renewal" });
    mock.getAllSubscriptionStatuses.mockResolvedValue({
      data: [
        {
          lastTransactions: [
            {
              originalTransactionId: "tx",
              status: 1,
              signedTransactionInfo: "current",
            },
          ],
        },
      ],
    });
    const reply = await invoke(
      { ...ios, action: "restore", productId },
      purchases,
      "ios",
      "Bearer member",
    );
    expect(reply.status).toBe(200);
    expect(rows("settle")).toMatchObject([
      {
        owner: member,
        accountToken,
        product: productId,
        mode: "sandbox",
        transaction: "renewal",
        state: "active",
        restore: false,
      },
    ]);
  },
);
it("uses the freshest Apple renewal instead of the original transaction on notification", async () => {
  const sub = {
    ...apple,
    type: "Auto-Renewable Subscription",
    productId: "starter_annual",
    expiresDate: Date.now() + 86400000,
  };
  mock.verifyAndDecodeNotification.mockResolvedValue({
    data: { signedTransactionInfo: "initial" },
  });
  mock.verifyAndDecodeTransaction
    .mockResolvedValueOnce(sub)
    .mockResolvedValueOnce({ ...sub, transactionId: "renewal" });
  mock.getAllSubscriptionStatuses.mockResolvedValue({
    data: [
      {
        lastTransactions: [
          {
            originalTransactionId: "tx",
            status: 1,
            signedTransactionInfo: "current",
            signedRenewalInfo: "renewal",
          },
        ],
      },
    ],
  });
  mock.verifyAndDecodeRenewalInfo.mockResolvedValue({
    originalTransactionId: "tx",
    autoRenewStatus: 0,
  });
  vi.stubEnv("NATIVE_MOBILE_ENABLED", "false");
  expect(
    (await invoke({ signedPayload: "notification" }, notifications, "ios"))
      .status,
  ).toBe(200);
  expect(rows("settle")[0]).toMatchObject({
    state: "canceling",
    original: "tx",
    transaction: "renewal",
    owner: undefined,
  });
});
it("authenticates Google push audience and principal and fetches actual state on refund", async () => {
  const body = {
    message: {
      data: Buffer.from(
        JSON.stringify({
          packageName: "app.fixture.test",
          voidedPurchaseNotification: {
            purchaseToken: android.proof,
            productType: 2,
          },
        }),
      ).toString("base64"),
    },
  };
  mock.verifyIdToken.mockResolvedValueOnce({
    getPayload: () => ({
      email_verified: true,
      email: "wrong@fixture.invalid",
    }),
  });
  expect((await invoke(body, notifications)).status).toBe(403);
  mock.verifyIdToken.mockResolvedValueOnce({
    getPayload: () => ({
      email_verified: true,
      email: "notify@fixture.invalid",
    }),
  });
  mock.request.mockResolvedValueOnce({
    data: { ...play, purchaseStateContext: { purchaseState: "CANCELLED" } },
  });
  expect((await invoke(body, notifications)).status).toBe(200);
  expect(mock.verifyIdToken).toHaveBeenCalledWith({
    audience: "https://fixture.invalid",
    idToken: "guest",
  });
  expect(rows("settle")[0]).toMatchObject({ state: "revoked" });
  expect(mock.request).toHaveBeenCalledTimes(1);
});
it("links verified sessions only and ignores client-supplied identities", async () => {
  expect((await invoke({ guestToken: "guest" }, link)).status).toBe(403);
  expect(
    (await invoke({ guestToken: "guest" }, link, "ios", "Bearer member")).body,
  ).toEqual({ linked: true });
  expect(rows("link")).toEqual([{ guest: owner, owner: member }]);
});
