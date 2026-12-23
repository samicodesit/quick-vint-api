BEGIN;
SET LOCAL lock_timeout='3s';

-- Only Stripe supplies checkout_email, after a verified direct payment.
-- A reserved subscription address is a short hold, never an identity.
ALTER TABLE public.guest_checkouts
  ADD COLUMN direct_source text CHECK (direct_source IN ('web_guest','extension_guest')),
  ADD COLUMN reserved_email text,
  ADD COLUMN express boolean NOT NULL DEFAULT false,
  ALTER COLUMN checkout_email DROP NOT NULL,
  ADD CONSTRAINT guest_subscription_hold CHECK (reserved_email IS NULL OR
    (direct_source IS NOT NULL AND billing_interval<>'once' AND reserved_email=lower(trim(reserved_email))
      AND length(reserved_email)<=254 AND reserved_email ~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
      AND (session_id IS NULL OR customer_id IS NOT NULL)
      AND (paid_at IS NULL OR checkout_email=reserved_email))),
  ADD CONSTRAINT guest_checkout_identity CHECK (
    (direct_source IS NULL AND checkout_email IS NOT NULL AND NOT express) OR
    (direct_source IS NOT NULL AND previous_session_id IS NULL AND wallet_session_id IS NULL AND
      ((paid_at IS NULL AND checkout_email IS NULL AND (customer_id IS NULL OR reserved_email IS NOT NULL)
          AND payment_id IS NULL
          AND claimed_by IS NULL AND claimed_at IS NULL AND device_owner IS NULL) OR
       (paid_at IS NOT NULL AND checkout_email IS NOT NULL AND customer_id IS NOT NULL AND payment_id IS NOT NULL
          AND session_id IS NOT NULL AND released_at IS NULL)))
  );
-- The email lock protects only the old reservation workflow. Two already
-- paid Checkout sessions may share an address, but never a payment ID.
DROP INDEX public.guest_checkout_open;
CREATE UNIQUE INDEX guest_checkout_open ON public.guest_checkouts(checkout_email)
  WHERE direct_source IS NULL AND released_at IS NULL AND claimed_at IS NULL;
CREATE UNIQUE INDEX direct_guest_subscription_hold ON public.guest_checkouts(reserved_email)
  WHERE reserved_email IS NOT NULL AND released_at IS NULL AND paid_at IS NULL;

-- Keep the existing session mode constraint intact. In a sandbox the
-- original cs_test_* constraint and legacy subscription tests still apply.
DO $migration$
BEGIN
  IF EXISTS(SELECT FROM pg_constraint WHERE conrelid='public.guest_checkouts'::regclass
            AND conname='guest_live_session') THEN
    ALTER TABLE public.guest_checkouts DROP CONSTRAINT guest_live_pack,
      ADD CONSTRAINT guest_live_pack CHECK (direct_source IS NOT NULL OR
        (billing_interval='once' AND
         ((product='credits_10' AND credits=10 AND amount=299) OR
          (product='credits_30' AND credits=30 AND amount=699))));
  END IF;
END $migration$;

-- Shared by Checkout creation and the storage constraint. The caller also
-- verifies the Stripe price against the active EUR catalog before starting.
CREATE FUNCTION public.direct_guest_product(text,text,integer,integer)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT ($1,$2,$3,$4) IN (
    ('credits_10','once',10,299), ('credits_30','once',30,699),
    ('starter','monthly',25,399), ('pro','monthly',250,1199),
    ('starter','annual',30,2999), ('pro','annual',275,9999))
$$;
REVOKE ALL ON FUNCTION public.direct_guest_product(text,text,integer,integer)
  FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE public.guest_checkouts ADD CONSTRAINT direct_guest_catalog CHECK (
  direct_source IS NULL OR public.direct_guest_product(product,billing_interval,credits,amount));

