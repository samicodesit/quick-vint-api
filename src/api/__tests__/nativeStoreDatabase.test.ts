import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { getUsageForBearer } from "../../../utils/userUsage";

// Keep the real access gate, capacity calculation, SQL purchases, receipts
// and generation reservations. Only adapt Auth and PostgREST to local PGlite.
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    auth: {
      getUser: async (id: string) => ({
        data: {
          user: await first(
            "SELECT id,is_anonymous,raw_app_meta_data AS app_metadata,email FROM auth.users WHERE id=$1",
            [id],
          ),
        },
      }),
    },
    rpc: async (
      name: string,
      args: {
        p_action: string;
        p_input: object;
        p_owner?: string;
        p_mode?: string;
      },
    ) => {
      if (name === "native_store_step")
        return { data: await step(args.p_action, args.p_input) };
      if (name === "expire_native_plan")
        return first("SELECT expire_native_plan($1,$2) AS data", [
          args.p_owner,
          args.p_mode,
        ]);
      if (name === "listing_photo_daily_cost") return { data: 0 };
      throw new Error("Unexpected RPC: " + name);
    },
    from: (table: string) => {
      const filter: Record<string, string> = {};
      const query = {
        select: () => query,
        eq: (key: string, value: string) => {
          filter[key] = value;
          return query;
        },
        or: () => query,
        limit: () => ({ data: [] }),
        single: async () => {
          switch (table) {
            case "profiles":
              // PostgREST serializes timestamps as ISO strings.
              return JSON.parse(
                JSON.stringify({ data: await profile(filter.id) }),
              );
            case "system_settings":
              return {
                data: await first(
                  "SELECT * FROM system_settings WHERE key=$1",
                  [filter.key],
                ),
              };
            case "daily_stats":
              return {
                data: await first("SELECT * FROM daily_stats WHERE date=$1", [
                  filter.date,
                ]),
              };
            case "rate_limits":
              return {
                data: await first(
                  "SELECT count FROM rate_limits WHERE user_id=$1 AND key=$2",
                  [filter.user_id, filter.key],
                ),
              };
            default:
              throw new Error("Unexpected table: " + table);
          }
        },
      };
      return query;
    },
  },
}));

const db = new PGlite();
const sql = (name: string) =>
  readFileSync("migrations/" + name + ".sql", "utf-8");
const guest = randomUUID(),
  member = randomUUID(),
  another = randomUUID();
let accountToken: string;
let tick = Date.now();
const time = () => new Date((tick += 10)).toISOString();
const nextMonth = new Date(Date.now() + 31 * 86400000).toISOString();
async function first<T = Record<string, unknown>>(
  query: string,
  parameters: unknown[] = [],
) {
  return (await db.query<T>(query, parameters)).rows[0];
}
const profile = (id: string = guest) =>
  first("SELECT * FROM profiles WHERE id=$1", [id]);
async function step(action: string, input: object) {
  return (
    await first<{ result: Record<string, unknown> }>(
      "SELECT native_store_step($1,$2) AS result",
      [action, JSON.stringify({ mode: "sandbox", ...input })],
    )
  ).result;
}
const grant = (input: object = {}) =>
  step("settle", {
    accountToken,
    owner: guest,
    platform: "ios",
    product: "credits_10",
    original: "one",
    transaction: "one",
    state: "active",
    observedAt: time(),
    ...input,
  });
const plan = (input: object = {}) =>
  grant({
    product: "starter_monthly",
    original: "sub",
    transaction: "sub-first",
    expires: nextMonth,
    ...input,
  });
const link = () => step("link", { guest, owner: member });
async function reserve(id: string, tier: string, limit = 250) {
  return (
    await first<{
      result: { allowed: boolean; code?: string; reservationId?: string };
    }>(
      "SELECT reserve_generation_request_for_current_status($1,'current',$2,$3,NULL,20,1,true) AS result",
      [id, tier, limit],
    )
  ).result;
}

