-- Isolated, empty SANDBOX only. Apply after the direct Stripe guest schema
-- (with its original cs_test constraint) and before native_generation.
-- Do not apply 2026-12-25_live_guest_packs.sql to a test project.
BEGIN;
SET LOCAL lock_timeout='3s';
DO $preview$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid='public.guest_checkouts'::regclass
       AND conname='guest_checkouts_session_id_check' AND convalidated
       AND position('cs_test_' IN replace(pg_get_constraintdef(oid),chr(92),'')) > 0
  ) OR EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid='public.guest_checkouts'::regclass
      AND conname IN ('guest_live_session','guest_live_pack')
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid='public.guest_checkouts'::regclass
      AND conname='direct_guest_catalog' AND convalidated
  ) OR to_regprocedure('public.admit_paid_guest()') IS NOT NULL
    OR to_regclass('public.native_signup_admissions') IS NOT NULL THEN
    RAISE EXCEPTION 'Requires the isolated test-mode guest checkout schema before native admission';
  END IF;
  IF EXISTS(SELECT 1 FROM auth.users) OR EXISTS(SELECT 1 FROM public.guest_checkouts)
    OR EXISTS(SELECT 1 FROM public.profiles) THEN
    RAISE EXCEPTION 'Requires an empty test project';
  END IF;
END $preview$;

ALTER TABLE public.guest_checkouts ADD COLUMN activation_attempts integer NOT NULL DEFAULT 0;
-- Deny all anonymous signups until the shared migration installs the actual
-- one-time proof and paid pack checks. Member signup never calls this trigger.
CREATE FUNCTION public.admit_paid_guest() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  RAISE EXCEPTION 'Native admission pending' USING ERRCODE='42501';
END $$;
REVOKE ALL ON FUNCTION public.admit_paid_guest() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER admit_paid_guest BEFORE INSERT ON auth.users
  FOR EACH ROW WHEN (NEW.is_anonymous IS TRUE) EXECUTE FUNCTION public.admit_paid_guest();
COMMIT;
