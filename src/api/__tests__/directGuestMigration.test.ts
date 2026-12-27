import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import plans from "../../data/sellerPlans.json";

const db = new PGlite();
const sql = (name: string) =>
  readFileSync("migrations/" + name + ".sql", "utf8");
const migration = sql("20261223145100_direct_guest_checkout");
const owner = randomUUID(),
  device = randomUUID(),
  email = "buyer@fixture.invalid";
const start = {
  request: randomUUID(),
  deviceDigest: "a".repeat(64),
  product: "credits_10",
  interval: "once",
  credits: 10,
  amount: 299,
  price: "price_small",
  source: "web_guest",
  express: false,
};
const annual = {
  ...start,
  product: "starter",
  interval: "annual",
  credits: 30,
  amount: 2999,
  price: "price_year",
  source: "extension_guest",
  express: true,
};
const bind = {
  request: start.request,
  session: "cs_live_first",
  expiresAt: new Date(Date.now() + 3600000).toISOString(),
};
const receipt = {
  request: start.request,
  session: bind.session,
  email,
  customer: "cus_first",
  payment: "pi_first",
  amount: start.amount,
  price: start.price,
};
const planReceipt = {
  ...receipt,
  payment: "sub_first",
  amount: annual.amount,
  price: annual.price,
};
const claim = {
  owner: device,
  deviceDigest: start.deviceDigest,
  session: bind.session,
  revision: 0,
};
const period = {
  invoice: "in_paid",
  periodEnd: new Date(Date.now() + 31449600000).toISOString(),
};

async function value(sql: string, params: unknown[] = []) {
  return (
    await db.query<{ v: unknown }>("select (select " + sql + ") as v", params)
  ).rows[0].v;
}
const direct = (action: string, input: object) =>
  value("direct_guest_step($1,$2)", [action, JSON.stringify(input)]);
const legacy = (action: string, input: object) =>
  value("guest_checkout_step($1,$2)", [action, JSON.stringify(input)]);
const held = () =>
  value("has_direct_guest_subscription($1)", [email.toUpperCase()]);
const release = (digest = start.deviceDigest) =>
  value("release_web_checkout($1,$2,$3)", [bind.session, bind.request, digest]);
const recover = (verified: object | null) =>
  value("recover_guest_purchase($1,$2,$3)", [
    owner,
    bind.session,
    verified ? JSON.stringify(verified) : null,
  ]);
const admit = () =>
  db.query(
    "insert into auth.users(id,is_anonymous,raw_user_meta_data) values($1,true,$2)",
    [device, JSON.stringify({ pack_proof: start.deviceDigest })],
  );
async function open(plan = start) {
  expect(await direct("start", plan)).toMatchObject({
    request_id: plan.request,
  });
  expect(await direct("bind", bind)).toEqual({ bound: true });
}