beforeAll(async () => {
  vi.stubEnv("NATIVE_MOBILE_ENABLED", "true");
  vi.stubEnv("NATIVE_STORE_MODE", "sandbox");
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("PRICING_LIMITS_MODE", "current");
  vi.stubEnv("FREE_TRIAL_IP_QUOTA_ENABLED", "false");
  await db.exec(`
   CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
   CREATE SCHEMA auth;
   CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,raw_app_meta_data jsonb,
     is_anonymous boolean DEFAULT false,phone text);
   CREATE TABLE profiles(id uuid PRIMARY KEY,email text,stripe_customer_id text UNIQUE,stripe_subscription_id text UNIQUE,
     account_status text DEFAULT 'active',free_lifetime_generations_used int DEFAULT 0,
     custom_daily_limit int,custom_limit_expires_at timestamptz,created_at timestamptz DEFAULT now(),
     subscription_status text DEFAULT 'free',subscription_tier text DEFAULT 'free',pack_credits int DEFAULT 0,
     paid_access_expires_at timestamptz,current_period_end timestamptz,api_calls_this_month int DEFAULT 0,last_api_call_reset timestamptz);
   CREATE TABLE native_guest_drafts(owner_id uuid PRIMARY KEY,state text,started timestamptz DEFAULT now(),
     front_state text DEFAULT 'idle',front_started timestamptz);
   CREATE TABLE system_settings(key text,value text);
   CREATE TABLE daily_stats(date text PRIMARY KEY,estimated_cost numeric,total_api_calls int,created_at timestamptz,updated_at timestamptz);
   CREATE TABLE rate_limits(id serial,key text,user_id uuid,count int,window_type text,expires_at timestamptz,created_at timestamptz,updated_at timestamptz);
   CREATE FUNCTION listing_photo_daily_cost() RETURNS numeric LANGUAGE SQL AS 'SELECT 0';
 `);
  const grants = sql("2026-06-13_pricing_entitlements");
  await db.exec(
    grants.slice(
      grants.indexOf("CREATE TABLE IF NOT EXISTS credit_ledger"),
      grants.indexOf("ALTER TABLE credit_ledger"),
    ),
  );
  await db.exec(
    sql("2026-06-20_atomic_generation_reservation").replace(
      "CREATE EXTENSION IF NOT EXISTS pgcrypto;",
      "",
    ),
  );
  await db.exec(
    "BEGIN;" +
      grants.slice(
        grants.indexOf("CREATE OR REPLACE FUNCTION grant_credit_pack("),
      ),
  );
  await db.exec(sql("2026-08-23_paid_entitlement_reservation"));
  await db.exec(sql("2026-08-23_paid_invoice_usage_periods"));
  await db.exec(sql("2026-11-08_free_trial_ip_quota"));
  const sellers = sql("2026-12-22_seller_plans");
  await db.exec(
    sellers.slice(0, sellers.indexOf("-- Serialize admission")) + "\nCOMMIT;",
  );
  await db.exec(sql("2026-12-26_native_store"));
  await db.exec(
    readFileSync("scripts/native-preview/activate-store.sql", "utf8"),
  );
}, 30000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await db.close();
});
beforeEach(async () => {
  await db.exec(
    "TRUNCATE auth.users,profiles,credit_ledger,native_guest_drafts,generation_reservations,native_store_accounts,native_store_receipts,native_store_links,rate_limits,daily_stats,system_settings",
  );
  await db.query(
    `INSERT INTO auth.users(id,is_anonymous,email,email_confirmed_at,raw_app_meta_data) VALUES
   ($1,true,NULL,NULL,'{"native_mobile":true}'),($2,false,'member@fixture.invalid',now(),'{}'),($3,true,NULL,NULL,'{"native_mobile":true}')`,
    [guest, member, another],
  );
  await db.query(
    "INSERT INTO profiles(id,email) VALUES ($1,'member@fixture.invalid')",
    [member],
  );
  accountToken = String((await step("start", { owner: guest })).accountToken);
});

