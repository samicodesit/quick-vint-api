import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

const preview = (name: string) =>
  readFileSync("scripts/native-preview/" + name + ".sql", "utf8");
const budget = preview("private-trial-budget");
const arm =
  "insert into native_test_budget(day,enabled) values(current_date,true)";
const allow = "insert into system_settings values('emergency_brake','false')";
const sourceHash = "c".repeat(64);
const requestHash = "d".repeat(64);
const ip = "a".repeat(64);

async function fixture(db: PGlite) {
  await db.exec(`
    SET TIME ZONE 'UTC';
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,phone text,is_anonymous boolean,raw_app_meta_data jsonb,raw_user_meta_data jsonb);
    CREATE TABLE profiles(id uuid PRIMARY KEY,account_status text default 'active',free_lifetime_generations_used int default 0,
      pack_credits int default 0,subscription_status text default 'free',paid_access_expires_at timestamptz,current_period_end timestamptz);
    CREATE TABLE credit_ledger(user_id uuid,type text,delta integer,stripe_session_id text);
    CREATE TABLE generation_reservations(user_id uuid,status text,entitlement_type text,metadata jsonb);
    CREATE TABLE system_settings(key text,value text);
    CREATE TABLE daily_stats(date text primary key,total_api_calls int,estimated_cost numeric,created_at timestamptz,updated_at timestamptz);
    CREATE TABLE free_trial_ip_usage(ip_key text PRIMARY KEY,used int, expires_at timestamptz);
    CREATE TABLE photo_fixture(cost numeric); INSERT INTO photo_fixture VALUES(0);
    CREATE FUNCTION listing_photo_daily_cost() RETURNS numeric LANGUAGE SQL AS 'SELECT cost FROM public.photo_fixture';
  `);
  for (const name of [
    "2026-12-21_guest_first_draft",
    "2026-12-23_guest_checkout",
    "2026-12-24_guest_purchase_recovery",
    "20261223142121_release_web_checkout",
    "20261223145100_direct_guest_checkout",
  ]) {
    await db.exec(readFileSync("migrations/" + name + ".sql", "utf8"));
  }
  await db.exec(preview("prerequisites"));
  await db.exec(
    readFileSync("migrations/2026-12-26_native_generation.sql", "utf8"),
  );
}

async function newGuest(db: PGlite) {
  const owner = randomUUID();
  const request = randomUUID();
  const proof = createHash("sha256").update(owner).digest("hex");
  await db.query("SELECT issue_native_signup($1,$2)", [
    ip,
    createHash("sha256").update(proof).digest("hex"),
  ]);
  await db.query(
    "INSERT INTO auth.users(id,is_anonymous,raw_user_meta_data) VALUES($1,true,$2)",
    [owner, JSON.stringify({ native_proof: proof })],
  );
  await db.query("INSERT INTO profiles(id) VALUES($1)", [owner]);
  const step = async (action: string, input: object = {}) =>
    (
      await db.query<{
        job: { state: string; receipt?: string; front?: string };
      }>("SELECT native_guest_step($1,$2,$3,$4) job", [
        owner,
        request,
        action,
        JSON.stringify(input),
      ])
    ).rows[0].job;
  const reserve = (cap = 500) =>
    step("reserve", { sourceHash, requestHash, ip, cap });
  return {
    step,
    reserve,
    front: () => step("start_front", { sourceHash }),
    complete: async () => {
      const { receipt, state } = await reserve();
      expect(state).toBe("reserved");
      expect(
        (
          await step("complete", {
            receipt,
            result: { title: "Shirt", description: "Blue" },
          })
        ).state,
      ).toBe("succeeded");
      return receipt;
    },
  };
}

