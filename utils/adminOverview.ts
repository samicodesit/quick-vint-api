import { supabase } from "./supabaseClient";
import { redact } from "./incidents/contract";
import {
  legacyCheckouts,
  summarizeSales,
  type PaidGuestPack,
  type SaleEvent,
} from "./adminSales";

const hour = 3_600_000;
const day = 24 * hour;
const iso = (ms: number) => new Date(ms).toISOString();
const head = { count: "exact", head: true } as const;

type Result = { error: unknown; count: number | null };

async function exact(query: PromiseLike<Result>) {
  const { count, error } = await query;
  if (error || count == null) throw new Error("Count unavailable");
  return count;
}

// PostgREST may cap a page below the requested size. Only publish full totals.
async function rows<T>(
  page: (
    start: number,
    end: number,
  ) => PromiseLike<Result & { data: T[] | null }>,
  maxRows = Infinity,
) {
  const result: T[] = [];
  let total: number | null = null;
  do {
    const { data, error, count } = await page(
      result.length,
      result.length + 999,
    );
    if (error || !data || count == null || (total != null && count !== total))
      throw new Error("Incomplete overview");
    if (count > maxRows) throw new Error("Overview limit reached");
    total = count;
    if (!data.length && total > result.length)
      throw new Error("Missing overview page");
    result.push(...data);
  } while (result.length < total);
  return result;
}

const periods = [30, 60, 180, 360];
const minute = 60_000;
function recentCounts(times: number[], now: number) {
  return Object.fromEntries(
    periods.map((n) => [
      n,
      times.filter((at) => at >= now - n * minute).length,
    ]),
  );
}

async function guestDrafts(now: number) {
  const attempts = await rows<{ started: string; state: string }>(
    (start, end) =>
      supabase
        .from("first_draft_attempts")
        .select("started,state", { count: "exact" })
        .gte("started", iso(now - 2 * day))
        .lt("started", iso(now))
        .order("started", { ascending: false })
        .order("receipt")
        .range(start, end),
  );
  const summary = {
    started: 0,
    previousStarted: 0,
    completed: 0,
    previousCompleted: 0,
    claimed: 0,
    pending: 0,
    failed: 0,
    hourly: Array<number>(24).fill(0),
    recent: [] as { at: string; state: string }[],
  };
  for (const { started, state } of attempts) {
    const at = Date.parse(started);
    const completed = state === "complete" || state === "claimed";
    if (at < now - day) {
      summary.previousStarted++;
      if (completed) summary.previousCompleted++;
      continue;
    }
    summary.started++;
    if (summary.recent.length < 10) summary.recent.push({ at: iso(at), state });
    if (state === "pending") summary.pending++;
    if (state === "failed") summary.failed++;
    // Claiming changes the state on the same successful draft.
    if (state === "claimed") summary.claimed++;
    if (completed) {
      summary.completed++;
      summary.hourly[Math.floor((at - (now - day)) / hour)]++;
    }
  }
  return {
    ...summary,
    recentStarted: recentCounts(
      attempts.map((row) => Date.parse(row.started)),
      now,
    ),
  };
}

async function memberDrafts(now: number) {
  // Both series bucket successful drafts by start time. The existing
  // (status, created_at) index keeps reads within this two-day window.
  const reservations = await rows<{ created_at: string; user_id: string }>(
    (start, end) =>
      supabase
        .from("generation_reservations")
        .select("created_at,user_id", { count: "exact" })
        .eq("status", "committed")
        .gte("created_at", iso(now - 2 * day))
        .lt("created_at", iso(now))
        .order("created_at")
        .order("id")
        .range(start, end),
  );
  const hourly = Array<number>(24).fill(0);
  const users = new Set<string>();
  let previousCompleted = 0;
  for (const { created_at, user_id } of reservations) {
    const at = Date.parse(created_at);
    if (at < now - day) {
      previousCompleted++;
      continue;
    }
    users.add(user_id);
    hourly[Math.floor((at - (now - day)) / hour)]++;
  }
  return {
    recentCompleted: recentCounts(
      reservations.map((row) => Date.parse(row.created_at)),
      now,
    ),
    completed: reservations.length - previousCompleted,
    previousCompleted,
    active: users.size,
    hourly,
  };
}