it("limits settlement to service callers, and prevents direct wallet transfers", async () => {
  for (const role of ["anon", "authenticated", "service_role"]) {
    const privileges = await first(
      "SELECT has_function_privilege($1,'native_store_step(text,jsonb)','execute') AS grants,has_function_privilege($1,'move_native_wallet(uuid,uuid,boolean)','execute') AS moves,has_table_privilege($1,'native_store_receipts','select') AS reads",
      [role],
    );
    expect(privileges).toEqual({
      grants: role === "service_role",
      moves: false,
      reads: false,
    });
  }
  expect(await step("access", { owner: guest })).toEqual({ paid: false });
  expect(await step("start", { owner: guest })).toEqual({ accountToken });
});
it("credits once across notification, client retry and restore and rejects receipt reuse", async () => {
  expect(await grant({ owner: undefined })).toEqual({
    status: "granted",
    applied: true,
  });
  expect(await grant()).toEqual({ status: "granted", applied: false });
  expect(await grant({ restore: true })).toEqual({
    status: "granted",
    applied: false,
  });
  expect(await grant({ owner: another })).toHaveProperty(
    "code",
    "account_mismatch",
  );
  expect(await grant({ mode: "production" })).toHaveProperty(
    "code",
    "unknown_owner",
  );
  expect(await step("access", { owner: guest })).toEqual({ paid: true });
  expect(await profile()).toMatchObject({
    pack_credits: 10,
    free_lifetime_generations_used: 1,
  });
  expect(await first("SELECT count(*)::int AS ct FROM credit_ledger")).toEqual({
    ct: 1,
  });
});
it("refunds only unspent native credits and removes a late failed generation refund from a voided pack", async () => {
  await grant();
  await db.query(
    "UPDATE profiles SET pack_credits=pack_credits+7-1 WHERE id=$1",
    [guest],
  );
  await db.query(
    "INSERT INTO generation_reservations(user_id,status,entitlement_type) VALUES($1,'pending','pack_credit')",
    [guest],
  );
  expect(await grant({ state: "revoked" })).toEqual({
    status: "revoked",
    applied: true,
  });
  expect((await profile()).pack_credits).toBe(7);
  await db.query(
    "UPDATE profiles SET pack_credits=pack_credits+1 WHERE id=$1",
    [guest],
  );
  await db.exec("UPDATE generation_reservations SET status='refunded'");
  expect((await profile()).pack_credits).toBe(7);
  expect(await grant()).toEqual({ status: "revoked", applied: false });
  expect(await step("access", { owner: guest })).toEqual({ paid: false });
});
it("preserves usage on cancel and duplicate events, refills on renewal and ends expired subscriptions", async () => {
  expect(await plan()).toEqual({ status: "granted", applied: true });
  await db.query("UPDATE profiles SET api_calls_this_month=9 WHERE id=$1", [
    guest,
  ]);
  const older = time();
  expect(await plan({ state: "canceling" })).toMatchObject({ applied: false });
  await plan({ observedAt: older });
  expect(await profile()).toMatchObject({
    api_calls_this_month: 9,
    subscription_tier: "starter",
    subscription_status: "canceling",
    seller_interval: "monthly",
  });
  expect(await plan({ transaction: "sub-second" })).toMatchObject({
    applied: true,
  });
  expect((await profile()).api_calls_this_month).toBe(0);
  await plan({ transaction: "sub-second", state: "inactive" });
  expect(await profile()).toMatchObject({
    subscription_tier: "free",
    subscription_status: "free",
    native_plan_id: null,
    paid_access_expires_at: null,
  });
});
it("restores a subscription without replenishing used credits or charging twice", async () => {
  expect(await plan()).toEqual({ status: "granted", applied: true });
  await db.query("UPDATE profiles SET api_calls_this_month=9 WHERE id=$1", [
    guest,
  ]);
  for (const restore of [true, false]) {
    expect(await plan({ restore })).toEqual({
      status: "granted",
      applied: false,
    });
    expect(await profile()).toMatchObject({
      api_calls_this_month: 9,
      subscription_tier: "starter",
    });
  }
  expect(await plan({ state: "revoked", restore: true })).toMatchObject({
    status: "revoked",
  });
  expect(await profile()).toMatchObject({ subscription_tier: "free" });
});
it("does not replace a web plan with a store subscription", async () => {
  await db.query(
    "UPDATE profiles SET stripe_subscription_id='sub_live',subscription_status='active',subscription_tier='pro',api_calls_this_month=12 WHERE id=$1",
    [member],
  );
  const token = (await step("start", { owner: member })).accountToken;
  expect(
    await step("start", { owner: member, product: "pro_monthly" }),
  ).toHaveProperty("code", "subscription_conflict");
  expect(await plan({ owner: member, accountToken: token })).toHaveProperty(
    "code",
    "subscription_conflict",
  );
  await grant({ owner: member, accountToken: token });
  expect(await profile(member)).toMatchObject({
    stripe_subscription_id: "sub_live",
    subscription_tier: "pro",
    api_calls_this_month: 12,
    pack_credits: 10,
  });
});
it.each([
  ["legacy free", "created_at=now()-interval '3 years', free_trial_limit=5"],
  [
    "active Stripe",
    "subscription_status='active',stripe_subscription_id='sub_fixture'",
  ],
  ["pack", "pack_credits=9"],
  ["paid protection", "paid_access_expires_at=now()+interval '1 month'"],
])(
  "preserves %s member balances when linking a completed draft",
  async (_, setup) => {
    await db.query(
      "INSERT INTO native_guest_drafts(owner_id,state,started) VALUES($1,'succeeded',now()-interval '1 minute')",
      [guest],
    );
    await db.query(`UPDATE profiles SET ${setup} WHERE id=$1`, [member]);
    const before = await profile(member);
    expect(await link()).toEqual({ linked: true });
    expect(await profile(member)).toEqual(before);
    expect((await profile()).free_lifetime_generations_used).toBe(1);
  },
);

