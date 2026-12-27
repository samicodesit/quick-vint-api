import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, afterAll, beforeEach, it, expect, vi } from "vitest";
import Stripe from "stripe";
import guest from "../../../api/stripe/guest-checkout";
import { prepareMemberCheckout } from "../../../utils/guestCheckout";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  raw: vi.fn(),
  expire: vi.fn(),
  retrieve: vi.fn(),
  price: vi.fn(),
  user: vi.fn(),
  recover: vi.fn(),
  rpc: vi.fn(),
  subscription: vi.fn(),
  subscriptions: vi.fn(),
  customers: vi.fn(),
  customerCreate: vi.fn(),
  customerRetrieve: vi.fn(),
  sessions: vi.fn(),
  invoice: vi.fn(),
  intent: vi.fn(),
  notify: vi.fn(),
}));
vi.mock("stripe", async (load) => {
  const { default: Real } = await load<typeof import("stripe")>();
  return {
    default: class {
      static webhooks = Real.webhooks;
      webhooks = Real.webhooks;
      rawRequest = mocks.raw;
      prices = { retrieve: mocks.price };
      checkout = {
        sessions: {
          create: mocks.create,
          expire: mocks.expire,
          retrieve: mocks.retrieve,
          list: mocks.sessions,
        },
      };
      customers = {
        list: mocks.customers,
        create: mocks.customerCreate,
        retrieve: mocks.customerRetrieve,
      };
      subscriptions = {
        retrieve: mocks.subscription,
        list: mocks.subscriptions,
      };
      invoices = { retrieve: mocks.invoice };
      paymentIntents = { retrieve: mocks.intent };
    },
  };
});
vi.mock("micro", () => ({
  buffer: async (req: { payload: string }) => Buffer.from(req.payload),
}));
vi.mock("../../../utils/directUser", () => ({ getDirectUser: mocks.user }));
vi.mock("../../../utils/guestRecovery", () => ({
  recoverGuestPurchases: mocks.recover,
}));
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    rpc: mocks.rpc,
    from: () => ({
      select() {
        return this;
      },
      eq() {
        return this;
      },
      async single() {
        return { data: { id: owner, stripe_customer_id: "cus_member" } };
      },
    }),
  },
}));
vi.mock("../../../utils/billingEvents", () => ({
  logStripeBillingEvent: vi.fn(),
}));
vi.mock("../../../utils/criticalEndpointAlert", () => ({
  reportCriticalEndpointFailure: vi.fn(),
}));
vi.mock("../../../utils/billingNotices", () => ({
  queueBillingNotice: mocks.notify,
  deliverBillingNotice: mocks.notify,
  cancellationNotice: mocks.notify,
}));
vi.mock("../../../utils/subscriptionWelcomeEmail", () => ({
  sendSubscriptionWelcomeEmailOnce: mocks.notify,
}));

const db = new PGlite(),
  email = "buyer@fixture.invalid",
  owner = randomUUID(),
  sessionId = "cs_test_abc123";
const secret = "whsec_local_fixture";
const headers = {
  origin: "chrome-extension://mommklhpammnlojjobejddmidmdcalcl",
  "content-type": "application/json",
};
const deviceKey = "f".repeat(64);
const start = {
  deviceKey,
  email,
  action: "start",
  requestId: randomUUID(),
  checkoutType: "credit_pack",
  packId: "credits_10",
};
const subscription = {
  deviceKey,
  email,
  action: "start",
  requestId: randomUUID(),
  checkoutType: "subscription",
  tier: "starter",
  interval: "annual",
};
const claim = { action: "claim", sessionId };
const status = { action: "status", sessionId };
const load = (name: string) =>
  readFileSync("migrations/" + name + ".sql", "utf8");
let webhook: (req: any, res: any) => Promise<unknown>;