beforeAll(async () => {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb,
      is_anonymous boolean DEFAULT false,phone text,created_at timestamptz DEFAULT now());
    CREATE TABLE profiles(id uuid PRIMARY KEY,email text,stripe_customer_id text UNIQUE,stripe_subscription_id text UNIQUE,
      account_status text DEFAULT 'active',free_lifetime_generations_used int DEFAULT 0,
      subscription_status text default 'free',subscription_tier text default 'free',pack_credits int default 0,
      custom_daily_limit int,custom_monthly_limit int,custom_limit_expires_at timestamptz,paid_access_expires_at timestamptz,
      current_period_end timestamptz,is_legacy_plan boolean,api_calls_this_month int default 0,last_api_call_reset timestamptz);
    CREATE TABLE generation_reservations(user_id uuid,status text);
    ALTER TABLE profiles ADD COLUMN created_at timestamptz DEFAULT now();
    CREATE TABLE free_trial_ip_usage(ip_key text PRIMARY KEY, used int, expires_at timestamptz DEFAULT now()+interval '2 years');
    CREATE FUNCTION claim_generation_offer(uuid,uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION dismiss_generation_offer(uuid,uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';`);
  await db.exec(sql("2026-12-21_guest_first_draft"));
  await db.exec(
    sql("2026-07-22_billing_events").replace(
      "CREATE EXTENSION IF NOT EXISTS pgcrypto;",
      "",
    ),
  );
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
  await db.exec(sql("20261223142121_release_web_checkout"));
  // Verify the exact migration against the sandbox first, then roll it
  // back so that the rest exercise the production constraints.
  await db.exec(migration.replace(/COMMIT;\s*$/, ""));
  await direct("start", annual);
  expect(await direct("bind", bind)).toHaveProperty("code");
  expect(await direct("bind", { ...bind, session: "cs_test_session" })).toEqual(
    { bound: true },
  );
  await db.exec("rollback");
  await db.exec(sql("2026-12-25_live_guest_packs"));
  await db.exec(migration);
  await db.exec(sql("20261227122549_guest_draft_conversions"));
}, 30000);

afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.exec(
    "TRUNCATE auth.users,profiles,credit_ledger,guest_checkouts,generation_reservations,guest_draft_conversions,guest_draft_orders,first_draft_attempts,free_trial_ip_usage,billing_events",
  );
  await db.query(
    "insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",
    [owner, email.toUpperCase()],
  );
  await db.query("insert into profiles(id,email) values($1,$2)", [
    owner,
    email,
  ]);
});

it("keeps all mutations service-only, never exposes internal functions or the legacy bypass", async () => {
  for (const name of [
    "direct_guest_step(text,jsonb)",
    "direct_guest_step_core(text,jsonb)",
    "first_draft_step(text,uuid,text,integer,uuid)",
    "first_draft_step_core(text,uuid,text,integer,uuid)",
    "first_draft_conversion_stats()",
    "guest_checkout_step(text,jsonb)",
    "has_direct_guest_subscription(text)",
    "release_web_checkout(text,uuid,text)",
    "recover_guest_purchase(uuid,text,jsonb)",
    "guest_checkout_core(text,jsonb)",
    "direct_guest_conflict(text,boolean)",
  ]) {
    for (const role of ["authenticated", "anon", "service_role"]) {
      expect(
        await value("has_function_privilege($1,$2,'execute')", [role, name]),
      ).toBe(
        role === "service_role" &&
          !name.includes("_core(") &&
          !name.startsWith("direct_guest_conflict"),
      );
    }
  }
  await db.exec("set role service_role");
  try {
    await open();
  } finally {
    await db.exec("reset role");
  }
});

it("enforces catalog pairs, mode and direct-only live subscriptions", async () => {
  for (const [interval, list] of Object.entries(plans)) {
    for (const [product, credits, amount] of list) {
      const input = {
        ...start,
        request: randomUUID(),
        product,
        credits,
        amount,
        interval,
      };
      expect(
        await direct("start", { ...input, credits: Number(credits) + 1 }),
      ).toHaveProperty("code");
      expect(
        await direct("start", { ...input, amount: Number(amount) + 1 }),
      ).toHaveProperty("code");
      expect(await direct("start", input)).toMatchObject({
        product,
        credits,
        amount,
        billing_interval: interval,
      });
    }
  }
  await expect(legacy("start", { ...annual, email })).rejects.toThrow(
    /guest_live_pack/,
  );
  expect(await direct("start", { ...start, source: "other" })).toHaveProperty(
    "code",
  );
  expect(await direct("start", { ...start, express: "false" })).toHaveProperty(
    "code",
  );
  await direct("start", start);
  expect(
    await direct("bind", { ...bind, session: "cs_test_first" }),
  ).toHaveProperty("code");
});

