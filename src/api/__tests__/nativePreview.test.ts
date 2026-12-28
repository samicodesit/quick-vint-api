import { randomUUID, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

const sql = (name: string) =>
  readFileSync("migrations/" + name + ".sql", "utf8");
const prep = readFileSync("scripts/native-preview/prerequisites.sql", "utf8");
const generation = sql("2026-12-26_native_generation");

// The repository begins after the base schema. Only the dependency columns
// for this migration rehearsal are included in this disposable database.
it("installs all native migrations on an empty test checkout schema without opening anonymous admission or live Stripe", async () => {
  const db = new PGlite();
  const rejected = async (statement: string, message: RegExp) => {
    await expect(db.exec(statement)).rejects.toThrow(message);
    await db.exec("rollback");
  };
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,
        raw_user_meta_data jsonb,raw_app_meta_data jsonb,is_anonymous boolean DEFAULT false,phone text);
      CREATE TABLE profiles(id uuid PRIMARY KEY,subscription_status text DEFAULT 'free',
        paid_access_expires_at timestamptz,current_period_end timestamptz);
      CREATE TABLE credit_ledger(user_id uuid,type text,delta integer,stripe_session_id text);
      CREATE TABLE generation_reservations(user_id uuid, status text,entitlement_type text,metadata jsonb);
    `);
    for (const name of [
      "2026-12-21_guest_first_draft",
      "2026-12-23_guest_checkout",
      "2026-12-24_guest_purchase_recovery",
      "20261223142121_release_web_checkout",
      "20261223145100_direct_guest_checkout",
    ])
      await db.exec(sql(name));

    await rejected(generation, /Missing anonymous admission prerequisite/);
    await db.exec(
      "alter table guest_checkouts add constraint guest_live_session check(true)",
    );
    await rejected(prep, /Requires the isolated test-mode/);
    await db.exec(
      "alter table guest_checkouts drop constraint guest_live_session; insert into profiles(id) values(gen_random_uuid())",
    );
    await rejected(prep, /Requires an empty test project/);
    await db.exec("delete from profiles");
    await db.exec(prep);
    const insert = (proof?: string) =>
      db.query(
        "insert into auth.users(id,is_anonymous,raw_user_meta_data) values($1,true,$2) returning raw_user_meta_data,raw_app_meta_data",
        [randomUUID(), JSON.stringify(proof ? { native_proof: proof } : {})],
      );
    await expect(insert()).rejects.toThrow(/Native admission pending/);
    await db.exec("alter table auth.users disable trigger admit_paid_guest");
    await rejected(generation, /Missing anonymous admission prerequisite/);
    await db.exec("alter table auth.users enable trigger admit_paid_guest");

    await db.exec(
      "create or replace function public.admit_paid_guest() returns trigger language plpgsql security definer as $$begin raise exception 'other version'; end$$",
    );
    await rejected(generation, /Unreviewed anonymous admission function/);
    await db.exec(
      prep
        .match(
          /CREATE FUNCTION public\.admit_paid_guest\(\)[\s\S]*?END \$\$;/,
        )![0]
        .replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION"),
    );
    await db.exec(generation);
    for (const name of ["native_store", "native_support", "mobile_transfer"])
      await db.exec(sql("2026-12-26_" + name));
    await expect(insert()).rejects.toThrow(/Native admission pending/);
    expect(
      (
        await db.query(`select
      has_function_privilege('service_role','public.native_store_step(text,jsonb)','execute') as billing,
      has_function_privilege('service_role','public.issue_native_signup(text,text)','execute') as signup,
      exists(select 1 from pg_attribute where attrelid='public.profiles'::regclass and attname='native_plan_id') as plan,
      exists(select 1 from pg_trigger where tgname in ('native_pack_debit','native_pack_release')) as hooks`)
      ).rows[0],
    ).toEqual({ billing: false, signup: false, plan: false, hooks: false });
    for (const feature of ["admission", "store"])
      await db.exec(
        readFileSync(`scripts/native-preview/activate-${feature}.sql`, "utf8"),
      );
    await rejected(prep, /Requires the isolated test-mode/);
    await db.exec(
      "create schema storage; create table storage.buckets(id text primary key,public boolean)",
    );
    const metadata = readFileSync("scripts/native-preview/check.sql", "utf8");
    const findings = async () =>
      (await db.query<{ issue: string; dependency: string }>(metadata)).rows;
    const gaps = await findings();
    // This small synthetic fixture deliberately lacks web tables and buckets.
    expect(gaps).toContainEqual({
      issue: "missing or public bucket",
      dependency: "user-models",
    });
    expect(gaps).toContainEqual({
      issue: "missing or disabled trigger",
      dependency: "seller_profile_guard",
    });
    expect(gaps).toContainEqual({
      issue: "missing profile field",
      dependency: "web_feedback_seen_at",
    });
    expect(
      gaps.filter((row) =>
        /^(native_|mobile_transfer|admit_paid_guest|issue_native_signup|record_native_events|cleanup_native_generation|submit_native_support)/.test(
          row.dependency,
        ),
      ),
    ).toEqual([]);
    await db.exec(
      "grant select(owner_id) on native_guest_drafts to authenticated",
    );
    expect(await findings()).toContainEqual({
      issue: "missing or exposed table",
      dependency: "native_guest_drafts",
    });
    await db.exec(
      "revoke select(owner_id) on native_guest_drafts from authenticated",
    );
    await expect(insert()).rejects.toThrow(/Paid pack required/);
    const proof = "a".repeat(64);
    await db.query("select issue_native_signup($1,$2)", [
      "b".repeat(64),
      createHash("sha256").update(proof).digest("hex"),
    ]);
    expect((await insert(proof)).rows[0]).toEqual({
      raw_user_meta_data: {},
      raw_app_meta_data: { native_mobile: true },
    });
    await expect(insert(proof)).rejects.toThrow(/Invalid signup proof/);
    await db.exec(
      "insert into auth.users(id,is_anonymous) values(gen_random_uuid(),false)",
    );
    const stripe = (session: string) =>
      db.query(
        `insert into guest_checkouts(request_id,product,billing_interval,price_id,amount,credits,session_id,checkout_email,device_digest)
      values(gen_random_uuid(),'credits_10','once','fixture',299,10,$1,'test@example.invalid',repeat('c',64))`,
        [session],
      );
    await expect(stripe("cs_live_fixture")).rejects.toThrow(
      /guest_checkouts_session_id_check/,
    );
    await stripe("cs_test_fixture");
    // Rehearse manual erasure against the real mobile foreign keys. Work
    // only in the disposable in-memory schema, with a second seller as control.
    await db.exec(`
      ALTER TABLE auth.users ADD COLUMN phone_confirmed_at timestamptz;
      UPDATE auth.users SET email_confirmed_at=now() WHERE NOT is_anonymous;
      INSERT INTO native_guest_drafts(owner_id,request_id,receipt,state,result,front)
        SELECT id,gen_random_uuid(),gen_random_uuid(),'succeeded','{"title":"jacket"}','photo' FROM auth.users;
      INSERT INTO native_store_accounts(owner_id,mode) SELECT id,'sandbox' FROM auth.users;
      INSERT INTO native_store_receipts(account_id,mode,platform,original,purchase,product,state,checked_at,period_end)
        SELECT id,'sandbox','ios',id::text,id::text,'starter_monthly','active',now(),now()+interval '1 month' FROM native_store_accounts;
      SELECT submit_native_support('deletion','ios',id,is_anonymous,null,null) FROM auth.users;
    `);
    const owners = (
      await db.query<{ id: string }>(
        "select id from auth.users order by is_anonymous desc",
      )
    ).rows;
    expect(owners).toHaveLength(2);
    for (const [index, owner] of owners.entries()) {
      const queued = await db.query(
        "SELECT id FROM native_support_requests WHERE owner_id=$1 AND kind='deletion' AND reviewed_at IS NULL",
        [owner.id],
      );
      expect(queued.rows).toHaveLength(1);
      await db.query("DELETE FROM auth.users WHERE id=$1", [owner.id]);
      const left = 1 - index;
      expect(
        (
          await db.query(`SELECT
        (SELECT count(*)::int FROM native_support_requests) tickets,
        (SELECT count(*)::int FROM native_guest_drafts) drafts,
        (SELECT count(owner_id)::int FROM native_store_accounts) linked,
        (SELECT count(*)::int FROM native_store_receipts) receipts`)
        ).rows[0],
      ).toEqual({
        tickets: left,
        drafts: left,
        linked: left,
        receipts: 2,
      });
    }
    await db.exec("set role authenticated");
    await expect(
      db.query("select issue_native_signup('a','b')"),
    ).rejects.toThrow(/permission denied/);
  } finally {
    await db.close();
  }
}, 30000);