CREATE FUNCTION public.has_direct_guest_subscription(p_email text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS (
    SELECT FROM public.guest_checkouts g LEFT JOIN public.profiles p ON p.id=g.device_owner
    WHERE g.checkout_email=lower(trim(p_email)) AND g.direct_source IS NOT NULL
      AND g.billing_interval<>'once' AND g.paid_at IS NOT NULL AND g.released_at IS NULL
      AND (g.claimed_by IS NULL OR (g.device_owner IS NOT NULL AND g.claimed_by=g.device_owner AND
        (p.id IS NULL OR coalesce(p.subscription_status,'free') NOT IN ('free','canceled','incomplete_expired')
          OR p.paid_access_expires_at>now() OR p.current_period_end>now())))
  )
$$;
REVOKE ALL ON FUNCTION public.has_direct_guest_subscription(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.has_direct_guest_subscription(text) TO service_role;

-- Use the legacy email lock for the settlement and claim transactions. A
-- checkout address is never proof of control of a pre-existing account.
CREATE FUNCTION public.direct_guest_conflict(address text, recurring boolean)
RETURNS text LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  pr public.profiles;
BEGIN
  PERFORM pg_advisory_xact_lock(552028,hashtext(address));
  FOR pr IN
    SELECT p.* FROM public.profiles p LEFT JOIN auth.users u ON u.id=p.id
    WHERE lower(trim(p.email))=address OR lower(trim(u.email))=address
      OR p.id IN (SELECT claimed_by FROM public.guest_checkouts WHERE checkout_email=address
                  AND claimed_by IS NOT NULL AND paid_at IS NOT NULL)
    ORDER BY p.id FOR UPDATE OF p
  LOOP
    IF pr.account_status IS DISTINCT FROM 'active' THEN RETURN 'payment_unavailable'; END IF;
    IF recurring AND (coalesce(pr.subscription_status,'free') NOT IN ('free','canceled','incomplete_expired')
        OR pr.paid_access_expires_at>now() OR pr.current_period_end>now())
      THEN RETURN 'subscription_conflict'; END IF;
  END LOOP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.direct_guest_conflict(text,boolean) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.direct_guest_step(p_action text,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  g public.guest_checkouts;
  held public.guest_checkouts;
  req uuid;
  sid text:=p_input->>'session';
  device text:=p_input->>'deviceDigest';
  origin text:=p_input->>'source';
  fast boolean;
  price text:=p_input->>'price';
  product_id text:=p_input->>'product';
  cadence text:=p_input->>'interval';
  address text:=lower(trim(p_input->>'email'));
  customer text:=p_input->>'customer';
  payment text:=p_input->>'payment';
  expires timestamptz;
  conflict text;
BEGIN
  req := (p_input->>'request')::uuid;
  IF req IS NULL THEN RETURN '{"code":"missing"}'; END IF;
  IF p_action='start' THEN
    IF origin IS NULL OR origin NOT IN ('web_guest','extension_guest')
       OR device IS NULL OR device !~ '^[0-9a-f]{64}$'
       OR price IS NULL OR price !~ '^price_[a-zA-Z0-9_]{1,220}$'
       OR (p_input ? 'express' AND jsonb_typeof(p_input->'express')<>'boolean')
       OR public.direct_guest_product(product_id,cadence,(p_input->>'credits')::integer,
                                     (p_input->>'amount')::integer) IS NOT TRUE
      THEN RETURN '{"code":"payment_unavailable"}'; END IF;
    fast:=coalesce((p_input->>'express')::boolean,false);
    PERFORM pg_advisory_xact_lock(552030,hashtext(req::text));
    IF cadence='once' THEN
      address:=NULL;
    ELSIF address IS NOT NULL THEN
      IF length(address)>254 OR address !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
        THEN RETURN '{"code":"payment_unavailable"}'; END IF;
      conflict:=public.direct_guest_conflict(address,true);
      IF conflict IS NOT NULL THEN RETURN jsonb_build_object('code',conflict); END IF;
      IF public.has_direct_guest_subscription(address)
        THEN RETURN '{"code":"subscription_conflict"}'; END IF;
      SELECT * INTO held FROM public.guest_checkouts
        WHERE reserved_email=address AND released_at IS NULL AND paid_at IS NULL FOR UPDATE;
      IF FOUND THEN
        IF held.session_id IS NULL AND held.created_at<=now()-interval '30 minutes' THEN
          UPDATE public.guest_checkouts SET released_at=now() WHERE request_id=held.request_id;
        ELSIF held.request_id<>req THEN
          IF held.session_id IS NULL OR held.expires_at IS NULL OR held.expires_at>now()
            THEN RETURN '{"code":"purchase_exists"}'; END IF;
          -- Only the service can retry with the exact ID after confirming
          -- expired AND unpaid at Stripe. An async payment may still settle.
          IF held.session_id IS DISTINCT FROM p_input->>'expiredSession' THEN
            RETURN jsonb_build_object('code','purchase_exists','stale',held.session_id,
              'request',held.request_id,'customer',held.customer_id);
          END IF;
          UPDATE public.guest_checkouts SET released_at=now() WHERE request_id=held.request_id;
        END IF;
      END IF;
    END IF;
    INSERT INTO public.guest_checkouts(request_id,product,billing_interval,price_id,credits,amount,
      device_digest,direct_source,express,reserved_email)
    VALUES(req,product_id,cadence,price,(p_input->>'credits')::integer,(p_input->>'amount')::integer,
      device,origin,fast,address)
    ON CONFLICT(request_id) DO NOTHING;
  ELSIF p_action='paid' AND address IS NOT NULL THEN
    -- Same lock order as reservation cleanup, before the receipt lock.
    PERFORM pg_advisory_xact_lock(552028,hashtext(address));
  END IF;
  SELECT * INTO g FROM public.guest_checkouts WHERE request_id=req FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"code":"missing"}'; END IF;
  IF g.direct_source IS NULL OR g.released_at IS NOT NULL THEN RETURN '{"code":"request_conflict"}'; END IF;
  IF p_action='start' THEN
    -- Never create another Checkout past Stripe's idempotency window.
    IF g.device_digest<>device OR g.product<>product_id OR g.billing_interval<>cadence OR g.price_id<>price
      OR g.direct_source<>origin OR g.express<>fast OR g.paid_at IS NOT NULL
      OR g.reserved_email IS DISTINCT FROM address
      OR (g.session_id IS NULL AND g.created_at<now()-interval '23 hours')
      THEN RETURN '{"code":"purchase_exists"}'; END IF;
    RETURN to_jsonb(g);
  END IF;
  IF p_action='customer' THEN
    IF g.reserved_email IS NULL OR g.reserved_email IS DISTINCT FROM address
      OR customer IS NULL OR customer !~ '^cus_[a-zA-Z0-9_]{1,220}$'
      OR (g.customer_id IS NOT NULL AND g.customer_id<>customer)
      OR (g.session_id IS NULL AND g.created_at<=now()-interval '30 minutes')
      OR EXISTS(SELECT FROM public.profiles WHERE stripe_customer_id=customer AND g.customer_id IS NULL)
      THEN RETURN '{"code":"request_conflict"}'; END IF;
    IF g.customer_id IS NULL THEN
      UPDATE public.guest_checkouts SET customer_id=customer WHERE request_id=req;
    END IF;
    RETURN '{"bound":true}';
  END IF;
  IF sid IS NULL OR sid !~ '^cs_(live|test)_[a-zA-Z0-9]{1,220}$'
     OR (g.session_id IS NOT NULL AND g.session_id<>sid)
    THEN RETURN '{"code":"request_conflict"}'; END IF;
  IF p_action='bind' THEN
    expires:=(p_input->>'expiresAt')::timestamptz;
    IF expires IS NULL OR NOT isfinite(expires) OR
       (g.reserved_email IS NOT NULL AND (g.customer_id IS NULL OR
        (g.session_id IS NULL AND g.created_at<=now()-interval '30 minutes'))) OR
       (g.session_id IS NOT NULL AND g.expires_at IS DISTINCT FROM expires)
      THEN RETURN '{"code":"request_conflict"}'; END IF;
    IF g.session_id IS NULL THEN
      IF expires<=now() THEN RETURN '{"code":"purchase_exists"}'; END IF;
      UPDATE public.guest_checkouts SET session_id=sid,expires_at=expires WHERE request_id=req;
    END IF;
    RETURN '{"bound":true}';
  END IF;
  IF p_action IS DISTINCT FROM 'paid' OR g.session_id IS DISTINCT FROM sid
    OR address IS NULL OR length(address)>254 OR address !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
    OR (g.reserved_email IS NOT NULL AND (g.reserved_email IS DISTINCT FROM address OR g.customer_id IS DISTINCT FROM customer))
    OR customer IS NULL OR customer !~ '^cus_[a-zA-Z0-9_]{1,220}$'
    OR payment IS NULL OR payment !~ (CASE WHEN g.billing_interval='once'
      THEN '^pi_[a-zA-Z0-9_]{1,220}$' ELSE '^sub_[a-zA-Z0-9_]{1,220}$' END)
    OR g.price_id IS DISTINCT FROM price OR g.amount IS DISTINCT FROM (p_input->>'amount')::integer
    THEN RETURN '{"code":"payment_unavailable"}'; END IF;
  IF g.paid_at IS NOT NULL THEN
    IF g.checkout_email IS DISTINCT FROM address OR g.customer_id IS DISTINCT FROM customer
      OR g.payment_id IS DISTINCT FROM payment THEN RETURN '{"code":"request_conflict"}'; END IF;
    RETURN '{"paid":true}';
  END IF;
  conflict:=public.direct_guest_conflict(address,g.billing_interval<>'once');
  IF conflict IS NOT NULL THEN RETURN jsonb_build_object('code',conflict); END IF;
  IF g.billing_interval<>'once' AND public.has_direct_guest_subscription(address)
    THEN RETURN '{"code":"subscription_conflict"}'; END IF;
  IF EXISTS(SELECT FROM public.profiles WHERE stripe_customer_id=customer OR stripe_subscription_id=payment)
    THEN RETURN '{"code":"request_conflict"}'; END IF;
  UPDATE public.guest_checkouts SET checkout_email=address, customer_id=customer, payment_id=payment,
    paid_at=now() WHERE request_id=req;
  RETURN '{"paid":true}';
EXCEPTION
  WHEN unique_violation OR check_violation THEN RETURN '{"code":"request_conflict"}';
  WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow OR numeric_value_out_of_range
    THEN RETURN '{"code":"payment_unavailable"}';
END $$;
REVOKE ALL ON FUNCTION public.direct_guest_step(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.direct_guest_step(text,jsonb) TO service_role;

-- Keep the existing grant, revision, top-up and sign-in paths. Never let
-- a legacy caller bind a customer or pay a direct request, even on retry.
ALTER FUNCTION public.guest_checkout_step(text,jsonb) RENAME TO guest_checkout_core;
REVOKE ALL ON FUNCTION public.guest_checkout_core(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.guest_checkout_step(p_action text,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  req uuid:=(p_input->>'request')::uuid;
  g public.guest_checkouts;
  conflict text;
BEGIN
  IF p_action IN ('check','start','member-check','member-start','customer','bind','paid','member-bind') THEN
    IF req IS NOT NULL THEN PERFORM pg_advisory_xact_lock(552030,hashtext(req::text)); END IF;
    IF EXISTS(SELECT FROM public.guest_checkouts WHERE direct_source IS NOT NULL
       AND CASE WHEN req IS NULL THEN session_id=p_input->>'session' ELSE request_id=req END)
      THEN RETURN '{"code":"purchase_exists"}'; END IF;
  ELSIF p_action='claim' THEN
    SELECT * INTO g FROM public.guest_checkouts WHERE session_id=p_input->>'session'
      AND direct_source IS NOT NULL FOR UPDATE;
    IF FOUND THEN
      IF req IS NOT NULL AND g.request_id<>req THEN RETURN '{"code":"request_conflict"}'; END IF;
      IF g.paid_at IS NULL THEN RETURN '{"code":"payment_pending"}'; END IF;
      IF g.claimed_by IS NULL THEN
        conflict:=public.direct_guest_conflict(g.checkout_email,g.billing_interval<>'once');
        IF conflict IS NOT NULL THEN RETURN jsonb_build_object('code',conflict); END IF;
      END IF;
    END IF;
  END IF;
  RETURN public.guest_checkout_core(p_action,p_input);
END $$;
REVOKE ALL ON FUNCTION public.guest_checkout_step(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.guest_checkout_step(text,jsonb) TO service_role;

-- Recovery already transfers the remaining wallet and its latest paid
-- invoice period. Include the direct receipt fields at discovery only.
DO $migration$
DECLARE
  def text:=pg_get_functiondef('public.recover_guest_purchase(uuid,text,jsonb)'::regprocedure);
  projection text:=$old$'amount',amount,'billing_interval',billing_interval$old$;
  fields text:='r.amount,r.billing_interval,r.paid_at';
BEGIN
  IF array_length(string_to_array(def,projection),1) IS DISTINCT FROM 2 OR
     array_length(string_to_array(def,fields),1) IS DISTINCT FROM 2
    THEN RAISE EXCEPTION 'Unexpected guest recovery definition'; END IF;
  def:=replace(def,projection,projection||$new$,'direct_source',direct_source,'express',express,'product',product,'credits',credits$new$);
  EXECUTE replace(def,fields,fields||',r.direct_source,r.express,r.product,r.credits');
END $migration$;

-- May only be called after verifying bound Checkout is expired and unpaid.
CREATE OR REPLACE FUNCTION public.release_web_checkout(p_session text,p_request uuid,p_digest text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  UPDATE public.guest_checkouts SET released_at=coalesce(released_at,now())
    WHERE session_id=p_session AND request_id=p_request AND device_digest=p_digest
      AND (billing_interval='once' OR direct_source IS NOT NULL)
      AND paid_at IS NULL AND payment_id IS NULL AND claimed_by IS NULL AND claimed_at IS NULL;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.release_web_checkout(text,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.release_web_checkout(text,uuid,text) TO service_role;
COMMIT;