it("binds one immutable attempt and cannot grant or associate an email before settlement", async () => {
  const row = await direct("start", {
    ...start,
    email,
    customer: receipt.customer,
  });
  expect(row).toMatchObject({
    request_id: start.request,
    checkout_email: null,
    reserved_email: null,
    customer_id: null,
    paid_at: null,
    direct_source: "web_guest",
    express: false,
  });
  expect(await direct("start", start)).toEqual(row);
  expect(await direct("customer", receipt)).toHaveProperty("code");
  for (const change of [
    { source: "extension_guest" },
    { express: true },
    { deviceDigest: "b".repeat(64) },
    annual,
    { price: "price_other" },
  ]) {
    expect(await direct("start", { ...start, ...change })).toHaveProperty(
      "code",
    );
  }
  expect(await direct("paid", receipt)).toHaveProperty("code");
  await open();
  expect(await direct("bind", bind)).toEqual({ bound: true });
  expect(
    await direct("bind", { ...bind, session: "cs_live_other" }),
  ).toHaveProperty("code");
  expect(await direct("start", start)).toMatchObject({
    session_id: bind.session,
  });
  expect(await legacy("claim", claim)).toEqual({ code: "payment_pending" });
  expect(await legacy("recover", { owner })).toEqual({ pending: [] });
  await expect(admit()).rejects.toThrow("Paid pack required");
  for (const action of ["check", "start", "customer", "bind", "paid"]) {
    expect(
      await legacy(action, { ...start, ...bind, ...receipt }),
    ).toHaveProperty("code");
  }
  for (const change of [
    { email: "invalid" },
    { price: "price_bad" },
    { amount: 699 },
    { payment: "sub_wrong" },
    { customer: null },
    { session: "cs_live_other" },
  ]) {
    expect(await direct("paid", { ...receipt, ...change })).toHaveProperty(
      "code",
    );
  }
  expect(await legacy("state", bind)).toMatchObject({
    checkout_email: null,
    customer_id: null,
    paid_at: null,
  });
  expect(
    await direct("paid", {
      ...receipt,
      email: " " + email.toUpperCase() + " ",
    }),
  ).toEqual({ paid: true });
  expect(await direct("paid", receipt)).toEqual({ paid: true });
  for (const change of [
    { email: "other@fixture.invalid" },
    { payment: "pi_other" },
    { customer: "cus_other" },
  ]) {
    expect(await direct("paid", { ...receipt, ...change })).toHaveProperty(
      "code",
    );
  }
  expect(await direct("start", start)).toHaveProperty("code");
  expect(await release()).toBe(false);
  expect(await legacy("recover", { owner })).toMatchObject({
    pending: [{ checkout_email: email, customer_id: receipt.customer }],
  });
});

it("allows multiple paid packs per address while protecting existing requests and payment IDs", async () => {
  const existing = { ...start, request: randomUUID(), email };
  expect(await legacy("start", existing)).toMatchObject({
    checkout_email: email,
  });
  expect(await direct("start", existing)).toHaveProperty("code");
  expect(
    await direct("bind", { ...bind, request: existing.request }),
  ).toHaveProperty("code");
  await open();
  expect(await direct("paid", receipt)).toEqual({ paid: true });
  const request = randomUUID(),
    session = "cs_live_second";
  await direct("start", { ...start, request });
  expect(await direct("bind", { ...bind, request })).toHaveProperty("code");
  expect(await direct("bind", { ...bind, request, session })).toEqual({
    bound: true,
  });
  expect(
    await direct("paid", {
      ...receipt,
      request,
      session,
      customer: "cus_other",
    }),
  ).toHaveProperty("code");
  expect(
    await direct("paid", { ...receipt, request, session, payment: "pi_other" }),
  ).toHaveProperty("code");
  expect(
    await direct("paid", {
      ...receipt,
      request,
      session,
      payment: "pi_other",
      customer: "cus_other",
    }),
  ).toEqual({ paid: true });
  for (const id of [bind.session, session, session]) {
    expect(await legacy("claim", { owner, session: id, revision: 0 })).toEqual({
      claimed: true,
    });
  }
  expect(await value("pack_credits from profiles where id=$1", [owner])).toBe(
    20,
  );
});

