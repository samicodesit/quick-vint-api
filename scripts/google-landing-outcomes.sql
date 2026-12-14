-- Read only. Override the UTC cutoff for repeatable comparisons.
-- The 28 mature signup days have a full 168 hours to observe outcomes.
-- The six more recent signup days show only the completed first 24 hours.
-- Set rollout to the actual release timestamp to exclude pre-release signups.
-- The language belongs to the public page, independent of the app language.
WITH settings AS (
  SELECT now() AS cutoff, NULL::timestamptz AS rollout
), accounts AS (
  SELECT p.id, p.stripe_customer_id AS customer, p.created_at AS signup,
         p.created_at + interval '168 hours' AS end7, u.landing_path,
         p.created_at <= s.cutoff - interval '168 hours' AS mature
  FROM profiles p
  JOIN user_attributions u ON u.user_id = p.id
  CROSS JOIN settings s
  WHERE p.created_at >= s.cutoff - interval '840 hours'
    AND (s.rollout IS NULL OR p.created_at >= s.rollout)
    AND p.created_at <= s.cutoff - interval '24 hours'
    AND p.role = 'user'
    AND p.email !~* '(autolister\.smoke|^samicodesit.*@gmail[.]com$|[+]qa[-_]|@autolister[.]app$|@example[.](org|com|test)$)'
    AND u.source = 'google' AND u.medium = 'search'
    AND u.campaign IS NULL AND u.content IS NULL
    AND u.referrer_host IN ('www.google.com','google.com')
    AND u.captured_at <= p.created_at
    AND u.claimed_at BETWEEN p.created_at AND p.created_at + interval '24 hours'
), receipts AS (
  SELECT a.id, coalesce(b.stripe_event_created_at,b.created_at) AS paid_at, 'subscription' AS kind
  FROM accounts a JOIN billing_events b ON b.stripe_customer_id = a.customer
  WHERE a.mature AND b.event_type = 'invoice.payment_succeeded' AND b.status = 'paid'
    AND b.currency = 'eur' AND b.stripe_subscription_id IS NOT NULL
    AND b.raw_event->>'livemode' = 'true' AND (b.raw_event->>'amount_paid')::integer > 0
  UNION ALL
  SELECT a.id, coalesce(b.stripe_event_created_at,l.created_at), 'pack'
  FROM accounts a JOIN credit_ledger l ON l.user_id = a.id
  JOIN billing_events b ON b.stripe_customer_id = a.customer AND b.raw_event->>'objectId' = l.stripe_session_id
  WHERE a.mature AND l.type = 'purchase' AND left(l.stripe_session_id,8) = 'cs_live_'
    AND l.metadata->>'pack_id' IS NOT NULL AND l.delta > 0
    AND b.event_type = 'checkout.session.completed' AND b.stripe_subscription_id IS NULL
    AND b.currency = 'eur' AND b.raw_event->>'livemode' = 'true'
    AND b.raw_event->>'payment_status' = 'paid' AND (b.raw_event->>'amount_total')::integer > 0
), first_pay AS (
  SELECT DISTINCT ON (id) id, paid_at, kind FROM receipts ORDER BY id, paid_at, kind
), drafts AS (
  SELECT a.id, min(r.committed_at) AS first_at, max(r.committed_at) AS last_at
  FROM accounts a JOIN generation_reservations r ON r.user_id = a.id
  WHERE r.status = 'committed' AND r.committed_at >= a.signup AND r.committed_at < a.end7
    AND NOT EXISTS (SELECT 1 FROM listing_photo_jobs j
                    WHERE j.generation_id = r.id::text AND j.payload->>'photoOnly' = 'true')
  GROUP BY a.id
)
SELECT CASE WHEN a.mature THEN '7d' ELSE '24h' END AS observation,
       coalesce(a.landing_path,'unknown') AS page,
       CASE WHEN a.landing_path IS NULL THEN 'unknown'
            ELSE coalesce(substring(a.landing_path FROM '^/(de|el|es|fr|it|nl|pl|pt)/'),'en') END AS language,
       count(*)::int AS signups,
       (count(*) FILTER (WHERE d.first_at < a.signup + interval '24 hours'))::int AS drafted_24h,
       CASE WHEN a.mature THEN count(d.first_at)::int END AS drafted_7d,
       CASE WHEN a.mature THEN (count(*) FILTER (WHERE b.kind = 'subscription'))::int END AS subscriptions,
       CASE WHEN a.mature THEN (count(*) FILTER (WHERE b.kind = 'pack'))::int END AS packs,
       CASE WHEN a.mature THEN count(b.id)::int END AS buyers,
       CASE WHEN a.mature THEN (count(*) FILTER (WHERE b.paid_at IS NOT NULL AND
         (d.last_at AT TIME ZONE 'UTC')::date > (greatest(d.first_at,b.paid_at) AT TIME ZONE 'UTC')::date
       ))::int END AS returning_buyers
FROM accounts a
LEFT JOIN drafts d ON d.id = a.id
LEFT JOIN first_pay b ON b.id = a.id AND b.paid_at >= a.signup AND b.paid_at < a.end7
GROUP BY a.mature, 2, 3
ORDER BY a.mature DESC, returning_buyers DESC, buyers DESC, signups DESC, page;