it("refuses live Stripe, billing activation, schema drift and populated databases, and reproduces the original web capacity risk", async () => {
  const db = new PGlite();
  try {
    await fixture(db);
    const reject = async (change: string, reason: RegExp) => {
      await db.exec("BEGIN; " + change);
      await expect(db.exec(budget)).rejects.toThrow(reason);
      await db.exec("ROLLBACK");
    };
    await reject(
      "ALTER TABLE guest_checkouts ADD CONSTRAINT guest_live_session CHECK(true)",
      /test-only Stripe/,
    );
    await reject(
      "ALTER TABLE guest_checkouts DROP CONSTRAINT guest_checkouts_session_id_check",
      /test-only Stripe/,
    );
    await reject(
      "CREATE FUNCTION native_store_step(text,jsonb) RETURNS bool LANGUAGE SQL AS 'SELECT true'",
      /test-only Stripe/,
    );
    await reject(
      "INSERT INTO profiles(id) VALUES(gen_random_uuid())",
      /empty test/,
    );
    await reject(
      "CREATE OR REPLACE FUNCTION native_guest_step(p_owner uuid,p_request uuid,p_action text,p_input jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$BEGIN RETURN '{}'; END $$",
      /Unreviewed/,
    );
    await db.exec(preview("activate-admission"));
    await db.exec(
      allow + "; INSERT INTO daily_stats VALUES(current_date::text,0,99.78)",
    );
    const user = await newGuest(db);
    await user.complete();
    const result = await db.query(
      "select estimated_cost+0.0201>100 as would_block_paid_text, total_api_calls from daily_stats",
    );
    expect(result.rows).toEqual([
      { would_block_paid_text: true, total_api_calls: 1 },
    ]);
  } finally {
    await db.close();
  }
}, 30000);