it("links a newly created free member without a second trial or a purchase requirement", async () => {
  await db.query(
    "INSERT INTO native_guest_drafts(owner_id,state,front_state,front_started,started) VALUES($1,'succeeded','pending',now(),now()-interval '1 minute')",
    [guest],
  );
  expect(await link()).toHaveProperty("code", "payment_pending");
  await db.exec("UPDATE native_guest_drafts SET front_state='succeeded'");
  expect(await link()).toEqual({ linked: true });
  expect(await link()).toEqual({ linked: true });
  expect((await profile(member)).free_lifetime_generations_used).toBe(1);
  expect((await profile()).free_lifetime_generations_used).toBe(1);
  expect(
    await first("SELECT owner_id,front_state FROM native_guest_drafts"),
  ).toEqual({ owner_id: member, front_state: "succeeded" });
  expect(await step("start", { owner: guest })).toHaveProperty(
    "code",
    "account_mismatch",
  );
});
it("moves remaining credits and paid plan only after pending debits settle, then handles later refunds on the member account", async () => {
  await grant();
  await plan();
  await db.query(
    "UPDATE profiles SET pack_credits=pack_credits-1,api_calls_this_month=4 WHERE id=$1",
    [guest],
  );
  await db.query(
    "INSERT INTO generation_reservations(user_id,status,entitlement_type) VALUES($1,'pending','pack_credit')",
    [guest],
  );
  expect(await link()).toHaveProperty("code", "payment_pending");
  await db.exec("UPDATE generation_reservations SET status='committed'");
  expect(await link()).toEqual({ linked: true });
  expect(await link()).toEqual({ linked: true });
  expect(await profile(member)).toMatchObject({
    pack_credits: 9,
    api_calls_this_month: 4,
    subscription_tier: "starter",
  });
  expect(await profile()).toMatchObject({
    pack_credits: 0,
    subscription_tier: "free",
  });
  expect(await step("access", { owner: guest })).toEqual({ paid: false });
  expect(await grant({ owner: another, restore: true })).toHaveProperty(
    "code",
    "account_mismatch",
  );
  await grant({ owner: undefined, state: "revoked" });
  expect((await profile(member)).pack_credits).toBe(0);
});
it("restores anonymous purchases explicitly without duplicating them", async () => {
  await db.query(
    "INSERT INTO native_guest_drafts(owner_id,state) VALUES($1,'succeeded')",
    [guest],
  );
  await grant();
  expect(await grant({ owner: another, restore: true })).toMatchObject({
    status: "granted",
    applied: false,
  });
  expect((await profile(another)).pack_credits).toBe(10);
  expect((await profile()).pack_credits).toBe(0);
  expect(await step("access", { owner: guest })).toEqual({ paid: false });
  expect(await step("access", { owner: another })).toEqual({ paid: true });
  expect(await first("SELECT owner_id FROM native_guest_drafts")).toEqual({
    owner_id: guest,
  });
});

