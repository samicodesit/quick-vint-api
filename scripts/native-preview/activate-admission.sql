-- Activate only after the native schema is installed and signup is approved.
-- No web admission changes occur during the configuration-only rollout.
BEGIN;
SET LOCAL lock_timeout='250ms';
DO $check$
BEGIN
  IF to_regclass('public.native_signup_admissions') IS NULL OR
     to_regprocedure('public.cleanup_native_generation()') IS NULL THEN
    RAISE EXCEPTION 'Missing native generation schema';
  END IF;
END $check$;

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

-- Preserve the existing Stripe checkout trigger. A single-use native proof
-- authorizes only account creation. Paid access has a separate receipt gate.
CREATE OR REPLACE FUNCTION public.admit_paid_guest() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NEW.raw_user_meta_data ? 'native_proof' THEN
    IF NEW.raw_user_meta_data ? 'pack_proof' OR
       coalesce(NEW.raw_user_meta_data->>'native_proof','') !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'Invalid signup proof' USING ERRCODE='42501';
    END IF;
    UPDATE public.native_signup_admissions SET used=true
      WHERE digest=encode(sha256(convert_to(NEW.raw_user_meta_data->>'native_proof','UTF8')),'hex')
        AND NOT used AND issued_at>now()-interval '5 minutes';
    IF NOT FOUND THEN RAISE EXCEPTION 'Invalid signup proof' USING ERRCODE='42501'; END IF;
    NEW.raw_user_meta_data:=NEW.raw_user_meta_data-'native_proof';
    NEW.raw_app_meta_data:=coalesce(NEW.raw_app_meta_data,'{}'::jsonb)||'{"native_mobile":true}'::jsonb;
    RETURN NEW;
  END IF;
  UPDATE public.guest_checkouts SET activation_attempts=activation_attempts+1
    WHERE device_digest=NEW.raw_user_meta_data->>'pack_proof'
      AND previous_session_id IS NULL AND claimed_by IS NULL AND released_at IS NULL
      AND paid_at IS NOT NULL AND activation_attempts<5;
  IF NOT FOUND THEN RAISE EXCEPTION 'Paid pack required' USING ERRCODE='42501'; END IF;
  NEW.raw_user_meta_data:=NEW.raw_user_meta_data-'pack_proof';
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.admit_paid_guest() FROM PUBLIC,anon,authenticated;

-- Never delay the web model worker on mobile privacy cleanup.
DO $cleanup$
BEGIN
  IF to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL THEN
    PERFORM cron.schedule('purge-native-generation','*/5 * * * *',
      'SELECT public.cleanup_native_generation()');
    IF to_regclass('public.mobile_transfers') IS NOT NULL THEN
      PERFORM cron.schedule('purge-mobile-transfers','* * * * *',
        'DELETE FROM public.mobile_transfers WHERE expires_at <= now()');
    END IF;
  END IF;
END $cleanup$;
GRANT EXECUTE ON FUNCTION public.issue_native_signup(text,text) TO service_role;
COMMIT;
