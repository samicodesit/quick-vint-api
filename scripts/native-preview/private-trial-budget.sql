-- Optional, disposable mock environment only. Run after native_generation
-- and before any signup. Do not include this file in a shared rollout.
BEGIN;
SET LOCAL lock_timeout='250ms';

CREATE FUNCTION public.native_test_schema() RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT EXISTS (
    SELECT FROM pg_constraint WHERE conrelid='public.guest_checkouts'::regclass
      AND conname='guest_checkouts_session_id_check' AND contype='c' AND convalidated
      AND pg_get_expr(conbin,conrelid)=$test$(session_id ~~ 'cs\_test\_%'::text)$test$
  ) AND NOT EXISTS (
    SELECT FROM pg_constraint WHERE conrelid='public.guest_checkouts'::regclass
      AND conname IN ('guest_live_session','guest_live_pack')
  ) AND NOT coalesce(has_function_privilege('service_role',
        to_regprocedure('public.native_store_step(text,jsonb)'), 'execute'), false)
$$;
REVOKE ALL ON FUNCTION public.native_test_schema() FROM PUBLIC,anon,authenticated,service_role;

DO $check$
BEGIN
  IF public.native_test_schema() IS NOT TRUE THEN
    RAISE EXCEPTION 'Requires test-only Stripe and disabled store billing';
  END IF;
  IF EXISTS(SELECT FROM auth.users) OR EXISTS(SELECT FROM public.profiles)
      OR EXISTS(SELECT FROM public.guest_checkouts) OR EXISTS(SELECT FROM public.daily_stats)
      OR to_regclass('public.system_settings') IS NULL
      OR to_regprocedure('public.listing_photo_daily_cost()') IS NULL THEN
    RAISE EXCEPTION 'Requires empty test schema with site cost controls';
  END IF;
END $check$;

-- No automatic refill or grant. A database owner must opt in per UTC day.
CREATE TABLE public.native_test_budget (
  day date PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  drafts integer NOT NULL DEFAULT 0 CHECK(drafts BETWEEN 0 AND 3),
  fronts integer NOT NULL DEFAULT 0 CHECK(fronts BETWEEN 0 AND 3)
);
ALTER TABLE public.native_test_budget ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.native_test_budget FROM PUBLIC,anon,authenticated,service_role;

-- Called inside the guest RPC transaction, before each provider dispatch.
-- Charge both attempts separately even on a failed or interrupted response.
CREATE FUNCTION public.reserve_native_test_attempt(p_front boolean) RETURNS boolean
LANGUAGE plpgsql SET search_path='' SET timezone='UTC' AS $$
DECLARE
  site numeric;
  photos numeric;
BEGIN
  PERFORM pg_advisory_xact_lock(901129);
  IF public.native_test_schema() IS NOT TRUE OR
     (SELECT count(*)=1 AND min(value::text)='false' FROM public.system_settings
       WHERE key='emergency_brake') IS NOT TRUE THEN RETURN false; END IF;
  SELECT estimated_cost INTO site FROM public.daily_stats WHERE date=current_date::text;
  IF NOT FOUND THEN site:=0; END IF;
  photos:=public.listing_photo_daily_cost();
  UPDATE public.native_test_budget
    SET drafts=drafts+(NOT p_front)::int, fronts=fronts+p_front::int
    WHERE day=current_date AND enabled AND (CASE WHEN p_front THEN fronts ELSE drafts END)<3
      AND site>=0 AND photos>=0 AND site+photos+0.20*(drafts+fronts+1)<=100;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.reserve_native_test_attempt(boolean) FROM PUBLIC,anon,authenticated,service_role;

-- Patch only the two dispatch points on the reviewed release. Keep all
-- ownership, replay, network, per-guest and recovery logic in the original RPC.
DO $install$
DECLARE
  target regprocedure:='public.native_guest_step(uuid,uuid,text,jsonb)'::regprocedure;
  definition text:=replace(pg_get_functiondef(target),chr(13),'');
  charge text:=$old$INSERT INTO public.daily_stats(date,total_api_calls,estimated_cost,created_at,updated_at)
      VALUES(current_date::text,1,0.20,now(),now()) ON CONFLICT(date) DO UPDATE SET
      total_api_calls=coalesce(daily_stats.total_api_calls,0)+1,
      estimated_cost=coalesce(daily_stats.estimated_cost,0)+0.20,updated_at=now();$old$;
  front text:=$old$UPDATE native_guest_drafts SET front_state='pending',front_started=now() WHERE owner_id=p_owner;$old$;
BEGIN
  charge:=replace(charge,chr(13),'');
  IF NOT EXISTS (
    SELECT FROM pg_proc WHERE oid=target AND prosecdef
      AND encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex')=
        'f022d3506ecc93739415ded34628ce8cd57edd11a4aa9fc3aa165f9fbbe6964c'
  ) OR position(charge IN definition)=0 OR position(front IN definition)=0 THEN
    RAISE EXCEPTION 'Unreviewed native_guest_step definition';
  END IF;
  definition:=replace(definition,charge,
    $new$IF NOT public.reserve_native_test_attempt(false) THEN RETURN '{"state":"busy"}'; END IF;$new$);
  EXECUTE replace(definition,front,
    $new$IF NOT public.reserve_native_test_attempt(true) THEN RETURN '{"state":"busy"}'; END IF;
    $new$ || front);
END $install$;
COMMIT;
