-- Apply after 2026-12-21_guest_first_draft.sql. Issuing a QR is not a debit.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE public.guest_phone_opens (
  session_key text PRIMARY KEY CHECK (session_key ~ '^[0-9a-f]{64}$'),
  ip_key text CHECK (ip_key ~ '^[0-9a-f]{64}$'),
  opened_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX guest_phone_recent ON public.guest_phone_opens(opened_at) WHERE ip_key IS NOT NULL;
ALTER TABLE public.guest_phone_opens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.guest_phone_opens FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.reserve_guest_phone_upload(p_session_key text, p_ip text, p_cap integer)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  day_start timestamptz := date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
BEGIN
  IF p_session_key IS NULL OR p_session_key !~ '^[0-9a-f]{64}$' OR
     p_ip IS NULL OR p_ip !~ '^[0-9a-f]{64}$' OR p_cap IS NULL OR p_cap NOT BETWEEN 1 AND 500
    THEN RETURN 'unavailable'; END IF;

  -- Same lock order and eligibility as first_draft_step('reserve'). Do not
  -- consume the listing, touch usage or reserve provider spend for a scan.
  PERFORM pg_advisory_xact_lock(901129);
  PERFORM pg_advisory_xact_lock(552027,1);
  PERFORM pg_advisory_xact_lock(552026,hashtext(p_ip));
  IF EXISTS (SELECT FROM system_settings WHERE key='emergency_brake' AND value='true') OR
     coalesce((SELECT estimated_cost FROM daily_stats WHERE date=current_date::text),0)+listing_photo_daily_cost()+0.20>100
    THEN RETURN 'unavailable'; END IF;
  IF EXISTS (SELECT FROM free_trial_ip_usage WHERE ip_key=p_ip AND used>0 AND expires_at>now())
    THEN RETURN 'used'; END IF;
  IF EXISTS (SELECT FROM guest_phone_opens WHERE session_key=p_session_key)
    THEN RETURN 'duplicate'; END IF;
  -- Permit a fresh code after cancelling on the wrong phone. Keep only the
  -- one-way session digest for replay protection after the rate window.
  UPDATE guest_phone_opens SET ip_key=NULL WHERE ip_key IS NOT NULL AND opened_at<now()-interval '2 days';
  IF (SELECT count(*) FROM first_draft_attempts WHERE started>=day_start)>=p_cap
     OR EXISTS (SELECT FROM first_draft_attempts WHERE ip_key=p_ip AND
       (started>now()-interval '1 minute' OR (state='pending' AND started>now()-interval '5 minutes')))
     OR (SELECT count(*) FROM guest_phone_opens WHERE ip_key IS NOT NULL AND opened_at>=day_start)>=3*p_cap
     OR (SELECT count(*) FROM guest_phone_opens WHERE ip_key=p_ip AND opened_at>=day_start)>=6
     OR (SELECT count(*) FROM guest_phone_opens WHERE ip_key=p_ip AND opened_at>now()-interval '1 minute')>=3
    THEN RETURN 'limited'; END IF;
  INSERT INTO guest_phone_opens(session_key,ip_key) VALUES (p_session_key,p_ip);
  RETURN 'reserved';
END;
$$;
REVOKE ALL ON FUNCTION public.reserve_guest_phone_upload(text,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_guest_phone_upload(text,text,integer) TO service_role;
COMMIT;
