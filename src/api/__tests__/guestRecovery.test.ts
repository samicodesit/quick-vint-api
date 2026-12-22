import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, afterAll, beforeEach, it, expect, vi } from "vitest";
import guest from "../../../api/stripe/guest-checkout";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  user: vi.fn(),
  intent: vi.fn(),
  customer: vi.fn(),
  subscription: vi.fn(),
  invoice: vi.fn(),
}));
vi.mock("stripe", () => ({
  default: class {
    customers = { retrieve: mocks.customer, list: async () => ({ data: [] }) };
    paymentIntents = { retrieve: mocks.intent };
    subscriptions = {
      retrieve: mocks.subscription,
      list: async () => ({ data: [sub] }),
    };
    invoices = { retrieve: mocks.invoice };
  },
}));
vi.mock("../../../utils/directUser", () => ({ getDirectUser: mocks.user }));
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: { rpc: mocks.rpc },
}));

const db = new PGlite();
const email = "buyer@fixture.invalid",
  owner = randomUUID(),
  device = randomUUID();
const sessionId = "cs_test_abc123",
  request = randomUUID(),
  deviceDigest = "a".repeat(64);
const metadata = { guest_checkout_request: request };
const customer = { id: "cus_new", email, metadata, livemode: false };
const end = Math.floor(Date.now() / 1000) + 86400;
const sub = {
  id: "sub_new",
  customer: customer.id,
  metadata,
  status: "active",
  latest_invoice: "in_latest",
  items: {
    data: [
      { quantity: 1, price: { id: "price_annual" }, current_period_end: end },
    ],
  },
};
const intent = {
  id: "pi_pack",
  customer: customer.id,
  status: "succeeded",
  currency: "eur",
  amount_received: 299,
  latest_charge: { paid: true, amount_refunded: 0, disputed: false },
};
const sql = (name: string) =>
  readFileSync("migrations/" + name + ".sql", "utf8");

