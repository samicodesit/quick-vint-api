BEGIN;
SET LOCAL lock_timeout = '3s';
-- Existing accounts retain unused trial credits. New accounts get one.
ALTER TABLE public.profiles
 ADD COLUMN free_trial_limit integer NOT NULL DEFAULT 5 CHECK(free_trial_limit IN(1,5)),
 ADD COLUMN seller_interval text CHECK(seller_interval IN ('monthly','annual')),
 ADD COLUMN seller_reset_at timestamptz;
ALTER TABLE public.profiles ALTER COLUMN free_trial_limit SET DEFAULT 1;

CREATE FUNCTION public.seller_boundary(period_end timestamptz, at_time timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path=public SET timezone='UTC' AS $$
 SELECT min(boundary) FROM (SELECT period_end - make_interval(months=>n) AS boundary FROM generate_series(0,11) n) t
 WHERE boundary>at_time
$$;

CREATE FUNCTION public.seller_profile_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 IF current_user IN ('anon','authenticated') THEN
   -- Account creation and entitlement changes are server operations. Keep
   -- self-service limited to preferences, including existing timestamp triggers.
   IF TG_OP='INSERT' OR
      (to_jsonb(NEW) - ARRAY['email_subscribed','ai_instructions','ai_style_learning_state','ai_style_suggestion','ai_style_suggestion_reason','updated_at'])
      IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['email_subscribed','ai_instructions','ai_style_learning_state','ai_style_suggestion','ai_style_suggestion_reason','updated_at']) THEN
     RAISE EXCEPTION 'Server managed seller allowance' USING ERRCODE='42501';
   END IF;
   RETURN NEW;
 END IF;
 -- A replacement subscription can end sooner than the canceled paid year.
 -- Keep period ordering for retries on the same subscription only.
 IF TG_OP='UPDATE' AND NEW.stripe_subscription_id IS NOT NULL AND
    NEW.stripe_subscription_id IS DISTINCT FROM OLD.stripe_subscription_id AND
    NEW.last_usage_reset_invoice_id IS NOT DISTINCT FROM OLD.last_usage_reset_invoice_id THEN
   NEW.last_usage_period_end:=NULL;
   NEW.last_usage_reset_invoice_id:=NULL;
 END IF;
 IF NEW.seller_interval IS NULL THEN NEW.seller_reset_at:=NULL;
 ELSIF NEW.seller_interval='monthly' THEN NEW.seller_reset_at:=NEW.current_period_end;
 ELSE
   -- The paid invoice handler owns the yearly reset. Only refill inside a paid year here.
   IF TG_OP='UPDATE' AND OLD.seller_interval='annual' AND OLD.seller_reset_at<=now()
      AND OLD.current_period_end>now() THEN
     NEW.api_calls_this_month:=0; NEW.last_api_call_reset:=now();
   END IF;
   NEW.seller_reset_at:=public.seller_boundary(NEW.current_period_end,now());
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER seller_profile_guard BEFORE INSERT OR UPDATE
 ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.seller_profile_guard();

-- Late failures must refund pack/trial balances exactly once without
-- subtracting usage from a different paid period. Capture the invoice and
-- the most recent monthly refill under the lock held by reserve_generation_request.
CREATE FUNCTION public.snapshot_seller_usage_period() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public SET timezone='UTC' AS $$
DECLARE period jsonb;
BEGIN
 -- The existing reservation function increments monthly usage even for packs.
 -- On seller plans the pack debit is the entire charge. Undo its monthly
 -- increment under the same row lock, and never decrement it again on refund.
 IF NEW.entitlement_type='pack_credit' THEN
   UPDATE profiles SET api_calls_this_month=greatest(api_calls_this_month-1,0)
    WHERE id=NEW.user_id AND seller_interval IS NOT NULL;
   IF FOUND THEN
     NEW.counted_month:=false;
     RETURN NEW;
   END IF;
 END IF;
 SELECT jsonb_build_array(last_usage_reset_invoice_id,last_api_call_reset)
 INTO period FROM profiles WHERE id=NEW.user_id;
 NEW.metadata:=coalesce(NEW.metadata,'{}')||jsonb_build_object('usagePeriod',period);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.snapshot_seller_usage_period() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER snapshot_seller_usage_period BEFORE INSERT ON public.generation_reservations
 FOR EACH ROW WHEN (NEW.counted_month) EXECUTE FUNCTION public.snapshot_seller_usage_period();