it("keeps direct pack, anonymous claim and legacy repeat purchase on one wallet", async () => {
  await open();
  await direct("paid", receipt);
  await admit();
  expect(
    await legacy("claim", { ...claim, deviceDigest: "b".repeat(64) }),
  ).toHaveProperty("code");
  expect(await legacy("claim", claim)).toEqual({ claimed: true });
  await db.query("update profiles set pack_credits=0 where id=$1", [device]);
  await db.query(
    "insert into credit_ledger(user_id,type,delta,balance_after) values($1,'consume',-10,0)",
    [device],
  );
  const repeat = {
    ...start,
    request: randomUUID(),
    previousSession: bind.session,
    email,
    owner: device,
  };
  expect(await legacy("check", repeat)).toMatchObject({ checked: true });
  expect(await legacy("start", repeat)).toMatchObject({
    wallet_session_id: bind.session,
    direct_source: null,
  });
  const second = {
    ...receipt,
    request: repeat.request,
    payment: "pi_repeat",
    customer: "cus_repeat",
    session: "cs_live_repeat",
  };
  expect(await legacy("customer", second)).toEqual({ bound: true });
  expect(
    await legacy("bind", { ...second, expiresAt: bind.expiresAt }),
  ).toEqual({ bound: true });
  expect(await legacy("paid", second)).toEqual({ paid: true });
  expect(await legacy("claim", { ...claim, session: second.session })).toEqual({
    claimed: true,
  });
  expect(await value("pack_credits from profiles where id=$1", [device])).toBe(
    10,
  );
});

it("protects the subscription through settlement, revision, anonymous usage and verified transfer", async () => {
  await open(annual);
  expect(await held()).toBe(false);
  expect(
    await legacy("observe", {
      request: start.request,
      subscription: planReceipt.payment,
    }),
  ).toEqual({ pending: true });
  expect(await direct("paid", planReceipt)).toEqual({ paid: true });
  expect(await held()).toBe(true);
  const request = randomUUID(),
    session = "cs_live_second";
  await direct("start", { ...annual, request });
  await direct("bind", { ...bind, request, session });
  expect(
    await direct("paid", {
      ...planReceipt,
      request,
      session,
      payment: "sub_other",
      customer: "cus_other",
    }),
  ).toEqual({ code: "subscription_conflict" });
  await admit();
  expect(await legacy("claim", { ...claim, ...period })).toEqual({
    code: "payment_pending",
  });
  expect(await legacy("claim", { ...claim, ...period, revision: 1 })).toEqual({
    claimed: true,
  });
  expect(await held()).toBe(true);
  await db.query("update profiles set api_calls_this_month=7 where id=$1", [
    device,
  ]);
  expect(await recover(null)).toMatchObject({
    pending: [
      {
        direct_source: annual.source,
        express: true,
        product: annual.product,
        credits: annual.credits,
      },
    ],
  });
  expect(await recover({ ...planReceipt, ...period })).toEqual({
    claimed: true,
  });
  expect(await held()).toBe(false);
  expect(
    await value("to_jsonb(p) from profiles p where id=$1", [owner]),
  ).toMatchObject({
    api_calls_this_month: 7,
    seller_interval: "annual",
    last_usage_reset_invoice_id: period.invoice,
    seller_reset_at: expect.any(String),
    stripe_customer_id: receipt.customer,
    stripe_subscription_id: planReceipt.payment,
  });
  expect(
    await legacy("observe", {
      request: start.request,
      subscription: planReceipt.payment,
    }),
  ).toEqual({ pending: false });
  expect(await direct("paid", planReceipt)).toEqual({ paid: true });
});

const stats = () => value("first_draft_conversion_stats()");
async function completeGuestDraft() {
  const id = randomUUID();
  await db.query(
    "insert into first_draft_attempts(receipt,ip_key,state) values ($1,$2,'pending')",
    [id, createHash("sha256").update(randomUUID()).digest("hex")],
  );
  expect(await value("first_draft_step('complete',$1)", [id])).toBe(true);
  return { id, draftDigest: createHash("sha256").update(id).digest("hex") };
}

