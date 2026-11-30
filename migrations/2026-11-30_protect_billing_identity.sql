BEGIN;

CREATE OR REPLACE FUNCTION public.protect_billing_identity()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') AND (
    NEW.email IS DISTINCT FROM OLD.email
    OR NEW.stripe_customer_id IS DISTINCT FROM OLD.stripe_customer_id
    OR NEW.stripe_subscription_id IS DISTINCT FROM OLD.stripe_subscription_id
  ) THEN
    RAISE EXCEPTION 'Billing identity can only be updated by the server'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_billing_identity ON public.profiles;
CREATE TRIGGER protect_billing_identity
  BEFORE UPDATE OF email, stripe_customer_id, stripe_subscription_id
  ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_billing_identity();

COMMIT;