beforeAll(async () => {
  vi.stubEnv("LOCAL_GUEST_CHECKOUT_ENABLED", "true");
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("VERCEL_APP_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_local_fixture");
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,
      is_anonymous boolean DEFAULT false,phone text,created_at timestamptz DEFAULT now());
    CREATE TABLE profiles(id uuid PRIMARY KEY,email text,stripe_customer_id text UNIQUE,stripe_subscription_id text UNIQUE,
      account_status text DEFAULT 'active',free_lifetime_generations_used int DEFAULT 0,ai_instructions text,
      subscription_status text default 'free',subscription_tier text default 'free',pack_credits int default 0,
      custom_daily_limit int,custom_monthly_limit int,custom_limit_expires_at timestamptz,paid_access_expires_at timestamptz,
      current_period_end timestamptz,is_legacy_plan boolean,api_calls_this_month int default 0,last_api_call_reset timestamptz);
    CREATE TABLE generation_reservations(user_id uuid,status text);`);
  const grants = sql("2026-06-13_pricing_entitlements");
  await db.exec(
    grants.slice(
      grants.indexOf("CREATE TABLE IF NOT EXISTS credit_ledger"),
      grants.indexOf("ALTER TABLE credit_ledger"),
    ),
  );
  await db.exec(
    grants.slice(
      grants.indexOf("CREATE OR REPLACE FUNCTION grant_credit_pack("),
      grants.indexOf("CREATE OR REPLACE FUNCTION consume_pack_credit("),
    ),
  );
  await db.exec(sql("2026-08-23_paid_invoice_usage_periods"));
  const sellers = sql("2026-12-22_seller_plans");
  await db.exec(
    sellers.slice(
      0,
      sellers.indexOf("CREATE FUNCTION public.snapshot_seller_usage_period"),
    ) + "\nCOMMIT;",
  );
  await db.exec(sql("2026-12-23_guest_checkout"));
  await db.exec(sql("2026-12-24_guest_purchase_recovery"));
}, 30000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await db.close();
});
beforeEach(async () => {
  vi.resetAllMocks();
  await db.exec(
    "TRUNCATE auth.users,profiles,credit_ledger,guest_checkouts,generation_reservations",
  );
  await db.query(
    "INSERT INTO auth.users(id,email,email_confirmed_at,is_anonymous) VALUES($1,$2,now(),false),($3,null,null,true)",
    [owner, email.toUpperCase(), device],
  );
  await db.query(
    "INSERT INTO profiles(id,email,ai_instructions) VALUES($1,$2,'member')",
    [owner, email],
  );
  mocks.rpc.mockImplementation(async (name, args) => {
    if (name === "recover_guest_purchase")
      return (
        await db.query("SELECT recover_guest_purchase($1,$2,$3) AS data", [
          args.p_owner,
          args.p_session,
          args.p_verified ? JSON.stringify(args.p_verified) : null,
        ])
      ).rows[0];
    expect(name).toBe("guest_checkout_step");
    return (
      await db.query("SELECT guest_checkout_step($1,$2) AS data", [
        args.p_action,
        JSON.stringify(args.p_input),
      ])
    ).rows[0];
  });
  mocks.user.mockResolvedValue({
    data: { user: { id: owner, email, email_confirmed_at: "2026-01-01" } },
  });
  mocks.customer.mockResolvedValue(customer);
  mocks.intent.mockResolvedValue(intent);
  mocks.subscription.mockResolvedValue(sub);
  mocks.invoice.mockResolvedValue({
    id: sub.latest_invoice,
    customer: customer.id,
    subscription: sub.id,
    status: "paid",
    amount_paid: 2999,
    billing_reason: "subscription_create",
    lines: {
      data: [{ type: "subscription", period: { start: end - 3000000, end } }],
    },
  });
});

const deviceClaim = {
  owner: device,
  session: sessionId,
  deviceDigest,
  revision: 0,
  invoice: sub.latest_invoice,
  periodEnd: new Date(end * 1000).toISOString(),
};
async function purchase(plan = false) {
  await db.query(
    `INSERT INTO guest_checkouts(request_id,product,billing_interval,price_id,amount,credits,session_id,
    checkout_email,device_digest,customer_id,payment_id,paid_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now()-interval '1 minute')`,
    [
      request,
      plan ? "starter" : "credits_10",
      plan ? "annual" : "once",
      plan ? "price_annual" : "price_pack",
      plan ? 2999 : 299,
      plan ? 30 : 10,
      sessionId,
      email,
      deviceDigest,
      customer.id,
      plan ? sub.id : intent.id,
    ],
  );
  expect(
    await mocks.rpc("guest_checkout_step", {
      p_action: "claim",
      p_input: deviceClaim,
    }),
  ).toEqual({ data: { claimed: true } });
  await db.query("UPDATE profiles SET ai_instructions='device' WHERE id=$1", [
    device,
  ]);
}
async function claim(session?: string) {
  const res = {
    code: 200,
    body: undefined as unknown,
    setHeader() {},
    getHeader() {},
    status(code: number) {
      this.code = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  await guest(
    {
      method: "POST",
      headers: {
        origin: "chrome-extension://mommklhpammnlojjobejddmidmdcalcl",
        "content-type": "application/json",
        authorization: "Bearer verified",
      },
      body: { action: "claim", ...(session ? { sessionId: session } : {}) },
    } as never,
    res as never,
  );
  return { code: res.code, body: res.body };
}
const profile = async (id: string) =>
  (
    await db.query<{ seller_reset_at: Date | null }>(
      "SELECT * FROM profiles WHERE id=$1",
      [id],
    )
  ).rows[0];
const success = { code: 200, body: { claimed: true } };
const unavailable = { code: 409, body: { code: "payment_unavailable" } };

it("recovers only unspent credits on another device and prevents replay in either direction", async () => {
  await purchase();
  await db.query("UPDATE profiles SET pack_credits=7 WHERE id=$1", [device]);
  await db.query(
    "INSERT INTO credit_ledger(user_id,type,delta,balance_after) VALUES($1,'consume',-3,7)",
    [device],
  );
  await db.query(
    "UPDATE profiles SET pack_credits=2,subscription_status='active',stripe_customer_id='cus_member' WHERE id=$1",
    [owner],
  );
  expect(await claim()).toEqual(success);
  expect(await claim(sessionId)).toEqual(success);
  expect(await claim()).toEqual(success);
  expect(mocks.intent).toHaveBeenCalledTimes(1);
  expect(await profile(owner)).toMatchObject({
    pack_credits: 9,
    stripe_customer_id: "cus_member",
    ai_instructions: "member",
  });
  expect(await profile(device)).toMatchObject({
    pack_credits: 0,
    free_lifetime_generations_used: 1,
    paid_access_expires_at: expect.any(Date),
  });
  expect(
    (await db.query("SELECT claimed_by,device_owner FROM guest_checkouts"))
      .rows,
  ).toEqual([{ claimed_by: owner, device_owner: device }]);
  expect(
    (
      await db.query(
        "SELECT delta FROM credit_ledger WHERE type='adjustment' ORDER BY delta",
      )
    ).rows,
  ).toEqual([{ delta: -7 }, { delta: 7 }]);
  expect(
    await mocks.rpc("guest_checkout_step", {
      p_action: "claim",
      p_input: deviceClaim,
    }),
  ).toEqual({ data: { code: "device_mismatch" } });
});
async function openRepeat(plan: boolean) {
  await purchase();
  await db.query("update profiles set pack_credits=0 where id=$1", [device]);
  await db.query(
    "insert into credit_ledger(user_id,type,delta,balance_after) values($1,'consume',-10,0)",
    [device],
  );
  const next = "cs_test_repeat";
  const nextRequest = randomUUID();
  const nextCustomer = {
    id: "cus_repeat",
    email,
    metadata: { guest_checkout_request: nextRequest },
  };
  const receipt = {
    owner: device,
    deviceDigest,
    request: nextRequest,
    previousSession: sessionId,
    email,
    product: plan ? "starter" : "credits_30",
    price: plan ? "price_annual" : "price_large",
    amount: plan ? 2999 : 699,
    interval: plan ? "annual" : "once",
    credits: 30,
  };
  const step = async (action: string, input: Record<string, unknown>) =>
    (
      await mocks.rpc("guest_checkout_step", {
        p_action: action,
        p_input: input,
      })
    ).data;
  expect(await step("start", receipt)).toMatchObject({
    previous_session_id: sessionId,
    wallet_session_id: sessionId,
  });
  const bind = { request: nextRequest, customer: nextCustomer.id, email };
  expect(await step("customer", bind)).toEqual({ bound: true });
  expect(
    await step("bind", {
      ...bind,
      session: next,
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    }),
  ).toEqual({ bound: true });
  const pay = async () => {
    mocks.customer.mockImplementation(async (id: string) =>
      id === customer.id ? customer : nextCustomer,
    );
    if (plan) {
      mocks.subscription.mockResolvedValue({
        ...sub,
        metadata: nextCustomer.metadata,
        customer: nextCustomer.id,
      });
      mocks.invoice.mockResolvedValue({
        ...(await mocks.invoice()),
        customer: nextCustomer.id,
      });
    } else {
      mocks.intent.mockImplementation(async (id: string) =>
        id === intent.id
          ? intent
          : {
              ...intent,
              id: "pi_repeat",
              amount_received: 699,
              customer: nextCustomer.id,
            },
      );
    }
    return step("paid", {
      ...bind,
      price: receipt.price,
      amount: receipt.amount,
      session: next,
      payment: plan ? sub.id : "pi_repeat",
    });
  };
  return { next, receipt, nextCustomer, step, pay };
}

it("keeps a spent device active until the repeat payment webhook, including when a verified lookup raced the new order", async () => {
  const { next, step, pay } = await openRepeat(false);
  expect(await claim()).toEqual({ code: 200, body: { claimed: false } });
  expect(await claim(sessionId)).toEqual({
    code: 409,
    body: { code: "payment_pending" },
  });
  // The verifier may already have read the first receipt before topup start.
  const stale = await mocks.rpc("recover_guest_purchase", {
    p_owner: owner,
    p_session: sessionId,
    p_verified: { request, customer: customer.id, payment: intent.id },
  });
  expect(stale.data).toEqual({ code: "payment_pending" });
  expect(await profile(device)).toMatchObject({
    paid_access_expires_at: null,
    pack_credits: 0,
  });
  expect(await step("claim", deviceClaim)).toEqual({ claimed: true });
  expect(await pay()).toEqual({ paid: true });
  expect(await step("claim", { ...deviceClaim, session: next })).toEqual({
    claimed: true,
  });
  expect(await profile(device)).toMatchObject({
    paid_access_expires_at: null,
    pack_credits: 30,
  });
  expect(await profile(owner)).toMatchObject({ pack_credits: 0 });
});

it.each(["pack", "plan"])(
  "recovers a paid repeat %s after the paying device disappears before claim",
  async (kind) => {
    const plan = kind === "plan";
    const { next, step, pay, nextCustomer } = await openRepeat(plan);
    expect(await claim()).toEqual({ code: 200, body: { claimed: false } });
    expect(await pay()).toEqual({ paid: true });
    expect(await claim()).toEqual(success);
    expect(await claim(next)).toEqual(success);
    expect(await claim()).toEqual(success);
    expect(await profile(owner)).toMatchObject(
      plan
        ? {
            subscription_status: "active",
            subscription_tier: "starter",
            stripe_customer_id: nextCustomer.id,
            pack_credits: 0,
          }
        : { pack_credits: 30 },
    );
    expect(await profile(device)).toMatchObject({
      paid_access_expires_at: expect.any(Date),
      pack_credits: 0,
    });
    expect(await step("claim", { ...deviceClaim, session: next })).toEqual({
      code: "device_mismatch",
    });
  },
);

it.each(["pack", "plan"])(
  "recovers a repeat %s via the original session, without replaying spent credits",
  async (kind) => {
    const plan = kind === "plan";
    const { next, receipt, nextCustomer, step, pay } = await openRepeat(plan);
    expect(await pay()).toEqual({ paid: true });
    expect(await step("claim", { ...deviceClaim, session: next })).toEqual({
      claimed: true,
    });
    if (!plan) {
      await db.query("update profiles set pack_credits=23 where id=$1", [
        device,
      ]);
      await db.query(
        "insert into credit_ledger(user_id,type,delta,balance_after) values($1,'consume',-7,23)",
        [device],
      );
    }
    await db.query(
      "insert into generation_reservations(user_id,status) values($1,'pending')",
      [device],
    );
    expect((await claim(next)).body).toEqual({ code: "payment_pending" });
    await db.exec("update generation_reservations set status='committed'");
    expect(await claim(sessionId)).toEqual(success);
    expect(await claim(next)).toEqual(success);
    expect(await claim()).toEqual(success);
    expect(await profile(owner)).toMatchObject(
      plan
        ? {
            subscription_status: "active",
            subscription_tier: "starter",
            stripe_customer_id: nextCustomer.id,
            pack_credits: 0,
          }
        : { pack_credits: 23, stripe_customer_id: null },
    );
    expect(await profile(device)).toMatchObject({
      pack_credits: 0,
      subscription_status: "free",
      paid_access_expires_at: expect.any(Date),
    });
    expect(
      (await db.query("select claimed_by from guest_checkouts")).rows,
    ).toEqual([{ claimed_by: owner }, { claimed_by: owner }]);
    expect(await step("claim", { ...deviceClaim, session: next })).toEqual({
      code: "device_mismatch",
    });
    expect(await step("claim", deviceClaim)).toEqual({
      code: "device_mismatch",
    });
    expect(
      (
        await step("start", {
          ...receipt,
          request: randomUUID(),
          previousSession: next,
        })
      ).code,
    ).toBe("device_mismatch");
  },
);

it("settles only once when two browsers verify the same pending receipt", async () => {
  await purchase();
  // Both discoveries finish before either RPC commits the transfer.
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  mocks.intent
    .mockImplementationOnce(async () => {
      await ready;
      return intent;
    })
    .mockImplementationOnce(async () => {
      release();
      return intent;
    });
  expect(await Promise.all([claim(), claim(sessionId)])).toEqual([
    success,
    success,
  ]);
  expect(await profile(owner)).toMatchObject({ pack_credits: 10 });
  expect(await profile(device)).toMatchObject({ pack_credits: 0 });
});
it("moves the subscription, existing usage and refill date without replaying an invoice reset", async () => {
  await purchase(true);
  await db.query("UPDATE profiles SET api_calls_this_month=8 WHERE id=$1", [
    device,
  ]);
  const original = await profile(device);
  expect(await claim(sessionId)).toEqual(success);
  expect(await claim()).toEqual(success);
  await db.query("SELECT reset_monthly_usage_for_paid_invoice($1,$2,$3,$4)", [
    owner,
    sub.id,
    sub.latest_invoice,
    deviceClaim.periodEnd,
  ]);
  expect(await profile(owner)).toMatchObject({
    subscription_tier: "starter",
    stripe_subscription_id: sub.id,
    stripe_customer_id: customer.id,
    api_calls_this_month: 8,
    last_usage_reset_invoice_id: sub.latest_invoice,
    seller_reset_at: original.seller_reset_at,
    ai_instructions: "member",
  });
  expect(await profile(device)).toMatchObject({
    subscription_status: "free",
    stripe_customer_id: null,
    stripe_subscription_id: null,
  });
});
it("does not replace another subscription or move a pending generation", async () => {
  await purchase(true);
  await db.query(
    "UPDATE profiles SET subscription_status='active' WHERE id=$1",
    [owner],
  );
  expect(await claim()).toEqual({
    code: 409,
    body: { code: "subscription_conflict" },
  });
  await db.query("UPDATE profiles SET subscription_status='free' WHERE id=$1", [
    owner,
  ]);
  await db.query("INSERT INTO generation_reservations VALUES($1,'pending')", [
    device,
  ]);
  expect(await claim()).toEqual({
    code: 409,
    body: { code: "payment_pending" },
  });
  expect(await profile(device)).toMatchObject({
    stripe_subscription_id: sub.id,
  });
  await db.exec("UPDATE generation_reservations SET status='completed'");
  expect(await claim()).toEqual(success);
});
it("rejects refunded packs, reassigned customers and deposits unrelated to the checkout", async () => {
  await purchase();
  mocks.intent.mockResolvedValueOnce({
    ...intent,
    latest_charge: { ...intent.latest_charge, amount_refunded: 299 },
  });
  expect(await claim(sessionId)).toEqual(unavailable);
  mocks.customer.mockResolvedValueOnce({
    ...customer,
    email: "other@fixture.invalid",
  });
  expect(await claim(sessionId)).toEqual(unavailable);
  await db.query(
    "INSERT INTO credit_ledger(user_id,type,delta) VALUES($1,'adjustment',1),($1,'consume',-1)",
    [device],
  );
  expect(await claim(sessionId)).toEqual(unavailable);
  expect(await profile(owner)).toMatchObject({ pack_credits: 0 });
});
it("an ended plan does not block automatic recovery of a separate purchase", async () => {
  await purchase();
  const past = randomUUID();
  await db.query(
    `INSERT INTO guest_checkouts(request_id,product,billing_interval,price_id,amount,credits,session_id,
      checkout_email,device_digest,customer_id,payment_id,paid_at,claimed_at,device_owner,claimed_by)
      VALUES($1,'starter','annual','price_annual',2999,30,'cs_test_past',$2,$3,'cus_past','sub_past',
        now()-interval '2 years',now()-interval '2 years', $4, $4)`,
    [past, email, deviceDigest, randomUUID()],
  );
  mocks.customer.mockResolvedValueOnce({
    ...customer,
    id: "cus_past",
    metadata: { guest_checkout_request: past },
  });
  mocks.subscription.mockResolvedValueOnce({
    ...sub,
    id: "sub_past",
    status: "canceled",
  });
  expect(await claim()).toEqual(success);
  expect(mocks.subscription).toHaveBeenCalledWith("sub_past");
  expect(await profile(owner)).toMatchObject({
    pack_credits: 10,
    subscription_status: "free",
  });
});
it("refuses canceled subscriptions and invoices that changed since verification", async () => {
  await purchase(true);
  mocks.subscription.mockResolvedValueOnce({ ...sub, status: "canceled" });
  expect(await claim(sessionId)).toEqual(unavailable);
  await db.query(
    "UPDATE profiles SET last_usage_reset_invoice_id='in_newer' WHERE id=$1",
    [device],
  );
  expect(await claim(sessionId)).toEqual(unavailable);
  expect(await profile(device)).toMatchObject({
    stripe_subscription_id: sub.id,
  });
});
it("requires verified matching Auth ownership and a still anonymous source at transfer time", async () => {
  await purchase();
  await db.query("UPDATE auth.users SET email_confirmed_at=null WHERE id=$1", [
    owner,
  ]);
  expect(await claim()).toEqual({
    code: 403,
    body: { code: "email_mismatch" },
  });
  await db.query(
    "UPDATE auth.users SET email_confirmed_at=now(),email='other@fixture.invalid' WHERE id=$1",
    [owner],
  );
  expect(await claim()).toEqual({ code: 200, body: { claimed: false } });
  expect(mocks.customer).not.toHaveBeenCalled();
  await db.query("UPDATE auth.users SET email=$2 WHERE id=$1", [owner, email]);
  mocks.intent.mockImplementationOnce(async () => {
    await db.query(
      "UPDATE auth.users SET email='linked@fixture.invalid',is_anonymous=false,email_confirmed_at=now() WHERE id=$1",
      [device],
    );
    return intent;
  });
  expect(await claim(sessionId)).toEqual({
    code: 403,
    body: { code: "email_mismatch" },
  });
  expect(await profile(device)).toMatchObject({ pack_credits: 10 });
});
it("only permits the loopback pilot and service role", async () => {
  expect(
    (
      await db.query(
        "SELECT rolname,has_function_privilege(rolname,'recover_guest_purchase(uuid,text,jsonb)','execute') AS allowed FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') ORDER BY rolname",
      )
    ).rows,
  ).toEqual([
    { rolname: "anon", allowed: false },
    { rolname: "authenticated", allowed: false },
    { rolname: "service_role", allowed: true },
  ]);
  vi.stubEnv("VERCEL_APP_SUPABASE_URL", "https://fixture.invalid");
  try {
    expect((await claim()).code).toBe(404);
    expect(mocks.rpc).not.toHaveBeenCalled();
  } finally {
    vi.stubEnv("VERCEL_APP_SUPABASE_URL", "http://127.0.0.1:54321");
  }
});
