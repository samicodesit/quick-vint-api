-- Requires direct guest checkout and an installed Auth admission trigger.
-- Empty test projects use scripts/native-preview/prerequisites.sql. Existing
-- live databases retain the trigger installed by the live guest pack migration.
BEGIN;
SET LOCAL lock_timeout='250ms';

-- Replacing a function without its trigger would silently leave signups
-- outside proof enforcement and no guest would receive a native identity.
DO $guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t WHERE t.tgrelid='auth.users'::regclass
      AND t.tgname='admit_paid_guest' AND t.tgenabled IN ('O','A')
      AND t.tgfoid=to_regprocedure('public.admit_paid_guest()')
      AND t.tgtype=7 AND t.tgqual IS NOT NULL
      AND position('is_anonymous' IN pg_get_triggerdef(t.oid))>0
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_attribute WHERE attrelid='public.guest_checkouts'::regclass
      AND attname='activation_attempts' AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'Missing anonymous admission prerequisite';
  END IF;
  -- Fingerprints of the exact PL/pgSQL bodies in live_guest_packs.sql and
  -- scripts/native-preview/prerequisites.sql, respectively. Do not silently
  -- replace another revision of the shared checkout guard.
  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('public.admit_paid_guest()')
      AND p.prosecdef AND encode(sha256(convert_to(replace(p.prosrc,chr(13),''),'UTF8')),'hex')
        IN ('8d4baef6f61cc930981cb0ec020f76d9478b2e3f1e538a7b452dae73705d626f',
            '61ad116a35abf3acb0e9fcf5c0c9d5d0c659cb73ddbaa2475b16b2be039f1966')
  ) THEN
    RAISE EXCEPTION 'Unreviewed anonymous admission function';
  END IF;
END $guard$;