describe("opt-in mock trial budget", () => {
  const db = new PGlite();
  const counters = async () =>
    (await db.query("SELECT drafts,fronts FROM native_test_budget")).rows[0];
  beforeAll(async () => {
    await fixture(db);
    await db.exec(budget);
    await db.exec(preview("activate-admission"));
  }, 30000);
  beforeEach(async () => {
    await db.exec("BEGIN");
  });
  afterEach(async () => {
    await db.exec("ROLLBACK");
  });
  afterAll(async () => {
    await db.close();
  });

  it("requires explicit daily permission, a known brake state and a test-only Stripe schema on every attempt", async () => {
    const user = await newGuest(db);
    expect((await user.reserve()).state).toBe("busy");
    await db.exec(arm);
    expect((await user.reserve()).state).toBe("busy");
    await db.exec(allow + "; UPDATE system_settings SET value='invalid'");
    expect((await user.reserve()).state).toBe("busy");
    await db.exec("UPDATE system_settings SET value='true'");
    expect((await user.reserve()).state).toBe("busy");
    await db.exec(
      "UPDATE system_settings SET value='false'; UPDATE native_test_budget SET enabled=false",
    );
    expect((await user.reserve()).state).toBe("busy");
    await db.exec(
      "UPDATE native_test_budget SET enabled=true,day=current_date-1",
    );
    expect((await user.reserve()).state).toBe("busy");
    await db.exec(
      "UPDATE native_test_budget SET day=current_date; ALTER TABLE guest_checkouts DROP CONSTRAINT guest_checkouts_session_id_check",
    );
    expect((await user.reserve()).state).toBe("busy");
    expect(await counters()).toEqual({ drafts: 0, fronts: 0 });
  });

  it("preserves site headroom, ignores replays, checks source and leaves the web trial unclaimed", async () => {
    await db.exec(
      allow +
        ";" +
        arm +
        "; INSERT INTO daily_stats VALUES(current_date::text,7,99.60)",
    );
    const user = await newGuest(db);
    await db.exec("SET LOCAL ROLE service_role");
    const receipt = await user.complete();
    expect((await user.reserve()).state).toBe("succeeded");
    expect((await user.step("start_front", { sourceHash: ip })).state).toBe(
      "conflict",
    );
    expect((await user.front()).state).toBe("reserved");
    expect((await user.front()).state).toBe("pending");
    await user.step("finish_front", { sourceHash, receipt, front: "fixture" });
    expect(await user.front()).toEqual({
      state: "succeeded",
      front: "fixture",
    });
    await db.exec("RESET ROLE");
    expect(await counters()).toEqual({ drafts: 1, fronts: 1 });
    expect(
      (
        await db.query(
          "SELECT total_api_calls,estimated_cost::text FROM daily_stats",
        )
      ).rows,
    ).toEqual([{ total_api_calls: 7, estimated_cost: "99.60" }]);
    expect((await db.query("SELECT * FROM first_draft_attempts")).rows).toEqual(
      [],
    );
    expect((await db.query("SELECT * FROM free_trial_ip_usage")).rows).toEqual(
      [],
    );
    expect(
      (
        await db.query(
          "SELECT first_draft_step('reserve',gen_random_uuid(),$1,1) ok",
          [ip],
        )
      ).rows[0],
    ).toEqual({ ok: true });
  });

  it("checks combined text, image and prior mobile cost again before a deferred front, with no charge on refusal", async () => {
    await db.exec(
      allow +
        ";" +
        arm +
        "; INSERT INTO daily_stats VALUES(current_date::text,0,99.50); UPDATE photo_fixture SET cost=0.31",
    );
    const user = await newGuest(db);
    expect((await user.reserve()).state).toBe("busy");
    await db.exec("UPDATE photo_fixture SET cost=0.11");
    await user.complete();
    expect((await user.front()).state).toBe("busy");
    await db.exec(
      "UPDATE photo_fixture SET cost=0.10; UPDATE system_settings SET value='true'",
    );
    expect((await user.front()).state).toBe("denied");
    await db.exec(
      "UPDATE system_settings SET value='false'; UPDATE native_test_budget SET enabled=false",
    );
    expect((await user.front()).state).toBe("busy");
    await db.exec("UPDATE native_test_budget SET enabled=true");
    expect((await user.front()).state).toBe("reserved");
    expect(await counters()).toEqual({ drafts: 1, fronts: 1 });
  });

  it("counts failed calls and enforces the lower of the API and database caps", async () => {
    await db.exec(allow + ";" + arm);
    const user = await newGuest(db);
    for (let i = 0; i < 3; i++) {
      const { state, receipt } = await user.reserve();
      expect(state).toBe("reserved");
      expect((await user.step("fail", { receipt })).state).toBe("failed");
      expect((await user.reserve(1)).state).toBe("busy");
    }
    expect((await user.reserve()).state).toBe("busy");
    expect(await counters()).toEqual({ drafts: 3, fronts: 0 });
    expect((await db.query("SELECT * FROM daily_stats")).rows).toEqual([]);
  });

  it("limits the front independently even when prior drafts carry into a new UTC day", async () => {
    await db.exec(
      allow + ";" + arm + "; UPDATE native_test_budget SET fronts=2",
    );
    const user = await newGuest(db);
    const receipt = await user.complete();
    expect((await user.front()).state).toBe("reserved");
    expect(
      (await user.step("finish_front", { sourceHash, receipt })).state,
    ).toBe("failed");
    const other = await newGuest(db);
    await other.complete();
    expect((await other.front()).state).toBe("busy");
    expect(await counters()).toEqual({ drafts: 2, fronts: 3 });
  });

  it("denies missing cost signals, and keeps the counters and guard private", async () => {
    await db.exec(allow + ";" + arm + "; UPDATE photo_fixture SET cost=null");
    const user = await newGuest(db);
    expect((await user.reserve()).state).toBe("busy");
    await db.exec(
      "UPDATE photo_fixture SET cost=0; INSERT INTO daily_stats VALUES(current_date::text,1,null)",
    );
    expect((await user.reserve()).state).toBe("busy");
    expect(await counters()).toEqual({ drafts: 0, fronts: 0 });
    expect(
      (
        await db.query(`SELECT role FROM (VALUES('anon'),('authenticated'),('service_role')) AS roles(role)
      WHERE has_table_privilege(role,'native_test_budget','SELECT,INSERT,DELETE,UPDATE')
      OR has_function_privilege(role,'reserve_native_test_attempt(boolean)','execute')
      OR has_function_privilege(role,'native_test_schema()','execute')`)
      ).rows,
    ).toEqual([]);
  });
});