it("reports paid guest pack capacity and reserves, returns and spends only one credit", async () => {
  await expect(getUsageForBearer(guest)).rejects.toHaveProperty(
    "code",
    "unauthorized",
  );
  await grant();
  expect(await getUsageForBearer(guest)).toMatchObject({
    plan: { tier: "free", isPaid: false },
    canGenerate: true,
    remaining: { generations: 10, packCredits: 10 },
  });
  const held = await reserve(guest, "free");
  expect(held).toMatchObject({ allowed: true });
  expect((await profile()).pack_credits).toBe(9);
  expect(await link()).toHaveProperty("code", "payment_pending");
  await db.query("SELECT refund_generation_reservation($1,'abandon')", [
    held.reservationId,
  ]);
  await db.query("SELECT refund_generation_reservation($1,'abandon')", [
    held.reservationId,
  ]);
  expect((await profile()).pack_credits).toBe(10);
  const final = await reserve(guest, "free");
  await db.query("SELECT commit_generation_reservation($1)", [
    final.reservationId,
  ]);
  await grant();
  expect((await profile()).pack_credits).toBe(9);
  expect(await first("SELECT remaining FROM native_store_receipts")).toEqual({
    remaining: 9,
  });
});

it("keeps a Stripe seller subscription intact when the next listing spends a store pack", async () => {
  await db.query(
    `UPDATE profiles SET stripe_subscription_id='sub_live',subscription_status='active',
    subscription_tier='pro',api_calls_this_month=250,seller_interval='monthly',current_period_end=$2 WHERE id=$1`,
    [member, nextMonth],
  );
  const token = (await step("start", { owner: member, product: "credits_10" }))
    .accountToken;
  await grant({ owner: member, accountToken: token });
  expect(await getUsageForBearer(member)).toMatchObject({
    plan: { tier: "pro", isPaid: true },
    canGenerate: true,
    remaining: { monthly: 0, generations: 10, packCredits: 10 },
  });
  const held = await reserve(member, "pro");
  expect(held).toMatchObject({ allowed: true });
  await db.query("SELECT commit_generation_reservation($1)", [
    held.reservationId,
  ]);
  expect(await profile(member)).toMatchObject({
    stripe_subscription_id: "sub_live",
    subscription_tier: "pro",
    subscription_status: "active",
    api_calls_this_month: 250,
    pack_credits: 9,
  });
});

it("uses the current annual seller allowance for a native plan and keeps credits through cancellation", async () => {
  const annual = {
    product: "starter_annual",
    expires: new Date(Date.now() + 365 * 86400000).toISOString(),
  };
  await plan(annual);
  expect(await getUsageForBearer(guest)).toMatchObject({
    plan: { tier: "starter", isPaid: true },
    canGenerate: true,
    remaining: { monthly: 30, generations: 30, packCredits: 0 },
  });
  await db.query("UPDATE profiles SET api_calls_this_month=29 WHERE id=$1", [
    guest,
  ]);
  const held = await reserve(guest, "starter");
  expect(held).toMatchObject({ allowed: true });
  await db.query("SELECT commit_generation_reservation($1)", [
    held.reservationId,
  ]);
  await plan({ ...annual, state: "canceling" });
  expect(await reserve(guest, "starter")).toMatchObject({
    allowed: false,
    code: "monthly_limit",
  });
  expect(await getUsageForBearer(guest)).toMatchObject({
    canGenerate: false,
    remaining: { monthly: 0, generations: 0 },
  });
});

it("blocks new charges and reservations when an existing Stripe plan is past due", async () => {
  await db.query(
    `UPDATE profiles SET stripe_subscription_id='sub_live',subscription_status='past_due',
    subscription_tier='pro',pack_credits=2 WHERE id=$1`,
    [member],
  );
  expect(
    await step("start", { owner: member, product: "credits_10" }),
  ).toHaveProperty("code", "payment_required");
  expect(await getUsageForBearer(member)).toMatchObject({
    canGenerate: false,
    blockedReason: "payment_required",
  });
  expect(await reserve(member, "pro")).toMatchObject({
    allowed: false,
    code: "payment_required",
  });
  expect((await profile(member)).pack_credits).toBe(2);
});