it("attributes only settled checkouts, preserving the original receipt across retries and cleanup", async () => {
  expect(await stats()).toEqual({
    since: null,
    completed: 0,
    paid: 0,
    checkouts: 0,
  });
  const first = await completeGuestDraft();
  const second = await completeGuestDraft();
  expect(await value("first_draft_step('complete',$1)", [first.id])).toBe(
    false,
  );
  await direct("start", { ...start, draftDigest: first.draftDigest });
  await direct("start", { ...start, draftDigest: second.draftDigest });
  expect(await value("digest from guest_draft_orders")).toBe(first.draftDigest);
  expect(await stats()).toMatchObject({ completed: 2, paid: 0, checkouts: 0 });
  await direct("bind", bind);
  expect(await stats()).toMatchObject({ completed: 2, paid: 0, checkouts: 1 });
  await db.exec("delete from first_draft_attempts");
  expect(await direct("paid", receipt)).toEqual({ paid: true });
  expect(await direct("paid", receipt)).toEqual({ paid: true });
  expect(await stats()).toEqual({
    since: expect.any(String),
    completed: 2,
    paid: 1,
    checkouts: 1,
  });
  const duplicate = {
    ...start,
    request: randomUUID(),
    draftDigest: first.draftDigest,
  };
  await direct("start", duplicate);
  const retry = {
    ...bind,
    request: duplicate.request,
    session: "cs_live_second",
  };
  await direct("bind", retry);
  await direct("paid", {
    ...receipt,
    ...retry,
    payment: "pi_again",
    customer: "cus_again",
  });
  expect(await stats()).toMatchObject({ completed: 2, paid: 1, checkouts: 1 });
});

it("requires a real draft claim on the paying device for legacy clients without a receipt at checkout", async () => {
  const { id, draftDigest } = await completeGuestDraft();
  await open();
  await direct("start", { ...start, draftDigest });
  await direct("paid", receipt);
  await admit();
  expect(await legacy("claim", claim)).toEqual({ claimed: true });
  expect(await stats()).toMatchObject({ completed: 1, paid: 0, checkouts: 0 });
  expect(
    await value("first_draft_step('claim',$1,null,null,$2)", [id, device]),
  ).toBe(true);
  expect(await stats()).toMatchObject({ completed: 1, paid: 1 });
  const later = await completeGuestDraft();
  expect(
    await value("first_draft_step('claim',$1,null,null,$2)", [
      later.id,
      device,
    ]),
  ).toBe(true);
  expect(await stats()).toMatchObject({ completed: 2, paid: 1 });
});

it("counts a direct subscription once through device activation and verified account transfer", async () => {
  const { draftDigest } = await completeGuestDraft();
  await direct("start", { ...annual, draftDigest });
  await direct("bind", bind);
  await direct("paid", planReceipt);
  await admit();
  expect(await legacy("claim", { ...claim, ...period })).toEqual({
    claimed: true,
  });
  expect(await stats()).toMatchObject({ completed: 1, paid: 1 });
  expect(await recover({ ...planReceipt, ...period })).toEqual({
    claimed: true,
  });
  expect(await stats()).toMatchObject({ completed: 1, paid: 1 });
});

