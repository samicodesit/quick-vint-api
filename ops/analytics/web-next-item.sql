-- Observed signed-in web workspace actions over the last 14 days, UTC.
-- One tap can start one next-item journey. Failed uploads, abandoning the composer,
-- and regenerating the source draft cannot supply a distinct item receipt.
WITH bounds AS (
  SELECT now() - interval '14 days' AS since, now() AS until
), logs AS MATERIALIZED (
  SELECT l.user_id, l.id, l.created_at, l.endpoint, l.full_request_body AS b
  FROM public.api_logs l JOIN auth.users u ON u.id = l.user_id CROSS JOIN bounds
  WHERE l.created_at >= since AND l.created_at < until
    AND l.endpoint IN ('/event/web_draft_workspace_action','/api/generate','/api/generation-result')
    AND coalesce(u.email,'') !~* '(@autolister[.]app$|[+]qa[-_]|^samicodesit.*@gmail[.]com$)'
    AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=l.user_id
      AND coalesce((to_jsonb(p)->>'is_admin')::boolean,false))
), events AS (
  SELECT DISTINCT ON (user_id,b->>'transportEventId') user_id, b->'context'->>'target' AS action,
    b->'context'->>'workspaceItemId' AS item, b->'context'->>'operationId' AS op,
    b->'context'->>'webSessionId' AS visit, (b->>'occurredAt')::timestamptz AS at
  FROM logs WHERE endpoint='/event/web_draft_workspace_action' AND b->>'source'='mobile_web'
  ORDER BY user_id,b->>'transportEventId',created_at,id
), requests AS (
  SELECT user_id,b->>'requestId' AS request,
    max(b->>'workspaceItemId') FILTER (WHERE endpoint='/api/generate') AS item,
    min(created_at) FILTER (WHERE b->>'generationCommitted'='true') AS committed
  FROM logs WHERE b->>'client'='mobile_web' AND b->>'requestId' IS NOT NULL
  GROUP BY 1,2
), generated_items AS (
  SELECT user_id,item,min(committed) AS committed FROM requests
  WHERE item IS NOT NULL AND committed IS NOT NULL GROUP BY user_id,item
), taps AS (
  SELECT DISTINCT ON (user_id,op) user_id,op,item,at FROM events
  WHERE action='add_next_item' ORDER BY user_id,op,at
), outcomes AS (
  SELECT t.user_id,t.op,t.at,min(s.at) AS first_photo,min(g.committed) AS first_generation
  FROM taps t LEFT JOIN events s ON s.user_id=t.user_id AND s.op=t.op
    AND s.action='next_item_photos_saved' AND s.item<>t.item
  LEFT JOIN generated_items g ON g.user_id=s.user_id AND g.item=s.item
  GROUP BY t.user_id,t.op,t.at
)
SELECT since,until,
  (SELECT count(DISTINCT user_id) FROM events WHERE action='add_next_shown') AS sellers_shown_next,
  (SELECT count(DISTINCT user_id) FROM taps) AS sellers_tapping_next,
  (SELECT count(DISTINCT (user_id,item)) FROM events WHERE action='add_next_shown') AS distinct_items_shown_next,
  (SELECT count(*) FROM outcomes) AS next_taps,
  (SELECT count(first_photo) FROM outcomes) AS taps_linked_to_next_item_photo,
  (SELECT count(*) FROM outcomes WHERE first_photo IS NOT NULL AND first_generation IS NULL) AS photographed_without_linked_generation_yet,
  (SELECT count(*) FROM outcomes WHERE at<=until-interval '24 hours') AS mature_24h_taps,
  (SELECT count(*) FROM outcomes WHERE at<=until-interval '24 hours' AND first_generation BETWEEN at AND at+interval '24 hours') AS next_draft_24h,
  (SELECT count(*) FROM outcomes WHERE at<=until-interval '7 days') AS mature_7d_taps,
  (SELECT count(*) FROM outcomes WHERE at<=until-interval '7 days' AND first_generation BETWEEN at AND at+interval '7 days') AS next_draft_7d,
  (SELECT count(DISTINCT (user_id,item)) FROM events WHERE action='mark_as_listed') AS distinct_items_marked_listed,
  (SELECT count(DISTINCT (user_id,visit)) FROM events WHERE action='usage_meter_shown' AND visit IS NOT NULL) AS meter_exposed_visits,
  (SELECT count(DISTINCT (user_id,visit)) FROM events WHERE action='usage_meter_get_more' AND visit IS NOT NULL) AS meter_get_more_visits
FROM bounds;