it("keeps the legacy debit service-only and denies direct receipt attribution", async () => {
  for (const role of ["anon", "authenticated", "service_role"]) {
    expect(
      await first(
        `SELECT
      has_function_privilege($1,'consume_pack_credit(uuid,jsonb)','execute') AS debit,
      has_function_privilege($1,'attribute_native_debit(uuid,jsonb)','execute') AS annotate,
      has_function_privilege($1,'expire_native_plan(uuid,text)','execute') AS expire`,
        [role],
      ),
    ).toEqual({
      debit: role === "service_role",
      annotate: false,
      expire: role === "service_role",
    });
  }
});

it.each([2, 11])(
  "attributes %i legacy debits across mixed packs without taking web credits on a store reversal",
  async (count) => {
    await db.query(
      `UPDATE profiles SET pack_credits=7,stripe_subscription_id='sub_live',subscription_status='active',
    subscription_tier='pro',api_calls_this_month=250,seller_interval='monthly',current_period_end=$2 WHERE id=$1`,
      [member, nextMonth],
    );
    const token = (
      await step("start", { owner: member, product: "credits_10" })
    ).accountToken;
    const purchase = { accountToken: token, owner: member };
    await grant(purchase);
    for (let n = 0; n < count; n++) {
      expect(
        await first(
          `SELECT consume_pack_credit($1,'{"source":"api_generate"}') AS ok`,
          [member],
        ),
      ).toEqual({ ok: true });
    }
    const spent = Math.min(count, 10);
    expect(await first("SELECT remaining FROM native_store_receipts")).toEqual({
      remaining: 10 - spent,
    });
    expect(
      await first(`SELECT count(*)::int AS attributed FROM credit_ledger l JOIN native_store_receipts r
    ON l.metadata->>'nativePack'=r.id::text WHERE l.type='consume' AND l.metadata->>'source'='api_generate'`),
    ).toEqual({ attributed: spent });
    expect(await grant({ ...purchase, state: "revoked" })).toHaveProperty(
      "status",
      "revoked",
    );
    expect(await profile(member)).toMatchObject({
      pack_credits: 7 - (count - spent),
      stripe_subscription_id: "sub_live",
      subscription_status: "active",
      api_calls_this_month: 250,
    });
  },
);

it("retains web-only legacy debit metadata, amount and zero balance rejection", async () => {
  await db.query("UPDATE profiles SET pack_credits=1 WHERE id=$1", [member]);
  const debit = () =>
    first(`SELECT consume_pack_credit($1,'{"source":"web"}') AS ok`, [member]);
  expect(await debit()).toEqual({ ok: true });
  expect(await debit()).toEqual({ ok: false });
  expect(
    (await db.query("SELECT delta,balance_after,metadata FROM credit_ledger"))
      .rows,
  ).toEqual([{ delta: -1, balance_after: 0, metadata: { source: "web" } }]);
  expect((await profile(member)).pack_credits).toBe(0);
});

async function lapse(id: string) {
  const expired = new Date(Date.now() - 60000).toISOString();
  await db.query(
    "UPDATE profiles SET current_period_end=$2,paid_access_expires_at=$2 WHERE id=$1",
    [id, expired],
  );
  await db.query(
    "UPDATE native_store_receipts SET period_end=$1 WHERE original='sub'",
    [expired],
  );
}