it.each(["pack", "subscription"])(
  "tracks a %s bought after claiming a guest draft at sign-in",
  async (product) => {
    const { id } = await completeGuestDraft();
    expect(
      await value("first_draft_step('claim',$1,null,null,$2)", [id, owner]),
    ).toBe(true);
    expect(
      await value("first_draft_step('claim',$1,null,null,$2)", [id, device]),
    ).toBe(false);
    await db.query(
      "insert into credit_ledger(user_id,type,delta,stripe_session_id,created_at) values ($1,'purchase',10,'cs_live_old',now()-interval '1 day'),($1,'purchase',10,'cs_test_skip',now())",
      [owner],
    );
    expect(await stats()).toMatchObject({ completed: 1, paid: 0 });
    if (product === "pack")
      await db.query(
        "insert into credit_ledger(user_id,type,delta,stripe_session_id) values ($1,'purchase',10,'cs_live_new')",
        [owner],
      );
    else {
      await db.query(
        "update profiles set stripe_customer_id='cus_member' where id=$1",
        [owner],
      );
      const invoice = (reason: string) =>
        db.query(
          `insert into billing_events(source,event_type,stripe_event_created_at,stripe_customer_id,stripe_subscription_id,status,billing_reason,raw_event)
      values('stripe_webhook','invoice.payment_succeeded',now(),'cus_member','sub_member','paid',$1,'{"livemode":true,"amount_paid":1199}')`,
          [reason],
        );
      await invoice("subscription_cycle");
      expect(await stats()).toMatchObject({ paid: 0 });
      await invoice("subscription_create");
    }
    expect(await stats()).toMatchObject({ completed: 1, paid: 1 });
    const later = await completeGuestDraft();
    expect(
      await value("first_draft_step('claim',$1,null,null,$2)", [
        later.id,
        owner,
      ]),
    ).toBe(true);
    expect(await stats()).toMatchObject({ completed: 2, paid: 1 });
  },
);

const reserved = { ...annual, email };
const customer = { request: start.request, email, customer: receipt.customer };
const other = {
  ...reserved,
  request: randomUUID(),
  deviceDigest: "d".repeat(64),
};
it("reserves one normalized subscription across devices without treating an unverified email as ownership", async () => {
  expect(await direct("start", { ...reserved, email: "bad" })).toHaveProperty(
    "code",
  );
  expect(
    await direct("start", {
      ...reserved,
      email: " " + email.toUpperCase() + " ",
    }),
  ).toMatchObject({
    reserved_email: email,
    checkout_email: null,
    customer_id: null,
  });
  expect(await direct("start", other)).toEqual({ code: "purchase_exists" });
  expect(await direct("start", annual)).toHaveProperty("code");
  expect(await direct("bind", bind)).toHaveProperty("code");
  expect(
    await direct("customer", { ...customer, email: "other@fixture.invalid" }),
  ).toHaveProperty("code");
  expect(await direct("customer", customer)).toEqual({ bound: true });
  expect(await direct("customer", customer)).toEqual({ bound: true });
  expect(
    await direct("customer", { ...customer, customer: "cus_changed" }),
  ).toHaveProperty("code");
  expect(await direct("start", reserved)).toMatchObject({
    customer_id: customer.customer,
    checkout_email: null,
  });
  expect(await direct("bind", bind)).toEqual({ bound: true });
  expect(await held()).toBe(false);
  expect(
    await legacy("member-check", {
      request: randomUUID(),
      interval: "recurring",
      email,
    }),
  ).toMatchObject({ checked: true });
  expect(await legacy("recover", { owner })).toEqual({ pending: [] });
  await expect(admit()).rejects.toThrow("Paid pack required");
  for (const change of [
    { email: "other@fixture.invalid" },
    { customer: "cus_changed" },
  ]) {
    expect(await direct("paid", { ...planReceipt, ...change })).toHaveProperty(
      "code",
    );
  }
  expect(await direct("paid", planReceipt)).toEqual({ paid: true });
  expect(await direct("paid", planReceipt)).toEqual({ paid: true });
  expect(
    await direct("paid", { ...planReceipt, customer: "cus_changed" }),
  ).toHaveProperty("code");
  expect(await held()).toBe(true);
  expect(await direct("start", other)).toEqual({
    code: "subscription_conflict",
  });
});

