import { PGlite } from "@electric-sql/pglite";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  GOOGLE_LANDING_PAGES,
  landingIdForUrl,
  googleLandingPath,
} from "../googleLanding";

it("round-trips each public page without collisions", () => {
  // IDs 1 through 105 can remain in older browser profiles for 180 days.
  // Additions are allowed. Never renumber or recycle a previous entry.
  const initialCatalog = Object.entries(GOOGLE_LANDING_PAGES)
    .filter(([, id]) => id <= 105)
    .sort((a, b) => a[1] - b[1])
    .map(([path, id]) => path + ":" + id)
    .join("\n");
  expect(createHash("sha256").update(initialCatalog).digest("hex")).toBe(
    "f6a7f90d15d102bc9db720c7eaf5db5434d286e8f5bbb77a3981dd3b0bc9e678",
  );
  const google = {
    source: "google",
    medium: "search",
    campaign: null,
    content: null,
    referrerHost: "google.com",
  };
  for (const [path, id] of Object.entries(GOOGLE_LANDING_PAGES)) {
    expect(id).toBeGreaterThan(0);
    expect(id).toBeLessThan(1000);
    expect(landingIdForUrl(new URL(path, "https://autolister.app/"))).toBe(id);
    expect(googleLandingPath(google, id)).toBe(path);
  }
  expect(GOOGLE_LANDING_PAGES["/"]).toBe(1);
  expect(GOOGLE_LANDING_PAGES["/it/vinted-photo-to-listing"]).toBe(2);
});

it("keeps historical claims separate and counts each mature Google buyer once", async () => {
  const db = new PGlite();
  const sql = (file: string) => readFileSync(file, "utf8");
  try {
    await db.exec(`
 CREATE TABLE profiles (id uuid primary key, n int, created_at timestamptz, role text, email text, stripe_customer_id text);
 CREATE TABLE billing_events (stripe_customer_id text, event_type text, status text, currency text, stripe_subscription_id text, stripe_event_created_at timestamptz, created_at timestamptz, raw_event jsonb);
 CREATE TABLE credit_ledger (user_id uuid, type text, stripe_session_id text, metadata jsonb, delta int, created_at timestamptz);
 CREATE TABLE generation_reservations (id text, user_id uuid, status text, committed_at timestamptz);
 CREATE TABLE listing_photo_jobs (generation_id text,payload jsonb);
 INSERT INTO profiles SELECT md5(n::text)::uuid,n, date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
 - interval '24 hours' * (CASE n WHEN 5 THEN 5 WHEN 6 THEN 36 WHEN 12 THEN 0 ELSE 10 END),
 CASE n WHEN 7 THEN 'admin' ELSE 'user' END,
 CASE n WHEN 8 THEN 'qa@example.org' ELSE n||'@seller.invalid' END,'cus'||n FROM generate_series(1,12) n;
 ${sql("migrations/2026-09-22_user_attributions.sql")}
 ${sql("migrations/2026-10-01_custom_attribution_sources.sql")}
 INSERT INTO user_attributions (user_id,source,medium,referrer_host,captured_at,claimed_at)
 SELECT id,CASE n WHEN 9 THEN 'unknown' ELSE 'google' END,'search','www.google.com',
 created_at + CASE n WHEN 10 THEN interval '1 minute' ELSE interval '0' END,
 created_at + CASE n WHEN 11 THEN interval '25 hours' ELSE interval '1 hour' END FROM profiles;
 `);
    const migration = sql("migrations/2026-12-14_google_landing_path.sql");
    await db.exec(migration);
    await db.exec(migration);
    expect(
      (
        await db.query(
          "SELECT relrowsecurity FROM pg_class WHERE relname='user_attributions'",
        )
      ).rows,
    ).toEqual([{ relrowsecurity: true }]);
    await expect(
      db.exec("UPDATE user_attributions SET landing_path = '/?query'"),
    ).rejects.toThrow();
    await db.exec(`
 UPDATE user_attributions SET landing_path = CASE WHEN n=3 THEN '/' WHEN n=5 THEN '/fr/' ELSE '/it/vinted-photo-to-listing' END
 FROM profiles WHERE user_id=id AND n IN (1,2,3,5);
 INSERT INTO generation_reservations SELECT n||'-'||h,id,'committed',created_at + h * interval '1 hour'
 FROM profiles JOIN (VALUES (1,1),(1,25),(2,25),(2,26),(3,2),(3,168),(4,3),(5,5)) AS t(k,h) ON k=n;
 INSERT INTO listing_photo_jobs VALUES ('3-2','{"photoOnly":true}');
 INSERT INTO billing_events SELECT stripe_customer_id,'invoice.payment_succeeded','paid','eur','sub',
 created_at + interval '4 hours', created_at, jsonb_build_object('amount_paid',399,'livemode',n<>3)
 FROM profiles WHERE n IN (1,2,3,5);
 INSERT INTO credit_ledger SELECT id,'purchase','cs_live_'||n,'{"pack_id":"small"}',5,created_at+interval '2 hours'
 FROM profiles WHERE n IN (2,3);
 INSERT INTO billing_events SELECT stripe_customer_id,'checkout.session.completed',NULL,'eur',NULL,
 created_at+interval '2 hours',created_at,jsonb_build_object('objectId','cs_live_'||n,'payment_status','paid','amount_total',599,'livemode',true)
 FROM profiles WHERE n IN (2,4);
 `);
    const report = sql("scripts/google-landing-outcomes.sql");
    const result = await db.query(report);
    expect(result.rows).toEqual([
      {
        observation: "7d",
        page: "/it/vinted-photo-to-listing",
        language: "it",
        signups: 2,
        drafted_24h: 1,
        drafted_7d: 2,
        subscriptions: 1,
        packs: 1,
        buyers: 2,
        returning_buyers: 1,
      },
      {
        observation: "7d",
        page: "/",
        language: "en",
        signups: 1,
        drafted_24h: 0,
        drafted_7d: 0,
        subscriptions: 0,
        packs: 0,
        buyers: 0,
        returning_buyers: 0,
      },
      {
        observation: "7d",
        page: "unknown",
        language: "unknown",
        signups: 1,
        drafted_24h: 1,
        drafted_7d: 1,
        subscriptions: 0,
        packs: 0,
        buyers: 0,
        returning_buyers: 0,
      },
      {
        observation: "24h",
        page: "/fr/",
        language: "fr",
        signups: 1,
        drafted_24h: 1,
        drafted_7d: null,
        subscriptions: null,
        packs: null,
        buyers: null,
        returning_buyers: null,
      },
    ]);
    const sinceLaunch = await db.query(
      report.replace(
        "NULL::timestamptz AS rollout",
        "now() - interval '7 days' AS rollout",
      ),
    );
    expect(sinceLaunch.rows).toEqual([result.rows[3]]);
  } finally {
    await db.close();
  }
}, 30000);