CREATE TABLE public.native_signup_admissions (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  network_key text NOT NULL CHECK (network_key ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz NOT NULL DEFAULT now(),
  used boolean NOT NULL DEFAULT false
);
CREATE INDEX native_signup_expiry ON public.native_signup_admissions(issued_at);
CREATE INDEX native_signup_network ON public.native_signup_admissions(network_key,issued_at);
ALTER TABLE public.native_signup_admissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.native_signup_admissions FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.issue_native_signup(p_network text,p_digest text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF p_network IS NULL OR p_network !~ '^[0-9a-f]{64}$' OR p_digest IS NULL
    OR p_digest !~ '^[0-9a-f]{64}$' THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(552037,hashtext(p_network));
  DELETE FROM public.native_signup_admissions WHERE issued_at<=now()-interval '24 hours';
  IF (SELECT count(*)>=40 OR count(*) FILTER(WHERE issued_at>now()-interval '10 minutes')>=12
      FROM public.native_signup_admissions WHERE network_key=p_network) THEN RETURN false; END IF;
  INSERT INTO public.native_signup_admissions(digest,network_key) VALUES(p_digest,p_network);
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.issue_native_signup(text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.issue_native_signup(text,text) FROM service_role;

-- The existing web Auth function stays unchanged until activate-admission.sql.

-- No original photos. Store only a one-way source signature, the committed
-- result and a single optional checked front image for 24-hour recovery.
-- Keep a spent marker until the anonymous identity is deleted.
CREATE TABLE public.native_guest_drafts (
  owner_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  receipt uuid NOT NULL UNIQUE,
  source_hash text CHECK (source_hash ~ '^[0-9a-f]{64}$'),
  request_hash text CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  started timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL CHECK(state IN ('pending','succeeded','failed')),
  result jsonb CHECK(octet_length(result::text)<=32768),
  front_state text NOT NULL DEFAULT 'idle' CHECK(front_state IN ('idle','pending','succeeded','failed')),
  front_started timestamptz,
  front text CHECK(octet_length(front)<=2700000)
);
CREATE INDEX native_guest_expiry ON public.native_guest_drafts(started) WHERE result IS NOT NULL;
ALTER TABLE public.native_guest_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.native_guest_drafts FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT(owner_id,state,started) ON public.native_guest_drafts TO service_role;

-- A mobile test must not spend a web trial or claim a seller's network for
-- years. Keep the existing shared cost ceiling, but isolate attempt counts.
CREATE TABLE public.native_trial_attempts (
  receipt uuid PRIMARY KEY,
  network_key text NOT NULL CHECK (network_key ~ '^[0-9a-f]{64}$'),
  started timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX native_trial_expiry ON public.native_trial_attempts(started);
ALTER TABLE public.native_trial_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.native_trial_attempts FROM PUBLIC,anon,authenticated,service_role;

-- Keep only daily aggregate counters. A day-scoped, purpose-separated HMAC
-- allows unique counts per event without a permanent seller or device ID.
CREATE TABLE public.native_event_quota (
  day date NOT NULL,
  digest text NOT NULL CHECK(digest ~ '^[0-9a-f]{64}$'),
  used int NOT NULL DEFAULT 0 CHECK(used BETWEEN 0 AND 400),
  seen text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY(day,digest)
);
CREATE TABLE public.native_event_daily (
  day date NOT NULL,
  platform text NOT NULL CHECK(platform IN ('ios','android')),
  name text NOT NULL CHECK(name IN ('photos_selected','draft_requested','draft_visible','copied_title',
    'copied_description','vinted_opened','second_item','purchase_verified','continued','listed','error')),
  events bigint NOT NULL, actors bigint NOT NULL, item_total bigint NOT NULL,
  timed bigint NOT NULL, elapsed_ms bigint NOT NULL, within_10s bigint NOT NULL, within_30s bigint NOT NULL,
  PRIMARY KEY(day,platform,name)
);
ALTER TABLE public.native_event_quota ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.native_event_daily ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.native_event_quota,public.native_event_daily FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.native_event_daily TO service_role;

CREATE FUNCTION public.record_native_events(p_day date,p_platform text,p_digest text,p_events jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  seen_before text[];
  metric record;
BEGIN
  IF p_day IS DISTINCT FROM (now() AT TIME ZONE 'UTC')::date
    OR jsonb_typeof(p_events) IS DISTINCT FROM 'array' OR jsonb_array_length(p_events) NOT BETWEEN 1 AND 20
    OR EXISTS(SELECT FROM jsonb_array_elements(p_events) e WHERE jsonb_typeof(e)<>'object'
       OR e-ARRAY['name','count','elapsedMs']::text[]<>'{}'::jsonb
       OR (e?'count' AND (e->>'count')::int NOT BETWEEN 0 AND 1000)
       OR (e?'elapsedMs' AND (e->>'elapsedMs')::int NOT BETWEEN 0 AND 86400000))
    THEN RAISE EXCEPTION 'Invalid event batch'; END IF;
  INSERT INTO public.native_event_quota(day,digest) VALUES(p_day,p_digest) ON CONFLICT DO NOTHING;
  UPDATE public.native_event_quota SET used=used+jsonb_array_length(p_events)
    WHERE day=p_day AND digest=p_digest AND used+jsonb_array_length(p_events)<=400
    RETURNING seen INTO seen_before;
  IF NOT FOUND THEN RETURN false; END IF;
  -- Group and lock in a stable order across concurrent batches.
  FOR metric IN
    SELECT name,count(*) AS n,coalesce(sum(items),0) AS items,count(ms) AS timed,coalesce(sum(ms),0) AS elapsed,
      count(*) FILTER(WHERE ms<=10000) AS fast,count(*) FILTER(WHERE ms<=30000) AS prompt
    FROM (SELECT e->>'name' AS name,(e->>'count')::int AS items,(e->>'elapsedMs')::int AS ms
          FROM jsonb_array_elements(p_events) e) inputs
    GROUP BY name ORDER BY name
  LOOP
    INSERT INTO public.native_event_daily AS d VALUES(p_day,p_platform,metric.name,metric.n,
      CASE WHEN metric.name=ANY(seen_before) THEN 0 ELSE 1 END,metric.items,
      metric.timed,metric.elapsed,metric.fast,metric.prompt)
    ON CONFLICT(day,platform,name) DO UPDATE SET
      events=d.events+excluded.events,actors=d.actors+excluded.actors,item_total=d.item_total+excluded.item_total,
      timed=d.timed+excluded.timed,elapsed_ms=d.elapsed_ms+excluded.elapsed_ms,
      within_10s=d.within_10s+excluded.within_10s,within_30s=d.within_30s+excluded.within_30s;
    IF NOT metric.name=ANY(seen_before) THEN seen_before:=array_append(seen_before,metric.name); END IF;
  END LOOP;
  UPDATE public.native_event_quota SET seen=seen_before WHERE day=p_day AND digest=p_digest;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.record_native_events(date,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_native_events(date,text,text,jsonb) TO service_role;

CREATE FUNCTION public.cleanup_native_generation() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  DELETE FROM public.native_signup_admissions WHERE issued_at<=now()-interval '24 hours';
  DELETE FROM public.native_trial_attempts WHERE started<=now()-interval '24 hours';
  DELETE FROM public.native_event_quota WHERE day<(now() AT TIME ZONE 'UTC')::date;
  DELETE FROM public.native_guest_drafts WHERE started<=now()-interval '24 hours' AND state<>'succeeded';
  UPDATE public.native_guest_drafts SET result=NULL,front=NULL,source_hash=NULL,request_hash=NULL
    WHERE started<=now()-interval '24 hours' AND result IS NOT NULL;
END $$;
REVOKE ALL ON FUNCTION public.cleanup_native_generation() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_native_generation() TO service_role;

CREATE FUNCTION public.native_guest_step(p_owner uuid,p_request uuid,p_action text,p_input jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  g public.native_guest_drafts;
  receipt_id uuid;
  active boolean;
  front_status text;
  network text:=p_input->>'ip';
  trial_cap integer;
BEGIN
  IF p_owner IS NULL OR p_request IS NULL THEN RETURN '{"state":"missing"}'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,552038));
  SELECT * INTO g FROM public.native_guest_drafts WHERE owner_id=p_owner FOR UPDATE;
  active:=FOUND AND g.request_id=p_request;
  IF active AND g.started<=now()-interval '24 hours' THEN RETURN '{"state":"expired"}'; END IF;
  IF p_action='read' THEN
    IF NOT active THEN RETURN '{"state":"missing"}'; END IF;
    IF g.state='pending' AND g.started<=now()-interval '5 minutes' THEN RETURN '{"state":"failed"}'; END IF;
    front_status:=CASE WHEN g.front_state='pending' AND g.front_started<=now()-interval '5 minutes' THEN 'failed' ELSE g.front_state END;
    RETURN jsonb_strip_nulls(jsonb_build_object('state',g.state,'frontState',front_status,'result',
      CASE WHEN g.state='succeeded' THEN g.result || jsonb_build_object('receipt',g.receipt,'front',g.front) END));
  END IF;
  IF p_action='reserve' THEN
    IF active AND g.request_hash IS DISTINCT FROM p_input->>'requestHash' THEN RETURN '{"state":"conflict"}'; END IF;
    IF g.state='succeeded' THEN
      IF active THEN RETURN jsonb_build_object('state','succeeded','result',g.result||jsonb_build_object('receipt',g.receipt)); END IF;
      RETURN '{"state":"used"}';
    END IF;
    IF g.state='pending' AND g.started>now()-interval '5 minutes' THEN
      IF active THEN RETURN '{"state":"pending"}'; END IF;
      RETURN '{"state":"busy"}';
    END IF;
    IF NOT EXISTS(SELECT FROM auth.users WHERE id=p_owner AND is_anonymous IS TRUE
         AND raw_app_meta_data->>'native_mobile'='true')
       OR EXISTS(SELECT FROM profiles WHERE id=p_owner AND (account_status IS DISTINCT FROM 'active'
         OR coalesce(free_lifetime_generations_used,0)>0 OR coalesce(pack_credits,0)>0
         OR coalesce(subscription_status,'free')<>'free')) THEN RETURN '{"state":"denied"}'; END IF;
    trial_cap:=(p_input->>'cap')::integer;
    IF network IS NULL OR network !~ '^[0-9a-f]{64}$' OR trial_cap IS NULL OR trial_cap NOT BETWEEN 1 AND 500
      THEN RETURN '{"state":"busy"}'; END IF;
    -- Same serialization, brake, cost reservation and ceiling as web. Count
    -- incomplete provider calls too. Five mobile attempts per network per day.
    PERFORM pg_advisory_xact_lock(901129);
    IF EXISTS (SELECT FROM public.system_settings WHERE key='emergency_brake' AND value='true') OR
      coalesce((SELECT estimated_cost FROM public.daily_stats WHERE date=current_date::text),0)
        +public.listing_photo_daily_cost()+0.20>100 THEN RETURN '{"state":"busy"}'; END IF;
    DELETE FROM public.native_trial_attempts WHERE started<=now()-interval '24 hours';
    IF (SELECT count(*)>=trial_cap OR count(*) FILTER(WHERE network_key=network)>=5
          FROM public.native_trial_attempts) THEN RETURN '{"state":"busy"}'; END IF;
    receipt_id:=gen_random_uuid();
    INSERT INTO public.daily_stats(date,total_api_calls,estimated_cost,created_at,updated_at)
      VALUES(current_date::text,1,0.20,now(),now()) ON CONFLICT(date) DO UPDATE SET
      total_api_calls=coalesce(daily_stats.total_api_calls,0)+1,
      estimated_cost=coalesce(daily_stats.estimated_cost,0)+0.20,updated_at=now();
    INSERT INTO public.native_trial_attempts(receipt,network_key) VALUES(receipt_id,network);
    INSERT INTO public.native_guest_drafts(owner_id,request_id,receipt,source_hash,request_hash,state)
      VALUES (p_owner,p_request,receipt_id,p_input->>'sourceHash',p_input->>'requestHash','pending')
      ON CONFLICT(owner_id) DO UPDATE SET request_id=p_request,receipt=receipt_id,
        source_hash=excluded.source_hash,request_hash=excluded.request_hash,state='pending',started=now(),
        result=NULL,front=NULL,front_state='idle',front_started=NULL;
    RETURN jsonb_build_object('state','reserved','receipt',receipt_id);
  END IF;
  IF NOT active THEN RETURN '{"state":"missing"}'; END IF;
  IF p_action IN ('fail','complete') THEN
    IF g.state<>'pending' OR g.receipt IS DISTINCT FROM (p_input->>'receipt')::uuid THEN RETURN '{"state":"conflict"}'; END IF;
    IF p_action='fail' OR g.started<=now()-interval '5 minutes' THEN
      UPDATE native_guest_drafts SET state='failed' WHERE owner_id=p_owner;
      RETURN '{"state":"failed"}';
    END IF;
    IF coalesce(length(trim(p_input->'result'->>'title')),0) NOT BETWEEN 1 AND 200 OR
       coalesce(length(trim(p_input->'result'->>'description')),0) NOT BETWEEN 1 AND 2400
       THEN RAISE EXCEPTION 'Invalid guest result'; END IF;
    UPDATE public.profiles SET free_lifetime_generations_used=1
      WHERE id=p_owner AND coalesce(free_lifetime_generations_used,0)=0;
    UPDATE native_guest_drafts SET state='succeeded',result=p_input->'result' WHERE owner_id=p_owner;
    RETURN jsonb_build_object('state','succeeded','result',(p_input->'result')||jsonb_build_object('receipt',g.receipt));
  END IF;
  IF g.state<>'succeeded' OR g.source_hash IS DISTINCT FROM p_input->>'sourceHash' THEN RETURN '{"state":"conflict"}'; END IF;
  IF p_action='start_front' THEN
    IF g.front_state='succeeded' THEN RETURN jsonb_build_object('state','succeeded','front',g.front); END IF;
    IF g.front_state='pending' AND g.front_started>now()-interval '5 minutes' THEN RETURN '{"state":"pending"}'; END IF;
    IF g.front_state<>'idle' THEN RETURN '{"state":"failed"}'; END IF;
    IF EXISTS(SELECT FROM system_settings WHERE key='emergency_brake' AND value='true') OR
        EXISTS(SELECT FROM profiles WHERE id=p_owner AND account_status IS DISTINCT FROM 'active') THEN RETURN '{"state":"denied"}'; END IF;
    UPDATE native_guest_drafts SET front_state='pending',front_started=now() WHERE owner_id=p_owner;
    RETURN jsonb_build_object('state','reserved','receipt',g.receipt);
  END IF;
  IF p_action='finish_front' AND g.front_state='pending' AND g.receipt=(p_input->>'receipt')::uuid THEN
    UPDATE native_guest_drafts SET front_state=CASE WHEN p_input->>'front' IS NOT NULL THEN 'succeeded' ELSE 'failed' END,
      front=p_input->>'front' WHERE owner_id=p_owner RETURNING * INTO g;
    RETURN jsonb_strip_nulls(jsonb_build_object('state',g.front_state,'front',g.front));
  END IF;
  RETURN '{"state":"conflict"}';
END $$;
REVOKE ALL ON FUNCTION public.native_guest_step(uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.native_guest_step(uuid,uuid,text,jsonb) TO service_role;
COMMIT;
