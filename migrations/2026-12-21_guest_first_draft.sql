-- Anonymous listing. Never persist photos, generated copy, raw IPs or auth tokens.
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE TABLE public.first_draft_attempts (
  receipt uuid PRIMARY KEY,
  ip_key text NOT NULL CHECK (ip_key ~ '^[0-9a-f]{64}$'),
  started timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL CHECK (state IN ('pending','complete','failed','claimed'))
);
CREATE INDEX first_draft_attempts_started ON public.first_draft_attempts(started);
ALTER TABLE public.first_draft_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.first_draft_attempts FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.first_draft_step(
  p_action text, p_receipt uuid, p_ip text DEFAULT NULL, p_cap int DEFAULT NULL, p_owner uuid DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  attempt public.first_draft_attempts%ROWTYPE;
  day_start timestamptz := date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
BEGIN
  IF p_action='reserve' THEN
    IF p_ip IS NULL OR p_ip !~ '^[0-9a-f]{64}$' OR p_cap IS NULL OR p_cap NOT BETWEEN 1 AND 500 THEN RETURN false; END IF;
    -- Reserve a conservative amount for guest calls including incomplete provider work.
    PERFORM pg_advisory_xact_lock(901129);
    IF EXISTS (SELECT 1 FROM system_settings WHERE key='emergency_brake' AND value='true') OR
      coalesce((SELECT estimated_cost FROM daily_stats WHERE date=current_date::text),0)+listing_photo_daily_cost()+0.20>100 THEN RETURN false; END IF;
    -- Serialize the small pilot budget across regions. Count provider failures too.
    PERFORM pg_advisory_xact_lock(552027,1);
    DELETE FROM public.first_draft_attempts WHERE started < now() - interval '2 days';
    IF (SELECT count(*) FROM public.first_draft_attempts WHERE started >= day_start) >= p_cap
      OR EXISTS (SELECT 1 FROM public.first_draft_attempts WHERE ip_key=p_ip AND
       (started>now()-interval '1 minute' OR (state='pending' AND started>now()-interval '5 minutes')))
      THEN RETURN false; END IF;
    PERFORM pg_advisory_xact_lock(552026,hashtext(p_ip));
    IF EXISTS (SELECT FROM public.free_trial_ip_usage WHERE ip_key=p_ip AND used>0 AND expires_at>now()) THEN RETURN false; END IF;
    INSERT INTO public.daily_stats(date,total_api_calls,estimated_cost,created_at,updated_at)
      VALUES(current_date::text,1,0.20,now(),now()) ON CONFLICT(date) DO UPDATE SET
      total_api_calls=coalesce(daily_stats.total_api_calls,0)+1, estimated_cost=coalesce(daily_stats.estimated_cost,0)+0.20,updated_at=now();
    INSERT INTO public.first_draft_attempts(receipt,ip_key,state) VALUES(p_receipt,p_ip,'pending');
    RETURN true;
  END IF;
  SELECT * INTO attempt FROM public.first_draft_attempts WHERE receipt=p_receipt FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_action='claim' AND p_owner IS NOT NULL AND attempt.state='complete' AND attempt.started>now()-interval '25 hours' THEN
    -- Count exactly once for a newly created free account. Existing and paid
    -- accounts keep their balances. No second IP increment during handoff.
    UPDATE public.profiles SET free_lifetime_generations_used=1
      WHERE id=p_owner AND created_at>=attempt.started AND subscription_status='free'
      AND coalesce(free_lifetime_generations_used,0)=0
      AND coalesce(pack_credits,0)=0 AND coalesce(paid_access_expires_at<=now(),true);
    UPDATE public.first_draft_attempts SET state='claimed' WHERE receipt=p_receipt;
    RETURN true;
  END IF;
  IF attempt.state <> 'pending' THEN RETURN false; END IF;
  IF p_action='fail' THEN
    UPDATE public.first_draft_attempts SET state='failed' WHERE receipt=p_receipt;
    RETURN true;
  END IF;
  IF p_action<>'complete' OR p_action IS NULL OR attempt.started<=now()-interval '5 minutes' THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(552026,hashtext(attempt.ip_key));
  INSERT INTO public.free_trial_ip_usage(ip_key,used) VALUES (attempt.ip_key,1)
  ON CONFLICT(ip_key) DO UPDATE SET used=1,expires_at=excluded.expires_at
  WHERE free_trial_ip_usage.expires_at<=now() OR free_trial_ip_usage.used=0;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.first_draft_attempts SET state='complete' WHERE receipt=p_receipt;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.first_draft_step(text,uuid,text,int,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.first_draft_step(text,uuid,text,int,uuid) TO service_role;
COMMIT;