-- Preserve the existing day, pack, trial and retry logic. Guard the monthly
-- update itself so a concurrent invoice cannot change periods mid-refund.
DO $migration$
DECLARE
 definition text:=replace(pg_get_functiondef('public.refund_generation_reservation(uuid,text)'::regprocedure),chr(13)||chr(10),chr(10));
 original text:=$old$SET api_calls_this_month = GREATEST(COALESCE(api_calls_this_month, 0) - 1, 0)
    WHERE id = reservation_row.user_id;$old$;
 replacement text:=$new$SET api_calls_this_month = GREATEST(COALESCE(api_calls_this_month, 0) - 1, 0)
    WHERE id = reservation_row.user_id
      AND (NOT (reservation_row.metadata ? 'usagePeriod')
           OR reservation_row.metadata->'usagePeriod' =
              jsonb_build_array(last_usage_reset_invoice_id,last_api_call_reset));$new$;
BEGIN
 original:=replace(original,chr(13)||chr(10),chr(10));
 IF array_length(string_to_array(definition,original),1) IS DISTINCT FROM 2 THEN
   RAISE EXCEPTION 'Unexpected generation refund definition';
 END IF;
 EXECUTE replace(definition,original,replacement);
END $migration$;
ALTER FUNCTION public.refund_generation_reservation(uuid,text) SET timezone='UTC';
REVOKE ALL ON FUNCTION public.commit_generation_reservation(uuid), public.refund_generation_reservation(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commit_generation_reservation(uuid), public.refund_generation_reservation(uuid,text) TO service_role;

-- Only the backend may issue or debit one-time credits.
REVOKE ALL ON FUNCTION public.grant_credit_pack(uuid,text,integer,jsonb), public.consume_pack_credit(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.grant_credit_pack(uuid,text,integer,jsonb), public.consume_pack_credit(uuid,jsonb) TO service_role;

ALTER FUNCTION public.reserve_generation_request_for_current_status(uuid,text,text,integer,integer,integer,integer,boolean) RENAME TO reserve_before_seller;
REVOKE ALL ON FUNCTION public.reserve_before_seller(uuid,text,text,integer,integer,integer,integer,boolean) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.reserve_generation_request_for_current_status(
 p_user_id uuid,p_pricing_limits_mode text,p_effective_tier text,p_monthly_limit integer,
 p_daily_limit integer,p_burst_limit integer,p_free_lifetime_limit integer,p_has_unlimited_daily boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE p profiles; result jsonb;
BEGIN
 PERFORM pg_advisory_xact_lock(901129);
 SELECT * INTO p FROM profiles WHERE id=p_user_id FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"allowed":false,"code":"service_unavailable"}'::jsonb; END IF;
 p_free_lifetime_limit:=p.free_trial_limit;
 IF p_effective_tier='free' THEN
   p_pricing_limits_mode:='current';
   IF p.free_trial_limit=1 AND request_free_trial_ip_key() ~ '^[0-9a-f]{64}$' THEN
     PERFORM pg_advisory_xact_lock(552026,hashtext(request_free_trial_ip_key()));
     IF EXISTS(SELECT 1 FROM free_trial_ip_usage WHERE ip_key=request_free_trial_ip_key() AND used>0 AND expires_at>now()) THEN
       p_free_lifetime_limit:=0;
     END IF;
   END IF;
 ELSIF p.seller_interval IS NOT NULL AND p.subscription_tier IN ('starter','pro') THEN
   IF p.subscription_status NOT IN ('active','trialing','canceling','past_due','unpaid') AND coalesce(p.paid_access_expires_at<=now(),true) THEN
     RETURN '{"allowed":false,"code":"payment_required"}'::jsonb;
   END IF;
   p_pricing_limits_mode:='current';p_daily_limit:=NULL;p_has_unlimited_daily:=true;
   p_monthly_limit:=CASE WHEN p.subscription_tier='starter' THEN CASE WHEN p.seller_interval='annual' THEN 30 ELSE 25 END
     ELSE CASE WHEN p.seller_interval='annual' THEN 275 ELSE 250 END END;
   IF p.seller_interval='annual' AND p.seller_reset_at<=now() AND p.current_period_end>now() THEN
     UPDATE profiles SET seller_reset_at=NULL WHERE id=p_user_id;
   END IF;
 END IF;
 result:=reserve_before_seller(p_user_id,p_pricing_limits_mode,p_effective_tier,p_monthly_limit,p_daily_limit,p_burst_limit,p_free_lifetime_limit,p_has_unlimited_daily);
 IF result->>'code'='free_lifetime_limit' THEN result:=result||jsonb_build_object('currentLimit',p.free_trial_limit); END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.reserve_generation_request_for_current_status(uuid,text,text,integer,integer,integer,integer,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_generation_request_for_current_status(uuid,text,text,integer,integer,integer,integer,boolean) TO service_role;

-- Serialize admission and attach a single extra reservation to a new back job.
-- Jobs admitted before this migration keep their original pair semantics.
ALTER FUNCTION public.listing_photo_mutate(uuid,text,jsonb) RENAME TO listing_photo_before_seller;
REVOKE ALL ON FUNCTION public.listing_photo_before_seller(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
-- A photo-only job holds one credit across its retry. Settle it when the
-- checked front image is saved, not when the item passes classification.
DO $$
DECLARE
 definition text:=replace(pg_get_functiondef('public.listing_photo_before_seller(uuid,text,jsonb)'::regprocedure),chr(13)||chr(10),chr(10));
 original text:=$old$IF p_input->'payload'->'plan'->>'eligible'='true' THEN
    IF NOT commit_generation_reservation(j.generation_id::uuid) THEN RAISE EXCEPTION 'photo_admission_expired'; END IF;$old$;
 replacement text:=$new$IF p_input#>>'{payload,primary,state}'='ready'
      OR (NOT (j.payload ? 'includeBack') AND p_input#>>'{payload,secondary,state}'='ready') THEN
    -- Older clients attach either accepted slot as it arrives. Both share
    -- the original photo-only reservation, including after a worker retry.
    -- A front-only result and its charge must survive a worker interruption together.
    IF j.payload->>'includeBack'='false' THEN
     IF nullif(p_input#>>'{payload,primary,key}','') IS NULL THEN RAISE EXCEPTION 'missing_photo_key'; END IF;
     p_input:=p_input||'{"state":"ready"}'::jsonb;
    END IF;
    IF NOT commit_generation_reservation(j.generation_id::uuid)
       AND NOT EXISTS (SELECT 1 FROM generation_reservations
         WHERE id=j.generation_id::uuid AND user_id=j.user_id AND status='committed')
    THEN RAISE EXCEPTION 'photo_admission_expired'; END IF;$new$;
BEGIN
 original:=replace(original,chr(13)||chr(10),chr(10));
 IF strpos(definition,original)=0 THEN RAISE EXCEPTION 'Unexpected photo admission definition'; END IF;
 EXECUTE replace(definition,original,replacement);
END $$;

-- Include failed workers whose lease expired without a final save. The
-- existing expiry cleanup releases a first attempt that was never retried.
CREATE FUNCTION public.refund_failed_photo_only() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 PERFORM refund_generation_reservation(NEW.generation_id::uuid,'photo_generation_failed');
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.refund_failed_photo_only() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER refund_failed_photo_only AFTER UPDATE ON public.listing_photo_jobs
 FOR EACH ROW WHEN (NEW.kind='listing' AND NEW.payload->>'photoOnly'='true'
    AND NEW.state='failed' AND OLD.state IS DISTINCT FROM NEW.state AND NEW.retry_count>=1
    AND NEW.payload#>>'{primary,state}' IS DISTINCT FROM 'ready'
    AND NEW.payload#>>'{secondary,state}' IS DISTINCT FROM 'ready')
 EXECUTE FUNCTION public.refund_failed_photo_only();

CREATE FUNCTION public.listing_photo_mutate(p_user_id uuid,p_action text,p_input jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE j jsonb; limits jsonb; admission jsonb; back_id uuid; requested boolean;
 prior listing_photo_jobs;
 base text:=p_input->>'fingerprint';
 -- Only the old server omits both fields. Keep its pair contract while
 -- in-flight requests drain. Modern photo-only admissions send false.
 legacy_pair boolean:=coalesce(p_input->'legacyPair'='true'::jsonb,true) AND NOT (p_input ? 'includeBack');
BEGIN
 IF p_action IN ('create','admit') AND coalesce(p_input->>'kind','listing')='listing' THEN
   -- Use the admission lock from the underlying routine. An existing pair
   -- has no includeBack field: never rewrite it as a new single on replay.
   PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text,29));
   SELECT t.* INTO prior FROM listing_photo_jobs t JOIN user_models m ON t.model_id=m.id
     WHERE t.user_id=p_user_id AND m.user_id=p_user_id AND m.state='ready' AND t.kind='listing'
       AND (t.state<>'cancelled' OR (p_action='create' AND p_input->'includeBack'='true'::jsonb
         AND t.generation_id=p_input->>'generationId'))
       AND (t.fingerprint=base
         OR ((NOT legacy_pair OR p_action='admit') AND t.fingerprint=base||':single')
         OR (legacy_pair AND p_action='admit' AND t.fingerprint=base||':back'))
     ORDER BY (t.fingerprint=CASE WHEN legacy_pair THEN base ELSE base||':single' END) DESC,
       (t.fingerprint=base||':back') DESC LIMIT 1;
   -- Released clients still need the old fingerprint and both real slots.
   -- New front-only work uses a separate identity unless upgrading a job
   -- that already exists, in which case reuse it without another debit.
   IF prior.id IS NOT NULL THEN
     -- Replaying the same cancelled generation cannot reserve Back again.
     -- A fresh generation still follows the normal replacement path.
     IF prior.state='cancelled' THEN
       RETURN listing_photo_before_seller(p_user_id,'get',jsonb_build_object('id',prior.id));
     END IF;
     -- A downgraded client cannot attach a single. Reuse an already paid
     -- pair if available, otherwise leave the modern job and debit alone.
     IF legacy_pair AND prior.payload ? 'includeBack' AND
       (prior.state<>'ready' OR prior.payload#>>'{primary,state}' IS DISTINCT FROM 'ready'
        OR prior.payload#>>'{secondary,state}' IS DISTINCT FROM 'ready') THEN
       RETURN '{"allowed":false,"code":"photo_already_admitted"}'::jsonb;
     END IF;
     p_input:=p_input||jsonb_build_object('fingerprint',prior.fingerprint);
   ELSIF NOT legacy_pair AND p_input->'includeBack' IS DISTINCT FROM 'true'::jsonb THEN
     p_input:=p_input||jsonb_build_object('fingerprint',base||':single');
   END IF;
 END IF;
 j:=listing_photo_before_seller(p_user_id,p_action,p_input);
 IF p_action NOT IN ('create','admit') OR j IS NULL OR legacy_pair OR prior.id IS NOT NULL OR j->>'kind' IS DISTINCT FROM 'listing'
    OR j->'payload' ? 'includeBack' OR j->>'state'<>'queued' OR j->>'generation_id' IS DISTINCT FROM coalesce(p_input->>'generationId',j->>'generation_id') THEN RETURN j; END IF;
 requested:=p_action='create' AND coalesce(p_input->'includeBack'='true'::jsonb,false);
 IF requested THEN
   limits:=p_input->'limits';
   admission:=reserve_generation_request_for_current_status(p_user_id,limits->>'pricingLimitsMode',limits->>'effectiveTier',
     (limits->>'monthlyLimit')::integer,(limits->>'dailyLimit')::integer,(limits->>'burstLimit')::integer,
     (limits->>'freeLifetimeLimit')::integer,(limits->>'hasUnlimitedDaily')::boolean);
   IF admission->>'allowed'='true' THEN back_id:=(admission->>'reservationId')::uuid; END IF;
 END IF;
 UPDATE listing_photo_jobs AS t SET payload=payload||jsonb_build_object('includeBack',back_id IS NOT NULL,
    'backUnavailable',requested AND back_id IS NULL,'backReservation',back_id)
 WHERE id=(j->>'id')::uuid AND user_id=p_user_id RETURNING to_jsonb(t) INTO j;
 RETURN j;
END $$;
REVOKE ALL ON FUNCTION public.listing_photo_mutate(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.listing_photo_mutate(uuid,text,jsonb) TO service_role;

CREATE FUNCTION public.settle_listing_back() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE reservation uuid:=(OLD.payload->>'backReservation')::uuid;
BEGIN
 IF reservation IS NULL THEN RETURN NEW; END IF;
 IF NEW.state='ready' AND NEW.payload#>>'{primary,state}'='ready' AND NEW.payload#>>'{secondary,state}'='ready'
     AND jsonb_typeof(NEW.payload#>'{primary,key}')='string' AND jsonb_typeof(NEW.payload#>'{secondary,key}')='string'
     AND nullif(trim(NEW.payload#>>'{primary,key}'),'') IS NOT NULL
     AND nullif(trim(NEW.payload#>>'{secondary,key}'),'') IS NOT NULL
     AND NEW.payload#>>'{primary,key}'<>NEW.payload#>>'{secondary,key}'
     AND EXISTS(SELECT 1 FROM generation_reservations WHERE id=NEW.generation_id::uuid AND user_id=NEW.user_id AND status='committed') THEN
   IF commit_generation_reservation(reservation) THEN
     NEW.payload:=NEW.payload-'backReservation'; RETURN NEW;
   END IF;
 END IF;
 IF NEW.state IN ('ready','failed','skipped','cancelled') OR NEW.source_expires_at<=now() THEN
   PERFORM refund_generation_reservation(reservation,'back_photo_unavailable');
   NEW.payload:=(NEW.payload-'backReservation'-'secondary')||'{"includeBack":false,"backUnavailable":true}'::jsonb;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.settle_listing_back() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER settle_listing_back BEFORE UPDATE ON public.listing_photo_jobs
 FOR EACH ROW WHEN (OLD.payload->>'backReservation' IS NOT NULL) EXECUTE FUNCTION public.settle_listing_back();
COMMIT;