it.each(["member", "guest"])(
  "allows a %s to use permanent credits after expiry without a notification",
  async (kind) => {
    const owner = kind === "guest" ? guest : member;
    if (kind === "guest") await grant();
    else
      await db.query(
        "UPDATE profiles SET pack_credits=7,free_lifetime_generations_used=1 WHERE id=$1",
        [member],
      );
    const token = (await step("start", { owner, product: "starter_monthly" }))
      .accountToken;
    const purchase = { owner, accountToken: token, state: "canceling" };
    await plan(purchase);
    await lapse(owner);
    const packs = kind === "guest" ? 10 : 7;
    expect(await getUsageForBearer(owner)).toMatchObject({
      canGenerate: true,
      plan: { tier: "free" },
      remaining: { generations: packs, packCredits: packs },
    });
    expect(await profile(owner)).toMatchObject({
      native_plan_id: null,
      paid_access_expires_at: null,
      subscription_status: "free",
    });
    // A client that fetched the former paid tier must still spend a credit.
    const held = await reserve(owner, "starter");
    expect(held.allowed).toBe(true);
    expect((await profile(owner)).pack_credits).toBe(packs - 1);
    await db.query("SELECT commit_generation_reservation($1)", [
      held.reservationId,
    ]);
    expect(
      await plan({ ...purchase, state: "active", transaction: "renewal" }),
    ).toMatchObject({ status: "granted", applied: true });
    expect(await getUsageForBearer(owner)).toMatchObject({
      plan: { tier: "starter" },
      remaining: { monthly: 25, packCredits: packs - 1 },
    });
  },
);

it("reconciles at reservation time if the subscription lapses after the usage check", async () => {
  await grant();
  await plan();
  expect(await getUsageForBearer(guest)).toMatchObject({
    plan: { tier: "starter" },
  });
  await lapse(guest);
  const held = await reserve(guest, "starter");
  expect(held.allowed).toBe(true);
  expect(await profile()).toMatchObject({
    subscription_status: "free",
    pack_credits: 9,
  });
  expect(
    await first("SELECT entitlement_type FROM generation_reservations"),
  ).toEqual({ entitlement_type: "pack_credit" });
  await db.query("SELECT refund_generation_reservation($1,'failed')", [
    held.reservationId,
  ]);
  expect((await profile()).pack_credits).toBe(10);
  expect(
    await first(
      "SELECT remaining FROM native_store_receipts WHERE original='one'",
    ),
  ).toEqual({ remaining: 10 });
});

it("isolates Apple test receipts from ordinary wallets, including replay, restore and plan expiry", async () => {
  const live = (await step("start", { owner: another, mode: "production" }))
    .accountToken;
  const test = (await step("start", { owner: member })).accountToken;
  const receipt = { owner: member, accountToken: test };
  expect(await grant({ ...receipt, accountToken: live })).toMatchObject({
    code: "unknown_owner",
  });
  expect(await grant({ ...receipt, mode: "production" })).toMatchObject({
    code: "unknown_owner",
  });
  expect(await grant(receipt)).toMatchObject({ applied: true });
  expect(await grant(receipt)).toMatchObject({ applied: false });
  expect(
    await grant({ ...receipt, owner: another, restore: true }),
  ).toMatchObject({ code: "account_mismatch" });
  expect(await profile(another)).toBeUndefined();
  expect((await profile(member)).pack_credits).toBe(10);
  await plan(receipt);
  await lapse(member);
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("NATIVE_STORE_MODE", "production");
  vi.stubEnv("NATIVE_IOS_SANDBOX_BUYER", member);
  try {
    await getUsageForBearer(member);
    expect(await profile(member)).toMatchObject({
      subscription_status: "free",
      pack_credits: 10,
      native_plan_id: null,
    });
  } finally {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("NATIVE_STORE_MODE", "sandbox");
    vi.stubEnv("NATIVE_IOS_SANDBOX_BUYER", undefined);
  }
});

it("cannot expire a renewed plan, a mismatched environment or Stripe protection", async () => {
  const token = (await step("start", { owner: member })).accountToken;
  await plan({ owner: member, accountToken: token });
  const expire = (mode: string) =>
    first("SELECT expire_native_plan($1,$2) AS changed", [member, mode]);
  expect(await expire("sandbox")).toEqual({ changed: false });
  await lapse(member);
  expect(await expire("production")).toEqual({ changed: false });
  await db.query(
    "UPDATE profiles SET stripe_subscription_id='sub_live',pack_credits=4 WHERE id=$1",
    [member],
  );
  const before = await profile(member);
  expect(await expire("sandbox")).toEqual({ changed: false });
  expect(await getUsageForBearer(member)).toMatchObject({
    canGenerate: false,
    blockedReason: "payment_required",
  });
  expect(await reserve(member, "starter")).toMatchObject({
    allowed: false,
    code: "payment_required",
  });
  expect(await profile(member)).toEqual(before);
});