type TrafficEvent = {
  endpoint: string;
  created_at: string;
  occurred: string | null;
  page: string | null;
  source: string;
  channel: string | null;
  step: string | null;
  visitor: string | null;
  visit: string | null;
  bot: boolean | null;
};

const trafficFields = [
  "endpoint",
  "created_at",
  "occurred:full_request_body->occurredAt",
  "page:full_request_body->page",
  "source:full_request_body->source",
  "channel:full_request_body->context->visitSource",
  "step:full_request_body->context->entryPoint",
  "visitor:full_request_body->context->analyticsClientId",
  "visit:full_request_body->context->webSessionId",
  "bot:full_request_body->automatedTraffic",
].join(",");

type Rank = { label: string; views: number; clicks: number };
function increment(map: Map<string, Rank>, label: string, view: boolean) {
  const row = map.get(label) || { label, views: 0, clicks: 0 };
  if (view) row.views++;
  else row.clicks++;
  map.set(label, row);
}
function sorted(map: Map<string, Rank>) {
  return [...map.values()]
    .sort(
      (a, b) =>
        b.views - a.views ||
        b.clicks - a.clicks ||
        a.label.localeCompare(b.label),
    )
    .slice(0, 10);
}

// One narrow, time-bounded read for every range. Never fetch full log bodies,
// or return page queries, referrers, IPs, browser IDs or raw events to the UI.
async function websiteTraffic(now: number) {
  const events = await rows<TrafficEvent>(
    (start, end) =>
      supabase
        .from("api_logs")
        .select(trafficFields, { count: "exact" })
        .in("endpoint", [
          "/event/site_page_view",
          "/event/web_app_view",
          "/event/chrome_store_click",
          "/event/web_app_click",
          "/event/first_draft_step",
        ])
        .gte("created_at", iso(now - 6 * hour))
        .lt("created_at", iso(now))
        .order("created_at")
        .order("id")
        .range(start, end)
        .returns<TrafficEvent[]>(),
    5000,
  );
  const sources = new Map<string, string>();
  const hits = events
    .map((row) => {
      const recorded = Date.parse(row.created_at);
      const occurred = Date.parse(row.occurred || "");
      return {
        ...row,
        at: Number.isFinite(occurred) ? Math.min(occurred, recorded) : recorded,
      };
    })
    .filter(
      (row) =>
        !row.bot &&
        row.at >= now - 6 * hour &&
        (row.endpoint === "/event/web_app_view" ||
        row.endpoint === "/event/first_draft_step"
          ? row.source === "mobile_web"
          : row.source === "website" ||
            (row.endpoint === "/event/chrome_store_click" &&
              row.source === "mobile_web")),
    )
    .sort((a, b) => a.at - b.at)
    .map((row) => {
      const view = row.endpoint.endsWith("_view");
      const page =
        row.source === "mobile_web"
          ? "/app"
          : String(row.page || "")
              .split(/[?#]/)[0]
              .replace(/(.+)\/$/, "$1");
      const label = /^\/[a-z0-9_/-]{0,179}$/i.test(page)
        ? page
        : "Unknown page";
      const key =
        row.visit && row.visitor ? row.visitor + ":" + row.visit : null;
      const channel =
        typeof row.channel === "string" && /^[a-z_]{1,24}$/.test(row.channel)
          ? row.channel
          : "unknown";
      if (
        key &&
        view &&
        (!sources.has(key) ||
          !["internal", "direct", "unknown"].includes(channel))
      )
        sources.set(key, channel);
      return {
        at: row.at,
        page: label,
        visitor: row.visitor,
        trial:
          row.endpoint === "/event/first_draft_step"
            ? row.step || "unknown"
            : null,
        view,
        store: row.endpoint === "/event/chrome_store_click",
        channel: (key && sources.get(key)) || channel,
      };
    });
  return Object.fromEntries(
    periods.map((n) => {
      const start = now - n * minute;
      const visitors = new Set<string>();
      const reddit = new Set<string>();
      const tried = new Set<string>();
      const ready = new Set<string>();
      const pages = new Map<string, Rank>(),
        channels = new Map<string, Rank>();
      const buckets = Array<number>(n === 30 ? 15 : 12).fill(0);
      let views = 0,
        app = 0,
        store = 0,
        unidentified = 0;
      for (const hit of hits) {
        if (hit.at < start) continue;
        if (hit.channel === "reddit_paid" && hit.visitor) {
          if (hit.view) reddit.add(hit.visitor);
          if (reddit.has(hit.visitor)) {
            if (hit.trial === "requested") tried.add(hit.visitor);
            if (hit.trial === "ready") ready.add(hit.visitor);
          }
        }
        if (hit.trial) continue;
        if (hit.view) {
          views++;
          if (hit.visitor) visitors.add(hit.visitor);
          else unidentified++;
          buckets[
            Math.floor(((hit.at - start) * buckets.length) / (n * minute))
          ]++;
        } else if (hit.store) store++;
        else app++;
        increment(pages, hit.page, hit.view);
        increment(channels, hit.channel, hit.view);
      }
      return [
        n,
        {
          visitors: visitors.size,
          views,
          unidentified,
          app,
          store,
          buckets,
          reddit: {
            visitors: reddit.size,
            tried: tried.size,
            ready: ready.size,
          },
          pages: sorted(pages),
          sources: sorted(channels),
        },
      ];
    }),
  );
}

export async function feedbackPage(now: number, pending: boolean, offset = 0) {
  // Pending replies stay in the review queue even after the history window.
  const query = supabase
    .from("web_paywall_feedback")
    .select(
      "id,created_at,feedback,locale,source,owner_id,rewarded_at,dismissed_at",
      { count: "exact" },
    );
  if (pending) query.is("rewarded_at", null).is("dismissed_at", null);
  else
    query
      .gte("created_at", iso(now - 7 * day))
      .or("rewarded_at.not.is.null,dismissed_at.not.is.null");
  const { count, data, error } = await query
    .order("created_at", { ascending: false })
    .order("id")
    .range(offset, offset + 9);
  if (error || !data || count == null) throw new Error("Feedback unavailable");
  return {
    count,
    offset,
    recent: data.map((row) => ({
      ...(pending ? { id: row.id, canGrant: Boolean(row.owner_id) } : {}),
      at: row.created_at,
      source: row.source === "guest" ? "guest" : "member",
      locale: /^[a-z]{2}$/.test(row.locale) ? row.locale : "",
      status: row.rewarded_at
        ? "granted"
        : row.dismissed_at
          ? "dismissed"
          : "pending",
      text: redact(row.feedback, 1000).replace(
        /\+?\d(?:[ ().-]*\d){8,}/g,
        "[number]",
      ),
    })),
  };
}

async function dailySales(now: number) {
  const since = iso(now - day),
    until = iso(now);
  const [guests, events] = await Promise.all([
    rows<PaidGuestPack>(
      (start, end) =>
        supabase
          .from("guest_checkouts")
          .select("session_id,amount", { count: "exact" })
          .eq("billing_interval", "once")
          .gte("paid_at", since)
          .lt("paid_at", until)
          .order("paid_at")
          .order("session_id")
          .range(start, end),
      2000,
    ),
    rows<SaleEvent>(
      (start, end) =>
        supabase
          .from("billing_events")
          .select(
            [
              "event_type,stripe_invoice_id,stripe_subscription_id,status,billing_reason,currency",
              "live:raw_event->livemode,object_id:raw_event->>objectId",
              "amount_paid:raw_event->amount_paid,amount_total:raw_event->amount_total",
              "payment_status:raw_event->>payment_status,purchase_type:raw_event->>purchase_type",
            ].join(","),
            { count: "exact" },
          )
          .eq("source", "stripe_webhook")
          .in("event_type", [
            "invoice.payment_succeeded",
            "checkout.session.completed",
            "checkout.session.async_payment_succeeded",
          ])
          .gte("stripe_event_created_at", since)
          .lt("stripe_event_created_at", until)
          .order("stripe_event_created_at")
          .order("id")
          .range(start, end)
          .returns<SaleEvent[]>(),
      2000,
    ),
  ]);
  const legacy = legacyCheckouts(guests, events);
  const purchases = new Set<string>();
  // Keep the PostgREST URL bounded. stripe_session_id is unique and indexed.
  for (let i = 0; i < legacy.length; i += 40) {
    const batch = legacy.slice(i, i + 40);
    const matches = await rows<{ stripe_session_id: string }>(
      (start, end) =>
        supabase
          .from("credit_ledger")
          .select("stripe_session_id", { count: "exact" })
          .eq("type", "purchase")
          .in("stripe_session_id", batch)
          .order("stripe_session_id")
          .range(start, end),
      batch.length,
    );
    for (const match of matches) purchases.add(match.stripe_session_id);
  }
  return summarizeSales(guests, events, purchases);
}

// Guest orders include subscription checkouts. Never add this count to the
// sales breakdown, which already counts the corresponding Stripe invoices.
async function guestOrders(now: number) {
  return exact(
    supabase
      .from("guest_checkouts")
      .select("paid_at", head)
      .like("session_id", "cs\\_live\\_%")
      .gte("paid_at", iso(now - day))
      .lt("paid_at", iso(now)),
  );
}

async function guestConversion() {
  const { data, error } = await supabase.rpc("first_draft_conversion_stats");
  if (error || !data) return null;
  const { completed, paid, since } = data;
  if (
    !Number.isSafeInteger(completed) ||
    !Number.isSafeInteger(paid) ||
    paid < 0 ||
    paid > completed ||
    (since !== null &&
      (typeof since !== "string" || !Number.isFinite(Date.parse(since)))) ||
    (completed > 0 && !since)
  )
    return null;
  return { completed, paid, since };
}

async function lastDay(table: string, field: string, now: number) {
  const count = await exact(
    supabase
      .from(table)
      .select(field, head)
      .gte(field, iso(now - day))
      .lt(field, iso(now)),
  );
  return { count };
}

async function issuesInInbox(now: number) {
  // Match incident_list's open inbox, including acknowledged interruptions.
  const blocking = await exact(
    supabase
      .from("incident_groups")
      .select("severity", head)
      .eq("severity", "blocking")
      .in("status", ["open", "acknowledged"])
      .gte("last_seen", iso(now - day))
      .lt("last_seen", iso(now)),
  );
  return { blocking };
}

export async function getAdminOverview() {
  const now = Date.now();
  const unavailable = () => null;
  const [
    guest,
    guestOrders24h,
    guestConversionStats,
    members,
    signups,
    payments,
    issues,
    traffic,
    pending,
    reviewed,
  ] = await Promise.all([
    guestDrafts(now).catch(unavailable),
    guestOrders(now).catch(unavailable),
    guestConversion().catch(unavailable),
    memberDrafts(now).catch(unavailable),
    lastDay("profiles", "created_at", now).catch(unavailable),
    dailySales(now).catch(unavailable),
    issuesInInbox(now).catch(unavailable),
    websiteTraffic(now).catch(unavailable),
    feedbackPage(now, true).catch(unavailable),
    feedbackPage(now, false).catch(unavailable),
  ]);
  return {
    asOf: iso(now),
    guest,
    guestOrders24h,
    guestConversion: guestConversionStats,
    members,
    signups,
    payments,
    issues,
    traffic,
    feedback: { pending, reviewed },
  };
}
