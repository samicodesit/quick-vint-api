import { readFileSync as file } from "node:fs";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { it } from "vitest";
it("preserves old trials, enforces new allowances and settles only delivered backs", async () => {
  const db = new PGlite(),
    run = async (s: string) => {
      await db.exec(s);
    },
    load = (n: string) => file("migrations/" + n + ".sql", "utf8");
  await run(`create role anon;create role authenticated;create role service_role;
create schema auth;create table auth.users(id uuid primary key);
create table profiles(id uuid primary key,stripe_subscription_id text,subscription_status text default 'free',subscription_tier text default 'free',custom_daily_limit int,custom_limit_expires_at timestamptz,paid_access_expires_at timestamptz,api_calls_this_month int default 0,last_api_call_reset date,email_subscribed boolean,current_period_end timestamptz,free_lifetime_generations_used int default 0,pack_credits int default 0,created_at timestamptz default now());
create table system_settings(key text,value text);
create table daily_stats(date text primary key,estimated_cost numeric,total_api_calls int,created_at timestamptz,updated_at timestamptz);
create table rate_limits(id serial,key text,user_id uuid,count int,window_type text,expires_at timestamptz,created_at timestamptz,updated_at timestamptz);
create table credit_ledger(id uuid primary key default gen_random_uuid(),stripe_session_id text unique,user_id uuid,type text,delta int,balance_after int,metadata jsonb);
create table user_models(id uuid primary key,user_id uuid,state text);
create table user_model_settings(user_id uuid,enabled boolean,erasing boolean);
create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit int,allowed_mime_types text[]);`);
  await run(
    load("2026-06-20_atomic_generation_reservation").replace(
      "CREATE EXTENSION IF NOT EXISTS pgcrypto;",
      "",
    ),
  );
  const entitlement = load("2026-06-13_pricing_entitlements");
  await run(
    "BEGIN;" +
      entitlement.slice(
        entitlement.indexOf("CREATE OR REPLACE FUNCTION grant_credit_pack("),
      ),
  );
  await run(load("2026-08-23_paid_entitlement_reservation"));
  await run(load("2026-08-23_paid_invoice_usage_periods"));
  await run(load("2026-11-01_listing_model_photos"));
  await run(
    load("2026-11-08_free_trial_ip_quota").split(
      "CREATE FUNCTION public.cleanup_expired",
    )[0] + "\nCOMMIT;",
  );
  await run(load("2026-11-18_photo_metrics_ack"));
  await run(load("2026-11-18_photo_source_allowance"));
  await run(load("2026-12-21_guest_first_draft"));
  await run("insert into profiles(id) values(gen_random_uuid())");
  // The installed refund routine has Windows line endings.
  await run(
    "do $$ begin execute replace(pg_get_functiondef('public.refund_generation_reservation(uuid,text)'::regprocedure),chr(10),chr(13)||chr(10)); end $$;",
  );
  await run(load("2026-12-22_seller_plans"));
  const get = async (s: string) => {
    return (await db.query<{ answer: any }>("select " + s + " as answer"))
      .rows[0].answer;
  };
  assert.equal(await get("(select free_trial_limit from profiles)"), 5);
  const u = "'00000000-0000-4000-8000-000000000001'";
  await run(
    `insert into auth.users values(${u});insert into profiles(id) values(${u}); insert into user_models values(gen_random_uuid(),${u},'ready');insert into user_model_settings values(${u},true,false);`,
  );
  await run(
    `grant select, update on profiles to authenticated; set role authenticated; update profiles set email_subscribed=false where id=${u}`,
  );
  await assert.rejects(
    run(`update profiles set subscription_tier='pro' where id=${u}`),
    /Server managed/,
  );
  await assert.rejects(
    run(`update profiles set pack_credits=100 where id=${u}`),
    /Server managed/,
  );
  await run("reset role");
  assert.equal(
    await get(
      "has_function_privilege('authenticated','public.commit_generation_reservation(uuid)','execute')",
    ),
    false,
  );
  for (const fn of [
    "grant_credit_pack(uuid,text,integer,jsonb)",
    "consume_pack_credit(uuid,jsonb)",
  ]) {
    for (const role of ["anon", "authenticated", "service_role"])
      assert.equal(
        await get(`has_function_privilege('${role}','public.${fn}','execute')`),
        role === "service_role",
      );
  }
  for (const n of [10, 30]) {
    const grant = () => get(`grant_credit_pack(${u},'cs_test_${n}',${n})`);
    assert.equal(await grant(), n);
    assert.equal(await grant(), n);
    await run(`update profiles set pack_credits=0 where id=${u}`);
  }
  const reserve = (t: string) =>
    get(
      `reserve_generation_request_for_current_status(${u},'current','${t}',900,2,20,5,false)`,
    );
  const ip = "a".repeat(64);
  await run(`set request.headers = '{"x-autolister-free-trial-ip":"${ip}"}';
    insert into free_trial_ip_usage(ip_key,used) values('${ip}',1)`);
  assert.equal((await reserve("free")).code, "free_lifetime_limit");
  await run("reset request.headers");
  assert.equal((await reserve("free")).allowed, true);
  assert.equal((await reserve("free")).code, "free_lifetime_limit");
  await run(
    `update profiles set subscription_status='active', subscription_tier='starter',seller_interval='annual',current_period_end=now()+interval '1 year',api_calls_this_month=29 where id=${u}`,
  );
  assert.equal((await reserve("starter")).allowed, true);
  assert.equal((await reserve("starter")).code, "monthly_limit");
  // Simulate time passing without changing the paid invoice or its annual end date.
  await run(`alter table profiles disable trigger seller_profile_guard;
    update profiles set seller_reset_at=now()-interval '1 minute', current_period_end=now()+interval '10 months' where id=${u};
    alter table profiles enable trigger seller_profile_guard`);
  const used = () =>
    get(`(select api_calls_this_month from profiles where id=${u})`);
  assert.equal((await reserve("starter")).allowed, true);
  assert.equal(await used(), 1);
  assert.equal(
    await get(
      `(select seller_reset_at>now() and seller_reset_at<=now()+interval '1 month 1 day' from profiles where id=${u})`,
    ),
    true,
  );
  assert.equal((await reserve("starter")).allowed, true);
  assert.equal(await used(), 2);
  // Isolate the compatibility scenarios from the subsequent burst and
  // renewal counters in this in-memory database.
  await run("begin");
  const photoAction = (action: string, input: object) =>
    get(`listing_photo_mutate(${u},'${action}','${JSON.stringify(input)}')`);
  const legacy = {
    fingerprint: "old-text",
    legacyPair: true,
    sources: ["item.jpg"],
  };
  const admitted = await reserve("starter");
  await get(`commit_generation_reservation('${admitted.reservationId}')`);
  const original = await photoAction("create", {
    // A worker still on the previous deployment sends neither mode flag.
    fingerprint: legacy.fingerprint,
    sources: legacy.sources,
    generationId: admitted.reservationId,
  });
  assert.equal(original.payload.includeBack, undefined);
  assert.equal(original.payload.backReservation, undefined);
  // An upgrade while the worker is queued must not change its output or
  // reserve another credit. The former admission RPC also omitted this flag.
  const reopened = await photoAction("admit", {
    fingerprint: legacy.fingerprint,
    sources: legacy.sources,
  });
  assert.equal(reopened.id, original.id);
  assert.equal(reopened.payload.includeBack, undefined);
  assert.equal(await used(), 3);
  const originalLease = await photoAction("claim", { id: original.id });
  assert.equal(
    (
      await photoAction("create", {
        ...legacy,
        generationId: admitted.reservationId,
      })
    ).state,
    "running",
  );
  await photoAction("save", {
    id: original.id,
    lease: originalLease.lease_token,
    state: "ready",
    payload: {
      primary: { state: "ready", key: "p.jpg" },
      secondary: { state: "ready", key: "s.jpg" },
    },
  });
  assert.equal(await used(), 3);

  const oldOnly = {
    ...legacy,
    fingerprint: "old-only",
    limits: {
      pricingLimitsMode: "current",
      effectiveTier: "starter",
      burstLimit: 20,
      freeLifetimeLimit: 1,
    },
  };
  const pair = await photoAction("admit", oldOnly);
  assert.equal(pair.payload.includeBack, undefined);
  assert.equal(pair.payload.backReservation, undefined);
  const lease = await photoAction("claim", { id: pair.id });
  const half = await photoAction("save", {
    id: pair.id,
    lease: lease.lease_token,
    payload: { secondary: { state: "ready", key: "s.jpg" } },
  });
  assert.equal(half.state, "running");
  assert.equal(
    await get(
      `(select status from generation_reservations where id='${pair.generation_id}')`,
    ),
    "committed",
  );
  await photoAction("save", {
    id: pair.id,
    lease: lease.lease_token,
    state: "failed",
    payload: {},
  });
  await photoAction("retry", { id: pair.id });
  const upgrade = await photoAction("admit", { ...oldOnly, legacyPair: false });
  assert.equal(upgrade.id, pair.id);
  assert.equal(upgrade.payload.includeBack, undefined);
  assert.equal(upgrade.retry_count, 1);
  const second = await photoAction("claim", { id: pair.id });
  await photoAction("save", {
    id: pair.id,
    lease: second.lease_token,
    payload: { primary: { state: "ready", key: "p.jpg" } },
  });
  const completed = await photoAction("save", {
    id: pair.id,
    lease: second.lease_token,
    state: "ready",
    payload: {},
  });
  assert.equal(completed.payload.secondary.key, "s.jpg");
  assert.equal(completed.payload.primary.key, "p.jpg");
  assert.equal((await photoAction("admit", oldOnly)).id, pair.id);
  assert.equal(await used(), 4);
  const modern = { ...oldOnly, fingerprint: "modern-only", legacyPair: false };
  const single = await photoAction("admit", modern);
  assert.equal(single.payload.includeBack, false);
  const oldBrowser = () =>
    photoAction("admit", { ...modern, legacyPair: true });
  assert.equal((await oldBrowser()).code, "photo_already_admitted");
  assert.equal((await photoAction("admit", modern)).id, single.id);
  const singleLease = await photoAction("claim", { id: single.id });
  await photoAction("save", {
    id: single.id,
    lease: singleLease.lease_token,
    payload: { primary: { state: "ready", key: "p.jpg" } },
  });
  assert.equal((await oldBrowser()).code, "photo_already_admitted");
  assert.equal(await used(), 5);
  // The downgrade guard is specific to the exact user, model and source.
  const unrelated = await photoAction("admit", {
    sources: oldOnly.sources,
    limits: oldOnly.limits,
    fingerprint: "another-listing",
  });
  assert.ok(unrelated.id);
  assert.equal(unrelated.payload.includeBack, undefined);
  assert.equal(await used(), 6);
  await photoAction("cancel", { id: unrelated.id });
  await run("rollback");

  // Repeat the paid batch path at the monthly boundary. Each scenario
  // starts with only the indicated pack credits left and a pending text hold.
  for (const outcome of [
    "pair",
    "last credit",
    "no rear",
    "rejected",
    "cancelled",
    "failed",
    "skipped",
    "text refund",
    "missing key",
    "duplicate key",
  ]) {
    await run("begin");
    const credits = outcome === "last credit" ? 1 : 2;
    await run(
      `update profiles set seller_interval='monthly',api_calls_this_month=25,pack_credits=${credits} where id=${u}`,
    );
    const balance = () =>
      get(`(select pack_credits from profiles where id=${u})`);
    const text = await reserve("starter");
    assert.equal(text.allowed, true);
    const request = {
      fingerprint: "draft-1:back",
      generationId: text.reservationId,
      includeBack: true,
      limits: oldOnly.limits,
      sources: ["front.jpg", "rear.jpg"],
    };
    const job = await photoAction("create", request);
    const id = job.id;
    assert.equal(job.payload.includeBack, credits === 2);
    assert.equal(job.payload.backUnavailable, credits === 1);
    assert.equal((await photoAction("create", request)).id, id);
    assert.equal(await balance(), 0);
    assert.equal((await reserve("starter")).allowed, false);
    const state = () => photoAction("get", { id });
    const back = job.payload.backReservation;
    const backStatus = () =>
      get(`(select status from generation_reservations where id='${back}')`);
    if (back) assert.equal(await backStatus(), "pending");
    else assert.equal(credits, 1);
    if (outcome === "text refund")
      await get(
        `refund_generation_reservation('${text.reservationId}','batch_failed')`,
      );
    else await get(`commit_generation_reservation('${text.reservationId}')`);
    if (outcome === "cancelled") await photoAction("cancel", { id });
    else {
      const { lease_token: lease } = await photoAction("claim", { id });
      if (outcome === "skipped" || outcome === "failed") {
        await photoAction("save", { id, lease, state: outcome, payload: {} });
      } else {
        await photoAction("save", {
          id,
          lease,
          payload: { primary: { state: "ready", key: "p.jpg" } },
        });
        if (credits === 2 && outcome !== "no rear") {
          const secondary =
            outcome === "rejected"
              ? { state: "failed" }
              : {
                  state: "ready",
                  key:
                    outcome === "missing key"
                      ? ""
                      : outcome === "duplicate key"
                        ? "p.jpg"
                        : "s.jpg",
                };
          await photoAction("save", { id, lease, payload: { secondary } });
        }
        if (back) assert.equal(await backStatus(), "pending");
        await photoAction("save", { id, lease, state: "ready", payload: {} });
      }
    }
    const settled = await state();
    const pairDelivered = outcome === "pair";
    assert.equal(settled.payload.includeBack, pairDelivered, outcome);
    assert.equal(settled.payload.backUnavailable, !pairDelivered, outcome);
    if (!pairDelivered) assert.equal(settled.payload.secondary, undefined);
    if (back)
      assert.equal(
        await backStatus(),
        pairDelivered ? "committed" : "refunded",
      );
    if (outcome === "failed") {
      const retry = await photoAction("retry", { id });
      assert.equal(retry.payload.includeBack, false);
      assert.equal(retry.payload.backReservation, undefined);
    }
    assert.equal((await photoAction("create", request)).id, id, outcome);
    assert.equal(await used(), 25);
    assert.equal(
      await balance(),
      credits - Number(outcome !== "text refund") - Number(pairDelivered),
      outcome,
    );
    if (outcome === "cancelled") {
      const next = await reserve("starter");
      assert.equal(next.allowed, true);
      const fresh = await photoAction("create", {
        ...request,
        generationId: next.reservationId,
      });
      assert.notEqual(fresh.id, id);
      assert.equal(fresh.payload.backUnavailable, true);
    }
    await run("rollback");
  }
  for (const ok of [true, false]) {
    const before = await used();
    const r = await reserve("starter");
    assert.equal(
      await get(`commit_generation_reservation('${r.reservationId}')`),
      true,
    );
    const input = {
      fingerprint: r.reservationId,
      generationId: r.reservationId,
      includeBack: true,
      limits: {
        effectiveTier: "starter",
        pricingLimitsMode: "current",
        burstLimit: 20,
        freeLifetimeLimit: 1,
      },
    };
    const create = () =>
      get(`listing_photo_mutate(${u},'create','${JSON.stringify(input)}')`);
    const j = await create();
    assert.equal(j.id, (await create()).id);
    assert.equal(j.payload.includeBack, true);
    assert.equal(await used(), before + 2);
    await run(
      `update listing_photo_jobs set state='ready',payload=payload||'{"primary":{"state":"ready","key":"front.jpg"},"secondary":{"state":"${ok ? "ready" : "failed"}","key":"back.jpg"}}' where id='${j.id}'`,
    );
    assert.equal(await used(), before + (ok ? 2 : 1));
    assert.equal(
      await get(
        `(select status from generation_reservations where id='${j.payload.backReservation}')`,
      ),
      ok ? "committed" : "refunded",
    );
  }
  assert.equal(
    await get(
      "(seller_boundary('2028-03-31 00:00+00','2028-02-01 00:00+00') AT TIME ZONE 'UTC')::date::text",
    ),
    "2028-02-29",
  );

  // An unsafe candidate is terminal. Return the original hold on the first attempt.
  {
    const before = await used();
    const photo = (action: string, data: object) =>
      get(
        "listing_photo_mutate(" +
          u +
          ",'" +
          action +
          "','" +
          JSON.stringify(data) +
          "')",
      );
    const job = await photo("admit", {
      fingerprint: "native-v1:blocked:single",
      legacyPair: false,
      sources: ["item.jpg"],
      limits: {
        pricingLimitsMode: "current",
        effectiveTier: "starter",
        burstLimit: 20,
        freeLifetimeLimit: 1,
      },
    });
    const work = await photo("claim", { id: job.id });
    const input = { id: job.id, lease: work.lease_token };
    await photo("save", { ...input, payload: { plan: { eligible: true } } });
    assert.equal(await used(), before + 1);
    const blocked = await photo("save", {
      ...input,
      payload: {},
      state: "skipped",
      errorCode: "unsafe_result",
    });
    assert.equal(blocked.error_code, "unsafe_result");
    assert.equal(await used(), before);
    assert.equal((await photo("retry", { id: job.id })).state, "skipped");
    assert.equal(await photo("claim", { id: job.id }), null);
  }
  // Photo-only jobs reserve once, even when the seller retries.
  for (const succeeds of [true, false]) {
    const before = await used();
    const photo = (action: string, data: object) =>
      get(`listing_photo_mutate(${u},'${action}','${JSON.stringify(data)}')`);
    const job = await photo("admit", {
      fingerprint: "photo-" + succeeds,
      legacyPair: false,
      sources: ["item.jpg"],
      limits: {
        pricingLimitsMode: "current",
        effectiveTier: "starter",
        burstLimit: 20,
        freeLifetimeLimit: 1,
      },
    });
    const id = job.id;
    const status = () =>
      get(
        `(select status from generation_reservations where id='${job.generation_id}')`,
      );
    const first = await photo("claim", { id });
    await photo("save", {
      id,
      lease: first.lease_token,
      payload: { plan: { eligible: true } },
    });
    assert.equal(await status(), "pending");
    await photo("save", {
      id,
      lease: first.lease_token,
      payload: {},
      state: "failed",
    });
    await photo("retry", { id });
    assert.equal((await photo("retry", { id })).retry_count, 1);
    assert.equal(await used(), before + 1);
    const retry = await photo("claim", { id });
    const result = await photo("save", {
      id,
      lease: retry.lease_token,
      ...(succeeds
        ? { payload: { primary: { state: "ready", key: "primary.jpg" } } }
        : { payload: {}, state: "failed" }),
    });
    assert.equal(result.state, succeeds ? "ready" : "failed");
    assert.equal(await status(), succeeds ? "committed" : "refunded");
    assert.equal(await used(), before + Number(succeeds));
  }

  // Reserve the last monthly credit for a back. A concurrent listing uses a
  // pack, then the back fails. The refunded plan credit must be spendable.
  await run(`update profiles set seller_interval='monthly', api_calls_this_month=23,
    pack_credits=1 where id=${u}`);
  const front = await reserve("starter");
  await get(`commit_generation_reservation('${front.reservationId}')`);
  const job = await get(
    `listing_photo_mutate(${u},'create','${JSON.stringify({
      generationId: front.reservationId,
      fingerprint: front.reservationId,
      includeBack: true,
      limits: {
        effectiveTier: "starter",
        pricingLimitsMode: "current",
        burstLimit: 20,
      },
    })}')`,
  );
  assert.equal(job.payload.includeBack, true);
  assert.equal(await used(), 25);
  const extra = await reserve("starter");
  assert.equal(extra.remainingRequests.packCredits, 0);
  await get(`commit_generation_reservation('${extra.reservationId}')`);
  await run(
    `update listing_photo_jobs set state='failed' where id='${job.id}'`,
  );
  assert.equal(await used(), 24);
  assert.equal((await reserve("starter")).allowed, true);
  assert.equal((await reserve("starter")).code, "monthly_limit");
  // A pending operation can resolve after a paid renewal. Only the original
  // period is refundable, but a reserved pack credit must always be returned.
  await run(`update profiles set stripe_subscription_id='sub_one',
    seller_interval='monthly',current_period_end=now()+interval '1 month',
    api_calls_this_month=24,pack_credits=1 where id=${u}`);
  const oldPlan = await reserve("starter");
  const oldPack = await reserve("starter");
  assert.equal(await used(), 25);
  assert.equal(
    await get(
      `(select counted_month from generation_reservations where id='${oldPack.reservationId}')`,
    ),
    false,
  );
  const reset = () =>
    get(
      `reset_monthly_usage_for_paid_invoice(${u},'sub_one','in_renewal',now()::date+interval '2 months')`,
    );
  assert.equal((await reset()).reset, true);
  assert.equal((await reserve("starter")).allowed, true);
  assert.equal((await reset()).reset, false);
  for (const old of [oldPlan, oldPack]) {
    const refund = () =>
      get(
        `refund_generation_reservation('${old.reservationId}','late_failure')`,
      );
    assert.equal(await refund(), true);
    assert.equal(await refund(), false);
    assert.equal(await used(), 1);
  }
  assert.equal(
    await get(`(select pack_credits from profiles where id=${u})`),
    1,
  );
  await db.close();
}, 30000);