it("rejects disabled and active accounts before reserving while preserving access to packs", async () => {
  await db.exec("update profiles set account_status='disabled'");
  expect(await direct("start", reserved)).toEqual({
    code: "payment_unavailable",
  });
  await db.exec(
    "update profiles set account_status='active', subscription_status='active'",
  );
  expect(await direct("start", reserved)).toEqual({
    code: "subscription_conflict",
  });
  expect(await value("count(*)::int from guest_checkouts")).toBe(0);
  await open();
  expect(await direct("paid", receipt)).toEqual({ paid: true });
});

it("reclaims abandoned unbound reservations only after the short hold", async () => {
  await direct("start", reserved);
  await direct("customer", customer);
  expect(await direct("start", other)).toHaveProperty("code");
  await db.exec(
    "update guest_checkouts set created_at=now()-interval '31 minutes'",
  );
  expect(await direct("bind", bind)).toHaveProperty("code");
  expect(await direct("start", other)).toMatchObject({
    request_id: other.request,
  });
  expect(await direct("customer", customer)).toHaveProperty("code");
  expect(await direct("start", reserved)).toHaveProperty("code");
});

it("requires the verified session ID to clear an expired bound hold", async () => {
  await direct("start", reserved);
  await direct("customer", customer);
  await direct("bind", bind);
  expect(
    await direct("start", { ...other, expiredSession: bind.session }),
  ).toEqual({ code: "purchase_exists" });
  await db.exec(
    "update guest_checkouts set expires_at=now()-interval '1 minute'",
  );
  const stale = {
    code: "purchase_exists",
    stale: bind.session,
    request: bind.request,
    customer: receipt.customer,
  };
  expect(await direct("start", other)).toEqual(stale);
  expect(
    await direct("start", { ...other, expiredSession: "cs_live_wrong" }),
  ).toEqual(stale);
  expect(
    await direct("start", { ...other, expiredSession: bind.session }),
  ).toMatchObject({ request_id: other.request });
  expect(await direct("paid", planReceipt)).toHaveProperty("code");
});

it("rejects disabled owners and conflicting active subscriptions, including a change before claim", async () => {
  await open(annual);
  await db.exec("update profiles set account_status='disabled'");
  expect(await direct("paid", planReceipt)).toEqual({
    code: "payment_unavailable",
  });
  await db.exec(
    "update profiles set account_status='active', subscription_status='active'",
  );
  expect(await direct("paid", planReceipt)).toEqual({
    code: "subscription_conflict",
  });
  await db.exec("update profiles set subscription_status='free'");
  expect(await direct("paid", planReceipt)).toEqual({ paid: true });
  await db.exec("update profiles set account_status='disabled'");
  expect(
    await legacy("claim", {
      owner,
      session: bind.session,
      revision: 0,
      ...period,
    }),
  ).toEqual({ code: "payment_unavailable" });
});

it("keeps a bound delayed payment recoverable and never reopens a stale unbound attempt", async () => {
  const stale = { ...start, request: randomUUID() };
  await direct("start", stale);
  await open();
  await db.exec(
    "update guest_checkouts set created_at=now()-interval '25 hours', expires_at=case when session_id is not null then now()-interval '1 hour' end",
  );
  expect(await direct("start", stale)).toEqual({ code: "purchase_exists" });
  expect(await direct("start", start)).toMatchObject({
    session_id: bind.session,
  });
  expect(await direct("paid", receipt)).toEqual({ paid: true });
  expect(await release()).toBe(false);
  expect(
    await legacy("claim", { owner, session: bind.session, revision: 0 }),
  ).toEqual({ claimed: true });
  expect(await value("pack_credits from profiles where id=$1", [owner])).toBe(
    10,
  );
});

it.each([start, annual])(
  "releases only the exact expired unpaid $product receipt",
  async (input) => {
    await open(input);
    expect(await release("b".repeat(64))).toBe(false);
    expect(await release()).toBe(true);
    expect(await release()).toBe(true);
    expect(await direct("start", input)).toHaveProperty("code");
    expect(
      await direct("paid", input.interval === "once" ? receipt : planReceipt),
    ).toHaveProperty("code");
    expect(await held()).toBe(false);
  },
);