function response() {
  return {
    code: 200,
    body: null as any,
    setHeader() {},
    getHeader() {},
    end() {},
    send() {},
    status(code: number) {
      this.code = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
}
async function request(body: unknown, extra: Record<string, string> = {}) {
  const res = response();
  await guest(
    { method: "POST", headers: { ...headers, ...extra }, body } as never,
    res as never,
  );
  return res;
}
const auth = { authorization: "Bearer verified" };
async function memberRequest(pack: boolean) {
  const handler = (pack
    ? (await import("../../../api/stripe/create-credit-checkout.js")).default
    : (await import("../../../api/stripe/create-checkout.js"))
        .default) as unknown as typeof guest;
  const res = response();
  const body = {
    catalog: "seller_v2",
    email: "  " + email.toUpperCase() + "  ",
    ...(pack
      ? { packId: "credits_10" }
      : { tier: "starter", interval: "annual" }),
  };
  await handler({ method: "POST", headers, body } as never, res as never);
  return res;
}
async function event(type: string, object: unknown, valid = true) {
  const payload = JSON.stringify({
    id: "evt_fixture",
    livemode: false,
    type,
    data: { object },
  });
  const header = Stripe.webhooks.generateTestHeaderString({
    payload,
    secret: valid ? secret : "wrong",
  });
  const res = response();
  await webhook(
    { method: "POST", headers: { "stripe-signature": header }, payload },
    res,
  );
  return res.code;
}
async function account() {
  await db.query(
    "insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",
    [owner, email],
  );
  await db.query("insert into profiles(id,email) values($1,$2)", [
    owner,
    email,
  ]);
}
const profile = async () => (await db.query("select * from profiles")).rows[0];
function session(pack = true) {
  const price = pack ? "price_pack" : "price_annual";
  const amount = pack ? 299 : 2999;
  return {
    id: sessionId,
    livemode: false,
    metadata: {
      guest_checkout_request: pack ? start.requestId : subscription.requestId,
    },
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    url: "https://checkout.stripe.com/c/pay/" + sessionId,
    customer_details: { email: email.toUpperCase() },
    customer: "cus_new",
    mode: pack ? "payment" : "subscription",
    subscription: pack ? null : "sub_new",
    payment_intent: pack ? "pi_pack" : null,
    currency: "eur",
    amount_total: amount,
    payment_status: "paid",
    status: "complete",
    line_items: {
      data: [
        {
          price: { id: price, type: pack ? "one_time" : "recurring" },
          quantity: 1,
          amount_total: amount,
        },
      ],
    },
  };
}
const end = Math.floor(Date.now() / 1000) + 86400;
const sub = {
  id: "sub_new",
  customer: "cus_new",
  metadata: session(false).metadata,
  status: "active",
  latest_invoice: "in_latest",
  items: {
    data: [
      { quantity: 1, price: { id: "price_annual" }, current_period_end: end },
    ],
  },
};
const invoice = {
  id: "in_latest",
  customer: "cus_new",
  subscription: sub.id,
  status: "paid",
  amount_paid: 2999,
  billing_reason: "subscription_create",
  lines: {
    data: [{ type: "subscription", period: { start: end - 3000000, end } }],
  },
};
beforeAll(async () => {
  for (const [k, v] of Object.entries({
    LOCAL_GUEST_CHECKOUT_ENABLED: "true",
    VERCEL_APP_SUPABASE_URL: "http://127.0.0.1:54321",
    STRIPE_SECRET_KEY: "sk_test_fixture",
    STRIPE_WEBHOOK_SECRET: secret,
    STRIPE_SELLER_PACK_10_PRICE_ID: "price_pack",
    STRIPE_SELLER_PACK_30_PRICE_ID: "price_large_pack",
    STRIPE_SELLER_STARTER_ANNUAL_PRICE_ID: "price_annual",
    STRIPE_SUCCESS_URL: "http://localhost/success",
    STRIPE_CANCEL_URL: "http://localhost/cancel",
  }))
    vi.stubEnv(k, v);
  vi.stubEnv("VERCEL", undefined);
  webhook = (await import("../../../api/stripe/webhook.js")).default as any;
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,
    is_anonymous boolean DEFAULT false,phone text,created_at timestamptz DEFAULT now());
  CREATE TABLE generation_reservations(user_id uuid,status text);
  CREATE TABLE profiles(id uuid PRIMARY KEY,email text, stripe_customer_id text,stripe_subscription_id text,
   account_status text DEFAULT 'active',free_trial_limit int DEFAULT 1,free_lifetime_generations_used int DEFAULT 0,
   subscription_status text default 'free',subscription_tier text default 'free',pack_credits int default 0,
   custom_daily_limit int,custom_monthly_limit int,custom_limit_expires_at timestamptz,paid_access_expires_at timestamptz,
   current_period_end timestamptz,seller_interval text,seller_reset_at timestamptz,
   is_legacy_plan boolean,api_calls_this_month int default 8,last_api_call_reset timestamptz);
  CREATE TABLE credit_ledger(id uuid PRIMARY KEY default gen_random_uuid(),stripe_session_id text UNIQUE,user_id uuid,type text,delta int,balance_after int,metadata jsonb,created_at timestamptz NOT NULL DEFAULT now());`);
  const grants = load("2026-06-13_pricing_entitlements");
  await db.exec(
    grants.slice(
      grants.indexOf("CREATE OR REPLACE FUNCTION grant_credit_pack("),
      grants.indexOf("CREATE OR REPLACE FUNCTION consume_pack_credit("),
    ),
  );
  await db.exec(load("2026-08-23_paid_invoice_usage_periods"));
  await db.exec(load("2026-12-23_guest_checkout"));
  await db.exec(load("2026-12-24_guest_purchase_recovery"));
  await db.exec(load("20261223142121_release_web_checkout"));
  await db.exec(load("20261223145100_direct_guest_checkout"));
}, 30000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await db.close();
});
beforeEach(async () => {
  vi.resetAllMocks();
  mocks.recover.mockResolvedValue({ claimed: false });
  await db.exec(
    "TRUNCATE auth.users,profiles,credit_ledger,guest_checkouts,guest_member_holds,generation_reservations",
  );
  mocks.rpc.mockImplementation(async (name, args) => {
    if (name === "direct_guest_step")
      return (
        await db.query("select direct_guest_step($1,$2) as data", [
          args.p_action,
          JSON.stringify(args.p_input),
        ])
      ).rows[0];
    if (name === "recover_guest_purchase")
      return (
        await db.query("select recover_guest_purchase($1,$2,$3) as data", [
          args.p_owner,
          args.p_session,
          args.p_verified && JSON.stringify(args.p_verified),
        ])
      ).rows[0];
    if (name === "release_web_checkout")
      return (
        await db.query("select release_web_checkout($1,$2,$3) as data", [
          args.p_session,
          args.p_request,
          args.p_digest,
        ])
      ).rows[0];
    expect(name).toBe("guest_checkout_step");
    const result = await db.query("select guest_checkout_step($1,$2) as data", [
      args.p_action,
      JSON.stringify(args.p_input),
    ]);
    return result.rows[0];
  });
  mocks.user.mockResolvedValue({
    data: { user: { id: owner, email, email_confirmed_at: "2026-01-01" } },
  });
  mocks.price.mockImplementation(async (id) =>
    id === "price_pack"
      ? { active: true, currency: "eur", unit_amount: 299, type: "one_time" }
      : {
          active: true,
          currency: "eur",
          unit_amount: 2999,
          type: "recurring",
          recurring: { interval: "year", interval_count: 1 },
        },
  );
  mocks.create.mockImplementation(async (params) => ({
    ...session(params.mode === "payment"),
    metadata: params.metadata,
    customer: params.customer,
    status: "open",
    payment_status: "unpaid",
  }));
  mocks.retrieve.mockResolvedValue(session());
  mocks.intent.mockResolvedValue({
    id: "pi_pack",
    customer: "cus_new",
    status: "succeeded",
    currency: "eur",
    amount_received: 299,
    latest_charge: { paid: true, amount_refunded: 0, disputed: false },
  });
  mocks.subscription.mockResolvedValue(sub);
  mocks.invoice.mockResolvedValue(invoice);
  mocks.customers.mockResolvedValue({ data: [] });
  mocks.customerCreate.mockImplementation(async ({ email, metadata }) => ({
    id: "cus_new",
    email,
    metadata,
  }));
  mocks.customerRetrieve.mockResolvedValue({
    id: "cus_new",
    email,
    metadata: session().metadata,
  });
  mocks.sessions.mockResolvedValue({ data: [] });
  mocks.subscriptions.mockResolvedValue({ data: [sub] });
});

const directPack = {
  action: "start",
  deviceKey,
  requestId: start.requestId,
  checkoutType: "credit_pack",
  packId: "credits_10",
  direct: true,
};
const recurring = { ...subscription, direct: true };
const web = { origin: "https://autolister.app" };

function directReceipt(pack: boolean, metadata: Record<string, string>) {
  const receipt = session(pack);
  const line = receipt.line_items.data[0];
  return {
    ...receipt,
    metadata,
    consent: pack ? null : { terms_of_service: "accepted" },
    line_items: {
      data: [
        {
          ...line,
          price: {
            ...line.price,
            livemode: false,
            currency: "eur",
            unit_amount: receipt.amount_total,
            recurring: pack ? null : { interval: "year", interval_count: 1 },
          },
        },
      ],
    },
  };
}
async function admitDevice() {
  const user = { id: randomUUID(), is_anonymous: true };
  await db.query("insert into auth.users(id,is_anonymous) values ($1,true)", [
    user.id,
  ]);
  mocks.user.mockResolvedValue({ data: { user } });
  return user;
}
async function recoverToMember(freshSignIn = false) {
  mocks.user.mockResolvedValue({
    data: { user: { id: owner, email, email_confirmed_at: "2026-01-01" } },
  });
  const recovery = await vi.importActual<
    typeof import("../../../utils/guestRecovery")
  >("../../../utils/guestRecovery");
  mocks.recover.mockImplementation(recovery.recoverGuestPurchases);
  const body = freshSignIn ? { action: "claim" } : claim;
  expect((await request(body, auth)).body).toEqual({ claimed: true });
  expect((await request(claim, auth)).body).toEqual({ claimed: true });
}
it.each(["web", "extension", "express"])(
  "settles a direct %s pack exactly once across polling, webhooks and receipt recovery",
  async (source) => {
    vi.stubEnv("MOBILE_WEB_APP_ENABLED", "true");
    vi.stubEnv("STRIPE_SELLER_EXPRESS", "true");
    const express = source === "express",
      origin = source === "extension" ? {} : web;
    const open = (params: { metadata: Record<string, string> }) => ({
      ...session(),
      customer: null,
      metadata: params.metadata,
      payment_status: "unpaid",
      status: "open",
      ...(express
        ? { url: null, client_secret: sessionId + "_secret_fixture" }
        : {}),
    });
    mocks.raw.mockImplementation(async (_method, _path, params) =>
      open(params),
    );
    mocks.create.mockImplementation(async (params) => open(params));
    const draftReceipt = randomUUID();
    const result = await request(
      { ...directPack, express, draftReceipt },
      origin,
    );
    expect(result.code).toBe(200);
    expect(result.body).toEqual({
      requestId: start.requestId,
      sessionId,
      ...(express
        ? { clientSecret: sessionId + "_secret_fixture" }
        : { url: session().url }),
    });
    const args = express
      ? mocks.raw.mock.calls[0].slice(2)
      : mocks.create.mock.calls[0];
    const draftDigest = createHash("sha256").update(draftReceipt).digest("hex");
    expect(mocks.rpc.mock.calls).toContainEqual([
      "direct_guest_step",
      expect.objectContaining({
        p_action: "start",
        p_input: expect.objectContaining({ draftDigest }),
      }),
    ]);
    expect(JSON.stringify(mocks.rpc.mock.calls)).not.toContain(draftReceipt);
    expect(JSON.stringify(args)).not.toContain(draftDigest);
    expect(JSON.stringify(args)).not.toContain(draftReceipt);
    expect(args[1].idempotencyKey).toBe("direct_checkout:" + start.requestId);
    expect(args[0].customer_creation).toBe("always");
    expect(args[0].customer).toBeUndefined();
    expect(args[0].customer_email).toBeUndefined();
    expect(mocks.customerCreate).not.toHaveBeenCalled();
    if (express)
      expect(args[0]).toMatchObject({
        ui_mode: "elements",
        return_url:
          web.origin + "/app?checkout=success&guest_pack=" + start.requestId,
      });
    const paid = directReceipt(true, args[0].metadata);
    await db.exec(
      "update guest_checkouts set created_at=now()-interval '5 seconds'",
    );
    mocks.retrieve.mockResolvedValueOnce({ ...paid, payment_status: "unpaid" });
    expect((await request(status, origin)).body).toMatchObject({
      paid: false,
      expired: false,
    });
    mocks.retrieve.mockResolvedValue(paid);
    mocks.intent.mockResolvedValueOnce({
      id: "pi_pack",
      customer: "cus_new",
      status: "succeeded",
      currency: "eur",
      amount_received: 299,
      latest_charge: { paid: true, amount_refunded: 299, disputed: false },
    });
    expect((await request(status, origin)).code).toBe(503);
    expect(
      (await db.query("select paid_at from guest_checkouts")).rows[0],
    ).toEqual({ paid_at: null });
    expect((await request(status, origin)).body).toEqual({
      paid: true,
      expired: false,
      claimed: false,
    });
    expect(await event("checkout.session.async_payment_succeeded", paid)).toBe(
      200,
    );
    const user = await admitDevice();
    const payload = { ...claim, deviceKey };
    expect(
      (await request({ ...claim, deviceKey: "a".repeat(64) }, auth)).code,
    ).toBe(403);
    const attempts = await Promise.all([
      request(payload, auth),
      request(payload, auth),
    ]);
    expect(attempts.map((r) => r.body)).toEqual([
      { claimed: true, checkoutEmail: email },
      { claimed: true, checkoutEmail: email },
    ]);
    expect(await profile()).toMatchObject({
      id: user.id,
      email: null,
      pack_credits: 10,
    });
    expect((await db.query("select * from credit_ledger")).rows).toHaveLength(
      1,
    );
    await admitDevice();
    expect((await request(payload, auth)).code).toBe(403);

    // Stripe creates a Customer for direct packs without a guest metadata tag.
    await account();
    mocks.customerRetrieve.mockResolvedValue({
      id: paid.customer,
      email,
      metadata: {},
      livemode: false,
    });
    await recoverToMember(source === "web");
    expect(
      (
        await db.query(
          "select id,pack_credits from profiles order by pack_credits",
        )
      ).rows,
    ).toEqual([
      { id: user.id, pack_credits: 0 },
      { id: owner, pack_credits: 10 },
    ]);
    expect(mocks.notify).not.toHaveBeenCalled();
  },
);

it("uses the verified session on checkout return and never activates the same order on another device", async () => {
  vi.stubEnv("MOBILE_WEB_APP_ENABLED", "true");
  await account();
  mocks.create.mockImplementationOnce(async (params) => ({
    ...session(),
    customer: null,
    metadata: params.metadata,
    payment_status: "unpaid",
    status: "open",
  }));
  expect((await request(directPack, web)).code).toBe(200);
  const paid = directReceipt(true, mocks.create.mock.calls[0][0].metadata);
  mocks.retrieve.mockResolvedValue(paid);
  expect(await event("checkout.session.completed", paid)).toBe(200);
  const headers = { ...web, ...auth };
  mocks.user.mockResolvedValueOnce({ data: { user: { id: owner, email } } });
  expect((await request(claim, headers)).code).toBe(401);
  mocks.user.mockResolvedValueOnce({
    data: {
      user: {
        id: owner,
        email: "unrelated@fixture.invalid",
        email_confirmed_at: "2026-01-01",
      },
    },
  });
  expect((await request(claim, headers)).body).toEqual({
    code: "email_mismatch",
  });
  expect(await profile()).toMatchObject({ pack_credits: 0 });
  await recoverToMember();
  expect(await profile()).toMatchObject({ pack_credits: 10 });
  expect(
    (await db.query("SELECT device_owner,claimed_by FROM guest_checkouts"))
      .rows,
  ).toEqual([{ device_owner: null, claimed_by: owner }]);
  await admitDevice();
  expect((await request({ ...claim, deviceKey }, headers)).body).toEqual({
    code: "device_mismatch",
  });
  expect((await db.query("SELECT * FROM credit_ledger")).rows).toHaveLength(1);
});

it("rejects direct packs with supplied identity, subscriptions without an address, and unsupported express attempts", async () => {
  vi.stubEnv("MOBILE_WEB_APP_ENABLED", "true");
  vi.stubEnv("STRIPE_SELLER_EXPRESS", "false");
  expect((await request({ ...directPack, email }, web)).code).toBe(400);
  expect((await request({ ...recurring, email: undefined }, web)).code).toBe(
    400,
  );
  expect((await request({ ...directPack, express: true }, web)).code).toBe(403);
  vi.stubEnv("STRIPE_SELLER_EXPRESS", "true");
  expect((await request({ ...recurring, express: true }, web)).code).toBe(400);
  expect((await request({ ...directPack, express: true })).code).toBe(403);
  expect((await request(directPack, auth)).code).toBe(409);
  expect(mocks.raw).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
});

it.each(["extension", "web"])(
  "verifies a direct %s subscription before granting only to its paying browser",
  async (source) => {
    vi.stubEnv("MOBILE_WEB_APP_ENABLED", "true");
    const origin = source === "extension" ? {} : web;
    await account();
    const draftReceipt = randomUUID();
    const result = await request({ ...recurring, draftReceipt }, origin);
    expect(result.code).toBe(200);
    const params = mocks.create.mock.calls[0][0];
    expect(JSON.stringify(params)).not.toContain(draftReceipt);
    expect(params).toMatchObject({
      mode: "subscription",
      customer: "cus_new",
      consent_collection: { terms_of_service: "required" },
    });
    expect(
      (await request({ ...recurring, requestId: randomUUID() }, origin)).code,
    ).toBe(409);
    expect(mocks.create).toHaveBeenCalledOnce();
    const paid = directReceipt(false, params.metadata);
    mocks.invoice.mockResolvedValue({
      ...invoice,
      currency: "eur",
      livemode: false,
    });
    mocks.retrieve.mockResolvedValue(paid);
    for (const mismatch of [
      { consent: null },
      { customer: "cus_other" },
      { customer_details: { email: "other@example.invalid" } },
    ]) {
      mocks.retrieve.mockResolvedValueOnce({ ...paid, ...mismatch });
      expect(await event("checkout.session.completed", paid)).toBe(500);
      expect(
        (await db.query("select paid_at from guest_checkouts")).rows[0],
      ).toEqual({ paid_at: null });
    }
    mocks.invoice.mockResolvedValueOnce({
      ...invoice,
      currency: "eur",
      amount_paid: 1,
    });
    expect(await event("checkout.session.completed", paid)).toBe(500);
    expect(await event("customer.subscription.created", sub)).toBe(200);
    expect(await event("checkout.session.completed", paid)).toBe(200);
    expect(await event("checkout.session.completed", paid)).toBe(200);
    const device = await admitDevice();
    for (let n = 0; n < 2; n++)
      expect((await request({ ...claim, deviceKey }, auth)).body).toEqual({
        claimed: true,
        checkoutEmail: email,
      });
    expect(
      (await db.query("select * from profiles where id=$1", [device.id]))
        .rows[0],
    ).toMatchObject({
      subscription_tier: "starter",
      seller_interval: "annual",
      stripe_subscription_id: sub.id,
      email: null,
    });
    expect(
      (await db.query("select * from profiles where id=$1", [owner])).rows[0],
    ).toMatchObject({
      subscription_tier: "free",
      stripe_subscription_id: null,
    });
    mocks.customerRetrieve.mockResolvedValue({
      id: paid.customer,
      email,
      livemode: false,
      metadata: params.subscription_data.metadata,
    });
    await db.query("update profiles set api_calls_this_month=3 where id=$1", [
      device.id,
    ]);
    await recoverToMember(source === "extension");
    expect(
      (await db.query("select * from profiles where id=$1", [owner])).rows[0],
    ).toMatchObject({
      subscription_tier: "starter",
      stripe_subscription_id: sub.id,
      api_calls_this_month: 3,
    });
    mocks.user.mockResolvedValue({ data: { user: device } });
    expect((await request({ ...claim, deviceKey }, auth)).code).toBe(403);
    expect(mocks.notify).not.toHaveBeenCalled();
  },
);

it("returns a web pack to the initiating app without credentials and releases only a verified unpaid cancellation", async () => {
  const origin = { origin: "https://autolister.app" };
  vi.stubEnv("MOBILE_WEB_APP_ENABLED", "true");
  expect((await request(subscription, origin)).code).toBe(401);
  expect(
    (await request(start, { origin: "https://www.vinted.co.uk" })).code,
  ).toBe(403);
  expect((await request(start, { ...origin, ...auth })).code).toBe(409);
  const response = await request(start, origin);
  expect(response.code).toBe(200);
  expect(response.body.requestId).toBe(start.requestId);
  const params = mocks.create.mock.calls[0][0];
  expect(params.success_url).toBe(
    "https://autolister.app/app?checkout=success&guest_pack=" + start.requestId,
  );
  expect(params.cancel_url).toBe(
    "https://autolister.app/app?checkout=cancel&guest_pack=" + start.requestId,
  );
  expect(params.metadata.source).toBe("web_guest");
  const cancel = { action: "cancel", sessionId, deviceKey };
  expect(
    (await request({ ...cancel, deviceKey: "a".repeat(64) }, origin)).code,
  ).toBe(403);
  expect((await request(cancel)).code).toBe(403);
  const proof = { ...session(), metadata: params.metadata };
  mocks.retrieve.mockResolvedValue({
    ...proof,
    status: "complete",
    payment_status: "unpaid",
  });
  expect((await request(cancel, origin)).body).toEqual({ expired: false });
  expect(mocks.expire).not.toHaveBeenCalled();
  mocks.retrieve.mockResolvedValue({
    ...proof,
    status: "open",
    payment_status: "unpaid",
  });
  mocks.expire.mockResolvedValue({
    ...proof,
    status: "expired",
    payment_status: "unpaid",
  });
  expect((await request(cancel, origin)).body).toEqual({ expired: true });
  expect((await request(cancel, origin)).body).toEqual({ expired: true });
  expect(mocks.expire).toHaveBeenCalledTimes(1);
  expect((await request(status, origin)).body.expired).toBe(true);
  vi.stubEnv("MOBILE_WEB_APP_ENABLED", "false");
});

it("requires local opt-in, exact origin, valid catalog and service role", async () => {
  expect(
    (await request(start, { origin: "https://untrusted.invalid" })).code,
  ).toBe(403);
  expect((await request({ ...start, email: undefined })).code).toBe(400);
  expect((await request({ ...start, deviceKey: undefined })).code).toBe(400);
  expect((await request({ ...start, deviceKey: "A".repeat(64) })).code).toBe(
    400,
  );
  expect((await request({ ...start, email: "invalid" })).code).toBe(400);
  expect((await request({ ...start, packId: "credits_100" })).code).toBe(400);
  vi.stubEnv("LOCAL_GUEST_CHECKOUT_ENABLED", "false");
  expect((await request(start)).code).toBe(404);
  vi.stubEnv("LOCAL_GUEST_CHECKOUT_ENABLED", "true");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_disabled_fixture");
  expect((await request(start)).code).toBe(404);
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  expect(mocks.create).not.toHaveBeenCalled();
  await db.exec("set role authenticated");
  try {
    await expect(
      db.query("select guest_checkout_step('state','{}')"),
    ).rejects.toThrow(/permission denied/);
    await expect(db.query("select * from guest_checkouts")).rejects.toThrow(
      /permission denied/,
    );
  } finally {
    await db.exec("reset role");
  }
});

it("blocks normalized-address collisions before payment without disclosing any prior customer", async () => {
  await account();
  await db.exec(
    "update profiles set subscription_status='active',email=upper(email),stripe_customer_id='cus_private'",
  );
  const duplicate = { code: "purchase_exists" };
  const blocked = await request(subscription);
  expect(blocked.code).toBe(409);
  expect(blocked.body).toEqual(duplicate);
  await db.exec(
    "update profiles set subscription_status='free',account_status='paused'",
  );
  expect((await request(start)).body).toEqual(duplicate);
  await db.exec("update profiles set account_status='active'");
  expect((await request(subscription)).body).toEqual(duplicate);
  expect(mocks.subscriptions).toHaveBeenCalledWith(
    expect.objectContaining({ customer: "cus_private" }),
  );
  await db.exec("update profiles set stripe_customer_id=null");
  mocks.customers.mockResolvedValueOnce({
    data: [{ id: "cus_unlinked", email }],
  });
  expect((await request(subscription)).body).toEqual(duplicate);
  mocks.customers.mockResolvedValueOnce({ data: [], has_more: true });
  expect((await request(subscription)).body).toEqual(duplicate);
  mocks.customers.mockResolvedValueOnce({
    data: [{ id: "cus_unlinked", email }],
  });
  mocks.subscriptions.mockResolvedValueOnce({ data: [] });
  mocks.sessions.mockResolvedValueOnce({
    data: [{ mode: "subscription", status: "open" }],
  });
  expect((await request(subscription)).body).toEqual(duplicate);
  mocks.customers.mockRejectedValueOnce(new Error("lookup unavailable"));
  expect((await request(subscription)).code).toBe(503);
  expect(mocks.customerCreate).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
});

it("serializes simultaneous device starts and never releases a pending payment on elapsed time alone", async () => {
  const other = {
    ...start,
    requestId: randomUUID(),
    deviceKey: "a".repeat(64),
    email: email.toUpperCase(),
  };
  const results = await Promise.all([request(start), request(other)]);
  expect(results.map((r) => r.code).sort()).toEqual([200, 409]);
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.customerCreate).toHaveBeenCalledTimes(1);
  const first = (
    await db.query<{ request_id: string }>(
      "SELECT request_id FROM guest_checkouts",
    )
  ).rows[0];
  const next = first.request_id === start.requestId ? other : start;
  expect(
    (await request({ ...next, requestId: first.request_id })).body,
  ).toEqual({ code: "purchase_exists" });
  await db.exec(
    "update guest_checkouts set expires_at=now()-interval '10 minutes'",
  );
  const previous = {
    ...session(),
    metadata: { guest_checkout_request: first.request_id },
  };
  mocks.retrieve.mockResolvedValueOnce(previous);
  expect((await request(next)).body).toEqual({ code: "purchase_exists" });
  mocks.retrieve.mockResolvedValueOnce({
    ...previous,
    status: "expired",
    payment_status: "unpaid",
  });
  mocks.customerCreate.mockResolvedValueOnce({
    id: "cus_second",
    email,
    metadata: { guest_checkout_request: next.requestId },
  });
  mocks.create.mockResolvedValueOnce({
    ...session(),
    id: "cs_test_second",
    metadata: { guest_checkout_request: next.requestId },
    customer: "cus_second",
    status: "open",
    payment_status: "unpaid",
  });
  expect((await request(next)).body.sessionId).toBe("cs_test_second");
});

it("blocks both member checkout routes when the guest wins, even after a member preflight", async () => {
  const member = await prepareMemberCheckout(
    new Stripe("sk_test_fixture"),
    email.toUpperCase(),
    false,
  );
  expect(member).toBeTruthy();
  expect((await request(start)).code).toBe(200);
  expect(await member!.reserve()).toBe(false);
  for (const pack of [false, true]) {
    const response = await memberRequest(pack);
    expect(response.code).toBe(409);
    expect(response.body).toEqual({ code: "purchase_exists" });
  }
  expect(await event("checkout.session.completed", session())).toBe(200);
  expect((await memberRequest(true)).code).toBe(409);
  await account();
  expect((await request(claim, auth)).code).toBe(200);
  expect((await memberRequest(false)).code).toBe(409);
  expect(mocks.create).toHaveBeenCalledTimes(1);
});

it("holds an open member session until verified expiry and blocks incomplete settlement", async () => {
  mocks.create.mockResolvedValueOnce({
    ...session(),
    id: "cs_test_member",
    status: "open",
    payment_status: "unpaid",
  });
  expect((await memberRequest(true)).code).toBe(200);
  for (const state of [
    { status: "open", payment_status: "unpaid" },
    { status: "complete", payment_status: "paid" },
  ]) {
    mocks.retrieve.mockResolvedValueOnce({
      ...session(),
      id: "cs_test_member",
      ...state,
    });
    expect((await request(start)).code).toBe(409);
  }
  expect(mocks.create).toHaveBeenCalledTimes(1);
  mocks.retrieve.mockResolvedValueOnce({
    ...session(),
    id: "cs_test_member",
    status: "expired",
    payment_status: "unpaid",
  });
  expect((await request(start)).code).toBe(200);
});

it("releases paid member pack holds only after settlement and the duplicate window", async () => {
  mocks.create.mockResolvedValueOnce({
    ...session(),
    id: "cs_test_member",
    status: "open",
    payment_status: "unpaid",
  });
  expect((await memberRequest(true)).code).toBe(200);
  mocks.retrieve.mockResolvedValue({ ...session(), id: "cs_test_member" });
  await db.exec(
    "insert into credit_ledger(stripe_session_id,delta) values ('cs_test_member',10)",
  );
  expect((await request(start)).code).toBe(409);
  await db.exec(
    "update credit_ledger set created_at=now()-interval '10 minutes'",
  );
  expect((await request(start)).code).toBe(200);
});

it("refuses a checkout with a changed payer email or changed Stripe customer", async () => {
  await request(start);
  for (const mismatch of [
    { customer: "cus_wrong" },
    { customer_details: { email: "mismatch@fixture.invalid" } },
  ]) {
    mocks.retrieve.mockResolvedValueOnce({ ...session(), ...mismatch });
    expect(await event("checkout.session.completed", session())).toBe(500);
    expect((await request(status)).body.paid).toBe(false);
  }
});

it("binds paid packs to a new anonymous UID and the original device, with no email or extra trial", async () => {
  await request(start);
  const initial = (
    await db.query<{ device_digest: string }>("select * from guest_checkouts")
  ).rows[0];
  expect(initial.device_digest).toMatch(/^[a-f0-9]{64}$/);
  expect(
    JSON.stringify([
      initial,
      mocks.create.mock.calls,
      mocks.customerCreate.mock.calls,
      mocks.rpc.mock.calls,
    ]),
  ).not.toContain(deviceKey);
  const anon = { id: randomUUID(), is_anonymous: true };
  mocks.user.mockResolvedValue({ data: { user: anon } });
  const deviceClaim = { ...claim, deviceKey };
  expect((await request(deviceClaim, auth)).body.code).toBe("payment_pending");
  expect(await event("checkout.session.completed", session())).toBe(200);
  expect((await request({ ...start, requestId: randomUUID() })).body).toEqual({
    code: "purchase_exists",
  });
  expect(
    (await request({ ...deviceClaim, deviceKey: "a".repeat(64) }, auth)).code,
  ).toBe(403);
  expect((await request(claim, auth)).code).toBe(403);
  expect((await request({ action: "claim", deviceKey }, auth)).code).toBe(403);
  await db.query(
    "insert into auth.users(id,is_anonymous,created_at) values($1,true,now()-interval '2 hours')",
    [anon.id],
  );
  expect((await request(deviceClaim, auth)).code).toBe(403);
  await db.exec("update auth.users set created_at=now(),is_anonymous=false");
  expect((await request(deviceClaim, auth)).code).toBe(403);
  await db.exec(
    "update auth.users set is_anonymous=true,email='owner@fixture.invalid'",
  );
  expect((await request(deviceClaim, auth)).code).toBe(403);
  expect(await profile()).toBeUndefined();
  await db.exec("update auth.users set email=null");
  expect((await request(deviceClaim, auth)).body).toEqual({ claimed: true });
  expect((await request(deviceClaim, auth)).body).toEqual({ claimed: true });
  expect(await profile()).toMatchObject({
    email: null,
    id: anon.id,
    pack_credits: 10,
    free_lifetime_generations_used: 1,
    free_trial_limit: 1,
  });
  expect(
    (await db.query("select claimed_by,device_owner from guest_checkouts"))
      .rows,
  ).toEqual([{ claimed_by: anon.id, device_owner: anon.id }]);
  expect((await request({ ...start, requestId: randomUUID() })).body).toEqual({
    code: "purchase_exists",
  });
  mocks.user.mockResolvedValueOnce({
    data: { user: { ...anon, id: randomUUID() } },
  });
  expect((await request(deviceClaim, auth)).code).toBe(403);
  expect(
    (await request({ ...deviceClaim, deviceKey: "0".repeat(64) }, auth)).code,
  ).toBe(403);
  expect(mocks.user).toHaveBeenCalledWith("verified", { guestCheckout: true });
  expect(mocks.recover).not.toHaveBeenCalled();
  expect(mocks.notify).not.toHaveBeenCalled();
});

const topup = {
  action: "topup",
  requestId: randomUUID(),
  previousSessionId: sessionId,
  deviceKey,
  checkoutType: "credit_pack",
  packId: "credits_30",
};
async function anonymousWallet() {
  expect((await request(start)).code).toBe(200);
  expect(await event("checkout.session.completed", session())).toBe(200);
  const anon = { id: randomUUID(), is_anonymous: true };
  await db.query("insert into auth.users(id,is_anonymous) values ($1,true)", [
    anon.id,
  ]);
  mocks.user.mockResolvedValue({ data: { user: anon } });
  expect((await request({ ...claim, deviceKey }, auth)).body).toEqual({
    claimed: true,
  });
  mocks.price.mockResolvedValue({
    active: true,
    currency: "eur",
    unit_amount: 699,
    type: "one_time",
  });
  vi.clearAllMocks();
  return anon;
}
async function spendPack(id: string, credits = 10) {
  await db.query("update profiles set pack_credits=0 where id=$1", [id]);
  await db.query(
    "insert into credit_ledger(user_id,type,delta,balance_after) values($1,'consume',$2,0)",
    [id, -credits],
  );
}
function nextPackFixture(id = "cs_test_next") {
  const next = {
    ...session(),
    id,
    url: "https://checkout.stripe.com/c/pay/" + id,
    amount_total: 699,
    customer: "cus_" + id,
    payment_intent: "pi_" + id,
    metadata: { guest_checkout_request: topup.requestId },
    line_items: {
      data: [
        {
          price: { id: "price_large_pack", type: "one_time" },
          quantity: 1,
          amount_total: 699,
        },
      ],
    },
  };
  const open = { ...next, status: "open", payment_status: "unpaid" };
  mocks.customerCreate.mockImplementation(async ({ email, metadata }) => ({
    id: next.customer,
    email,
    metadata,
  }));
  mocks.create.mockImplementation(async ({ metadata }) => {
    open.metadata = next.metadata = metadata;
    return open;
  });
  mocks.customerRetrieve.mockImplementation(async () => ({
    id: next.customer,
    email,
    metadata: next.metadata,
  }));
  mocks.retrieve.mockResolvedValue(open);
  mocks.intent.mockResolvedValue({
    id: next.payment_intent,
    customer: next.customer,
    status: "succeeded",
    currency: "eur",
    amount_received: 699,
    latest_charge: { paid: true, amount_refunded: 0, disputed: false },
  });
  return next;
}
it("only starts a topup on an authenticated, spent, unreserved original wallet", async () => {
  const anon = await anonymousWallet();
  expect((await request(topup)).code).toBe(401);
  expect((await request({ ...topup, email }, auth)).code).toBe(400);
  expect(
    (await request({ ...topup, deviceKey: "a".repeat(64) }, auth)).code,
  ).toBe(403);
  for (const user of [
    { ...anon, id: randomUUID() },
    { ...anon, email },
    { ...anon, is_anonymous: false },
  ]) {
    mocks.user.mockResolvedValueOnce({ data: { user } });
    expect((await request(topup, auth)).code).toBe(403);
  }
  expect((await request(topup, auth)).code).toBe(409);
  await db.exec("update profiles set pack_credits=0");
  expect((await request(topup, auth)).code).toBe(409);
  await spendPack(anon.id);
  await db.query(
    "insert into generation_reservations(user_id,status) values($1,'pending')",
    [anon.id],
  );
  expect((await request(topup, auth)).code).toBe(409);
  await db.exec(
    "update generation_reservations set status='committed';update auth.users set is_anonymous=false",
  );
  expect((await request(topup, auth)).code).toBe(409);
  await db.exec(
    "update auth.users set is_anonymous=true;update profiles set account_status='paused'",
  );
  expect((await request(topup, auth)).code).toBe(409);
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.customerCreate).not.toHaveBeenCalled();
});
it("serializes competing repeat orders, reuses the open checkout and credits only the paying wallet once", async () => {
  const anon = await anonymousWallet();
  await spendPack(anon.id);
  const next = nextPackFixture();
  const other = { ...topup, requestId: randomUUID() };
  const contenders = await Promise.all([
    request(topup, auth),
    request(other, auth),
  ]);
  expect(contenders.map((r) => r.code).sort()).toEqual([200, 409]);
  const opened = { sessionId: next.id, url: next.url };
  expect((await request(topup, auth)).body).toEqual(opened);
  expect((await request(other, auth)).body).toEqual(opened);
  expect(mocks.customerCreate).toHaveBeenCalledExactlyOnceWith(
    {
      email,
      metadata: {
        guest_checkout_request: next.metadata.guest_checkout_request,
      },
    },
    {
      idempotencyKey: "guest_customer:" + next.metadata.guest_checkout_request,
    },
  );
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(JSON.stringify(mocks.create.mock.calls)).not.toContain(deviceKey);
  const refilled = { ...claim, sessionId: next.id, deviceKey };
  expect((await request(refilled, auth)).body.code).toBe("payment_pending");
  mocks.retrieve.mockResolvedValue(next);
  expect((await request(other, auth)).code).toBe(409);
  expect(await event("checkout.session.async_payment_succeeded", next)).toBe(
    200,
  );
  expect(await event("checkout.session.completed", next)).toBe(200);
  expect((await request({ ...status, sessionId: next.id })).body).toEqual({
    paid: true,
    expired: false,
    claimed: false,
  });
  mocks.user.mockResolvedValueOnce({
    data: { user: { ...anon, id: randomUUID() } },
  });
  expect((await request(refilled, auth)).code).toBe(403);
  expect(
    (await request({ ...refilled, deviceKey: "0".repeat(64) }, auth)).code,
  ).toBe(403);
  await db.query(
    "insert into generation_reservations(user_id,status) values($1,'pending')",
    [anon.id],
  );
  expect((await request(refilled, auth)).code).toBe(409);
  await db.exec("update generation_reservations set status='committed'");
  const claims = await Promise.all([
    request(refilled, auth),
    request(refilled, auth),
  ]);
  expect(claims.map((r) => r.body)).toEqual([
    { claimed: true },
    { claimed: true },
  ]);
  expect(await profile()).toMatchObject({
    id: anon.id,
    pack_credits: 30,
    free_lifetime_generations_used: 1,
  });
  expect(
    (
      await db.query(
        "select delta from credit_ledger where type='purchase' order by delta",
      )
    ).rows,
  ).toEqual([{ delta: 10 }, { delta: 30 }]);
  expect(
    (
      await db.query(
        "select device_owner from guest_checkouts where device_owner is not null",
      )
    ).rows,
  ).toEqual([{ device_owner: anon.id }]);
  expect((await request({ ...claim, deviceKey }, auth)).code).toBe(200);
  await spendPack(anon.id, 30);
  expect(
    (await request({ ...topup, requestId: randomUUID() }, auth)).code,
  ).toBe(409);
  nextPackFixture("cs_test_third");
  expect(
    (
      await request(
        { ...topup, previousSessionId: next.id, requestId: randomUUID() },
        auth,
      )
    ).code,
  ).toBe(200);
});
it("only replaces a repeat order after verified expired unpaid status for that exact Stripe customer", async () => {
  const anon = await anonymousWallet();
  await spendPack(anon.id);
  const next = nextPackFixture();
  expect((await request(topup, auth)).code).toBe(200);
  await db.query(
    "update guest_checkouts set expires_at=now()-interval '1 minute' where session_id=$1",
    [next.id],
  );
  const replacement = { ...topup, requestId: randomUUID() };
  const expired = { ...next, status: "expired", payment_status: "unpaid" };
  for (const potential of [
    next,
    { ...expired, customer: "cus_other" },
    { ...expired, payment_status: "paid" },
  ]) {
    mocks.retrieve.mockResolvedValueOnce(potential);
    expect((await request(replacement, auth)).code).toBe(409);
  }
  mocks.retrieve.mockResolvedValueOnce(expired);
  const latest = nextPackFixture("cs_test_replacement");
  expect((await request(replacement, auth)).body.sessionId).toBe(latest.id);
  expect((await request(topup, auth)).code).toBe(409);
  expect(
    (
      await db.query(
        "select session_id from guest_checkouts where previous_session_id is not null and released_at is null",
      )
    ).rows,
  ).toEqual([{ session_id: latest.id }]);
});

it("allows a plan after a spent pack, keeping subscription duplicate and webhook protections", async () => {
  const anon = await anonymousWallet();
  await spendPack(anon.id);
  const body = {
    action: "topup",
    requestId: randomUUID(),
    previousSessionId: sessionId,
    deviceKey,
    checkoutType: "subscription",
    tier: "starter",
    interval: "annual",
  };
  const metadata = { guest_checkout_request: body.requestId };
  const customer = "cus_subscription";
  const paid = { ...session(false), id: "cs_test_upgrade", metadata, customer };
  const open = { ...paid, status: "open", payment_status: "unpaid" };
  mocks.price.mockResolvedValue({
    active: true,
    currency: "eur",
    unit_amount: 2999,
    type: "recurring",
    recurring: { interval: "year", interval_count: 1, usage_type: "licensed" },
  });
  await account();
  await db.query(
    "update profiles set subscription_status='active' where id=$1",
    [owner],
  );
  expect((await request(body, auth)).code).toBe(409);
  await db.query("update profiles set subscription_status='free' where id=$1", [
    owner,
  ]);
  mocks.customers.mockResolvedValueOnce({ data: [{ id: "cus_other", email }] });
  expect((await request(body, auth)).code).toBe(409);
  expect(mocks.create).not.toHaveBeenCalled();
  mocks.customerCreate.mockResolvedValue({ id: customer, email, metadata });
  mocks.customerRetrieve.mockResolvedValue({ id: customer, email, metadata });
  mocks.create.mockResolvedValue(open);
  mocks.retrieve.mockResolvedValue(open);
  expect((await request(body, auth)).body.sessionId).toBe(open.id);
  expect(
    (await request({ ...body, requestId: randomUUID() }, auth)).body.sessionId,
  ).toBe(open.id);
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(mocks.create.mock.calls[0][0]).toMatchObject({
    mode: "subscription",
    customer,
    subscription_data: { metadata },
  });
  const active = { ...sub, customer, metadata };
  mocks.subscription.mockResolvedValue(active);
  mocks.subscriptions.mockResolvedValue({ data: [active] });
  mocks.invoice.mockResolvedValue({ ...invoice, customer });
  mocks.retrieve.mockResolvedValue(paid);
  expect(await event("customer.subscription.created", active)).toBe(200);
  expect(await event("checkout.session.completed", paid)).toBe(200);
  const upgradeClaim = { ...claim, deviceKey, sessionId: open.id };
  expect((await request(upgradeClaim, auth)).body).toEqual({ claimed: true });
  expect((await request(upgradeClaim, auth)).body).toEqual({ claimed: true });
  expect(
    (await db.query("select * from profiles where id=$1", [anon.id])).rows[0],
  ).toMatchObject({
    subscription_tier: "starter",
    subscription_status: "active",
    seller_interval: "annual",
    stripe_customer_id: customer,
    stripe_subscription_id: active.id,
    pack_credits: 0,
    email: null,
  });
  expect(
    (
      await mocks.rpc("guest_checkout_step", {
        p_action: "observe",
        p_input: { request: body.requestId, subscription: active.id },
      })
    ).data,
  ).toEqual({ pending: false });
  await db.exec(
    "update guest_checkouts set claimed_at=now()-interval '10 minutes'",
  );
  expect((await memberRequest(false)).body).toEqual({
    code: "purchase_exists",
  });
  expect((await request({ ...body, requestId: randomUUID() }, auth)).code).toBe(
    409,
  );
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(mocks.notify).not.toHaveBeenCalled();
});

it("settles an anonymous subscription to the isolated device profile only", async () => {
  await account();
  mocks.retrieve.mockResolvedValue(session(false));
  await request(subscription);
  expect(await event("checkout.session.completed", session(false))).toBe(200);
  const id = randomUUID();
  await db.query("insert into auth.users(id,is_anonymous) values($1,true)", [
    id,
  ]);
  await db.query("insert into profiles(id) values($1)", [id]);
  mocks.user.mockResolvedValue({ data: { user: { id, is_anonymous: true } } });
  expect((await request({ ...claim, deviceKey }, auth)).body).toEqual({
    claimed: true,
  });
  expect(
    (
      await db.query(
        "select subscription_status,email from profiles where id=$1",
        [owner],
      )
    ).rows[0],
  ).toEqual({ subscription_status: "free", email });
  expect(
    (await db.query("select * from profiles where id=$1", [id])).rows[0],
  ).toMatchObject({
    subscription_status: "active",
    email: null,
    stripe_customer_id: "cus_new",
    stripe_subscription_id: sub.id,
    free_lifetime_generations_used: 1,
  });
  await db.exec(
    "update guest_checkouts set claimed_at=now()-interval '10 minutes'",
  );
  expect((await memberRequest(false)).body).toEqual({
    code: "purchase_exists",
  });
});

it("allows a later pack after the duplicate window without giving out the old session", async () => {
  await request(start);
  await account();
  await event("checkout.session.completed", session());
  expect((await request(claim, auth)).body).toEqual({ claimed: true });
  const second = { ...start, requestId: randomUUID() };
  expect((await request(second)).body).toEqual({ code: "purchase_exists" });
  await db.exec(
    "update guest_checkouts set claimed_at=now()-interval '6 minutes'",
  );
  const metadata = { guest_checkout_request: second.requestId };
  mocks.customerCreate.mockResolvedValueOnce({
    id: "cus_later",
    email,
    metadata,
  });
  mocks.create.mockResolvedValueOnce({
    ...session(),
    metadata,
    id: "cs_test_later",
    url: "https://checkout.stripe.com/c/pay/cs_test_later",
    customer: "cus_later",
    status: "open",
    payment_status: "unpaid",
  });
  expect((await request(second)).body.sessionId).toBe("cs_test_later");
  expect((await request(start)).body).toEqual({ code: "purchase_exists" });
});

it("reports verified recovery even when the device receipt was already settled", async () => {
  mocks.recover.mockResolvedValueOnce({ claimed: true });
  expect((await request({ action: "claim" }, auth)).body).toEqual({
    claimed: true,
  });
  expect(mocks.recover).toHaveBeenCalledWith(
    owner,
    undefined,
    expect.anything(),
  );
  expect(mocks.intent).not.toHaveBeenCalled();
});

it("reuses a checkout, withholds ownership until a verified matching login and grants a pack once", async () => {
  const result = await request({
    ...start,
    email: "  " + email.toUpperCase() + "  ",
  });
  expect(result.body).toEqual({ sessionId, url: session().url });
  const [params, options] = mocks.create.mock.calls[0];
  expect(params.customer).toBe("cus_new");
  expect(mocks.customerCreate).toHaveBeenCalledWith(
    { email, metadata: session().metadata },
    { idempotencyKey: "guest_customer:" + start.requestId },
  );
  expect(params.customer_email).toBeUndefined();
  expect(options.idempotencyKey).toContain(start.requestId);
  mocks.retrieve.mockResolvedValueOnce({
    ...session(),
    status: "open",
    payment_status: "unpaid",
  });
  expect((await request(start)).body).toEqual(result.body);
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(
    (await request({ ...subscription, requestId: start.requestId })).code,
  ).toBe(409);
  expect((await request(status)).body).toEqual({
    paid: false,
    expired: false,
    claimed: false,
  });
  expect(await event("checkout.session.completed", session(), false)).toBe(400);
  expect((await request(claim, auth)).code).toBe(409);
  expect(
    await event("checkout.session.completed", {
      ...session(),
      payment_status: "unpaid",
    }),
  ).toBe(200);
  expect((await request(status)).body.paid).toBe(false);
  await db.exec(
    "update guest_checkouts set expires_at=now()-interval '1 minute'",
  );
  mocks.retrieve.mockResolvedValueOnce({
    ...session(),
    status: "expired",
    payment_status: "unpaid",
  });
  expect((await request(status)).body).toEqual({
    paid: false,
    expired: true,
    claimed: false,
  });
  expect((await request(status)).body).toEqual({
    paid: false,
    expired: false,
    claimed: false,
  });
  expect(
    await event("checkout.session.async_payment_succeeded", session()),
  ).toBe(200);
  expect(await event("checkout.session.completed", session())).toBe(200);
  expect((await request(status)).body).toEqual({
    paid: true,
    expired: false,
    claimed: false,
  });
  expect(await profile()).toBeUndefined();
  expect((await request(claim)).code).toBe(401);
  await account();
  mocks.user.mockResolvedValueOnce({ data: { user: { id: owner, email } } });
  expect((await request(claim, auth)).code).toBe(401);
  mocks.user.mockResolvedValueOnce({
    data: {
      user: {
        id: owner,
        email: "different@fixture.invalid",
        email_confirmed_at: "2026-01-01",
      },
    },
  });
  expect((await request(claim, auth)).code).toBe(403);
  expect(await profile()).toMatchObject({ pack_credits: 0 });
  expect((await request(claim, auth)).body).toEqual({ claimed: true });
  expect((await request(claim, auth)).body).toEqual({ claimed: true });
  expect(await profile()).toMatchObject({ pack_credits: 10 });
  expect((await request(status)).body).toEqual({
    paid: true,
    expired: false,
    claimed: true,
  });
  expect((await db.query("select * from credit_ledger")).rows).toHaveLength(1);
  expect(mocks.notify).not.toHaveBeenCalled();
});

it("recovers a paid receipt after the session ID is lost without trusting a client email or granting twice", async () => {
  await request(start);
  expect(await event("checkout.session.completed", session())).toBe(200);
  const recover = { action: "claim" };
  expect((await request({ ...recover, email }, auth)).code).toBe(400);
  expect((await request(recover)).code).toBe(401);
  await account();
  await db.exec("update auth.users set email_confirmed_at=null");
  expect((await request(recover, auth)).body).toEqual({ claimed: false });
  await db.exec("update auth.users set email_confirmed_at=now()");
  expect((await request(recover, auth)).body).toEqual({ claimed: true });
  expect((await request(recover, auth)).body).toEqual({ claimed: false });
  expect((await request(claim, auth)).body).toEqual({ claimed: true });
  expect(await profile()).toMatchObject({ pack_credits: 10 });
});

it("does not accept an unrelated price, a refund, or an account not confirmed in Auth", async () => {
  await request(start);
  const swapped = session();
  swapped.line_items.data[0].price.id = "price_annual";
  mocks.retrieve.mockResolvedValueOnce(swapped);
  expect(await event("checkout.session.completed", session())).toBe(500);
  expect((await request(status)).body.paid).toBe(false);
  expect(await event("checkout.session.completed", session())).toBe(200);
  await account();
  mocks.intent.mockResolvedValueOnce({
    id: "pi_pack",
    customer: "cus_new",
    status: "succeeded",
    currency: "eur",
    amount_received: 299,
    latest_charge: { paid: true, amount_refunded: 299, disputed: false },
  });
  expect((await request(claim, auth)).body.code).toBe("payment_unavailable");
  await db.exec("update auth.users set email_confirmed_at=null");
  expect((await request(claim, auth)).body.code).toBe("email_mismatch");
  expect(await profile()).toMatchObject({ pack_credits: 0 });
});

it("holds out-of-order subscription events and a paid invoice for verified claim, guarding existing subscriptions", async () => {
  await account();
  mocks.retrieve.mockResolvedValue(session(false));
  expect((await request(subscription)).code).toBe(200);
  const params = mocks.create.mock.calls[0][0];
  expect(params.subscription_data.metadata).toEqual(session(false).metadata);
  expect(params.customer_email).toBeUndefined();
  expect(await event("invoice.paid", invoice)).toBe(200);
  expect(await event("customer.subscription.created", sub)).toBe(200);
  expect(await event("checkout.session.completed", session(false))).toBe(200);
  expect(await event("customer.subscription.updated", sub)).toBe(200);
  expect(await profile()).toMatchObject({ subscription_status: "free" });
  mocks.subscriptions.mockResolvedValueOnce({
    data: [sub, { id: "sub_existing", status: "active" }],
  });
  expect((await request(claim, auth)).body.code).toBe("subscription_conflict");
  await db.exec(
    "update profiles set subscription_status='active',stripe_subscription_id='sub_existing'",
  );
  expect((await request(claim, auth)).body.code).toBe("subscription_conflict");
  await db.exec(
    "update profiles set subscription_status='free',stripe_subscription_id=null",
  );
  mocks.invoice.mockResolvedValueOnce({ ...invoice, status: "open" });
  expect((await request(claim, auth)).body.code).toBe("payment_unavailable");
  expect((await request(claim, auth)).body).toEqual({ claimed: true });
  expect(await profile()).toMatchObject({
    stripe_subscription_id: sub.id,
    subscription_tier: "starter",
    subscription_status: "active",
    seller_interval: "annual",
    last_usage_reset_invoice_id: invoice.id,
    api_calls_this_month: 0,
  });
  await db.exec("update profiles set api_calls_this_month=6");
  expect((await request(claim, auth)).body).toEqual({ claimed: true });
  expect(await profile()).toMatchObject({ api_calls_this_month: 6 });
  expect(mocks.notify).not.toHaveBeenCalled();
});
