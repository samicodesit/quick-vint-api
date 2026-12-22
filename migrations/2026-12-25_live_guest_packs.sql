-- Production only. Fail if a test receipt has been written to this database.
BEGIN;
SET LOCAL lock_timeout='3s';
ALTER TABLE public.guest_checkouts
  DROP CONSTRAINT guest_checkouts_session_id_check,
  ADD CONSTRAINT guest_live_session CHECK (session_id ~ '^cs_live_[a-zA-Z0-9]{1,220}$'),
  ADD CONSTRAINT guest_live_pack CHECK (
    billing_interval='once' AND
    ((product='credits_10' AND credits=10 AND amount=299) OR
     (product='credits_30' AND credits=30 AND amount=699))
  );
-- The test-only member reservation path must never intercept live sales.
ALTER TABLE public.guest_member_holds ADD CONSTRAINT no_live_member_hold CHECK (false);
-- Only keyed digests reach the database. Retry the same operation without
-- spending another checkout slot. Bound rapid replays separately.
CREATE TABLE public.guest_pack_starts (
  network_key text NOT NULL CHECK (network_key ~ '^[0-9a-f]{64}$'),
  attempt_key text NOT NULL CHECK (attempt_key ~ '^[0-9a-f]{64}$'),
  started_at timestamptz NOT NULL DEFAULT now(),
  window_at timestamptz NOT NULL DEFAULT now(),
  hits integer NOT NULL DEFAULT 1,
  PRIMARY KEY (network_key, attempt_key)
);
CREATE INDEX guest_pack_starts_expiry ON public.guest_pack_starts(started_at);
ALTER TABLE public.guest_pack_starts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.guest_pack_starts FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.admit_guest_pack_start(p_network text, p_attempt text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  prior public.guest_pack_starts;
  recent integer;
  daily integer;
BEGIN
  IF p_network IS NULL OR p_network !~ '^[0-9a-f]{64}$'
    OR p_attempt IS NULL OR p_attempt !~ '^[0-9a-f]{64}$' THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(552029,hashtext(p_network));
  DELETE FROM public.guest_pack_starts WHERE started_at<=now()-interval '24 hours';
  SELECT * INTO prior FROM public.guest_pack_starts
    WHERE network_key=p_network AND attempt_key=p_attempt FOR UPDATE;
  IF FOUND THEN
    IF prior.window_at<=now()-interval '1 minute' THEN
      UPDATE public.guest_pack_starts SET hits=1, window_at=now()
        WHERE network_key=p_network AND attempt_key=p_attempt;
    ELSIF prior.hits>=8 THEN
      RETURN false;
    ELSE
      UPDATE public.guest_pack_starts SET hits=hits+1
        WHERE network_key=p_network AND attempt_key=p_attempt;
    END IF;
    RETURN true;
  END IF;
  SELECT count(*) FILTER(WHERE started_at>now()-interval '10 minutes'),count(*)
    INTO recent,daily FROM public.guest_pack_starts WHERE network_key=p_network;
  IF recent>=12 OR daily>=40 THEN RETURN false; END IF;
  INSERT INTO public.guest_pack_starts(network_key,attempt_key) VALUES(p_network,p_attempt);
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.admit_guest_pack_start(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admit_guest_pack_start(text,text) TO service_role;
-- An anonymous signup is only for a paid, unclaimed device purchase.
-- Normal signups never call this trigger. The digest cannot redeem a pack.
ALTER TABLE public.guest_checkouts ADD COLUMN activation_attempts integer NOT NULL DEFAULT 0;
CREATE INDEX guest_pack_pending_device ON public.guest_checkouts(device_digest)
  WHERE previous_session_id IS NULL AND claimed_by IS NULL AND released_at IS NULL AND paid_at IS NOT NULL;
CREATE FUNCTION public.admit_paid_guest() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  UPDATE public.guest_checkouts SET activation_attempts=activation_attempts+1
    WHERE device_digest=NEW.raw_user_meta_data->>'pack_proof'
      AND previous_session_id IS NULL AND claimed_by IS NULL AND released_at IS NULL
      AND paid_at IS NOT NULL AND activation_attempts<5;
  IF NOT FOUND THEN RAISE EXCEPTION 'Paid pack required' USING ERRCODE='42501'; END IF;
  NEW.raw_user_meta_data:=NEW.raw_user_meta_data-'pack_proof';
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.admit_paid_guest() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER admit_paid_guest BEFORE INSERT ON auth.users
  FOR EACH ROW WHEN (NEW.is_anonymous IS TRUE) EXECUTE FUNCTION public.admit_paid_guest();

-- Offer changes run through the verified backend only.
REVOKE ALL ON FUNCTION public.claim_generation_offer(uuid,uuid),public.dismiss_generation_offer(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_generation_offer(uuid,uuid),public.dismiss_generation_offer(uuid,uuid) TO service_role;
GRANT SELECT(receipt,state,started) ON public.first_draft_attempts TO service_role;
COMMIT;
