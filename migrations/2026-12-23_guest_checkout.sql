-- Starts in test mode. Apply the live-only constraint migration before production sales.
BEGIN;
SET LOCAL lock_timeout='3s';
CREATE TABLE public.guest_checkouts (
  request_id uuid PRIMARY KEY,
  product text NOT NULL,
  billing_interval text NOT NULL,
  price_id text NOT NULL,
  amount integer NOT NULL CHECK (amount>0),
  credits integer NOT NULL CHECK (credits>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  session_id text UNIQUE CHECK(session_id LIKE 'cs\_test\_%'),
  expires_at timestamptz,
  checkout_email text NOT NULL CHECK (checkout_email=lower(trim(checkout_email)) AND checkout_email<>''),
  device_digest text NOT NULL CHECK (device_digest ~ '^[0-9a-f]{64}$'),
  -- Only the first receipt owns the device. A repeat purchase points at
  -- that wallet and at the exact spent pack it replaces.
  device_owner uuid UNIQUE,
  wallet_session_id text REFERENCES public.guest_checkouts(session_id),
  previous_session_id text REFERENCES public.guest_checkouts(session_id),
  customer_id text UNIQUE,
  released_at timestamptz,
  payment_id text UNIQUE,
  paid_at timestamptz,
  revision integer NOT NULL DEFAULT 0,
  claimed_by uuid,
  claimed_at timestamptz,
  CHECK ((wallet_session_id IS NULL AND previous_session_id IS NULL) OR
         (wallet_session_id IS NOT NULL AND previous_session_id IS NOT NULL AND
          device_owner IS NULL AND previous_session_id IS DISTINCT FROM session_id)),
  CHECK ((billing_interval='once' AND product IN ('credits_10','credits_30'))
      OR (billing_interval IN ('monthly','annual') AND product IN ('starter','pro')))
);
ALTER TABLE public.guest_checkouts ENABLE ROW LEVEL SECURITY;
CREATE UNIQUE INDEX guest_checkout_open ON public.guest_checkouts(checkout_email)
  WHERE released_at IS NULL AND claimed_at IS NULL;
CREATE UNIQUE INDEX guest_checkout_successor ON public.guest_checkouts(previous_session_id)
  WHERE previous_session_id IS NOT NULL AND released_at IS NULL;
CREATE INDEX guest_checkout_recovery ON public.guest_checkouts(checkout_email,paid_at)
  WHERE paid_at IS NOT NULL AND claimed_by IS NULL;
REVOKE ALL ON public.guest_checkouts FROM PUBLIC,anon,authenticated;
GRANT SELECT(device_owner,claimed_by,paid_at,claimed_at,released_at) ON public.guest_checkouts TO service_role;

-- Only the local pilot writes member holds. A request that failed between
-- creating a Stripe session and binding it stays blocked for reconciliation.
CREATE TABLE public.guest_member_holds (
  checkout_email text PRIMARY KEY,
  request_id uuid NOT NULL UNIQUE,
  session_id text UNIQUE CHECK(session_id LIKE 'cs\_test\_%')
);
ALTER TABLE public.guest_member_holds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.guest_member_holds FROM PUBLIC,anon,authenticated;

-- Called with the wallet and source profile locked. A spent balance alone
-- is insufficient: every deposit must come from this same paid chain.
CREATE FUNCTION public.guest_pack_balance(p_user uuid,p_latest text,p_balance integer)
RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
  SELECT EXISTS (
    SELECT FROM public.guest_checkouts g JOIN public.guest_checkouts root
      ON root.session_id=coalesce(g.wallet_session_id,g.session_id)
    WHERE g.session_id=p_latest AND g.claimed_by=p_user AND root.device_owner=p_user
      AND root.claimed_by=p_user AND g.billing_interval='once' AND root.billing_interval='once'
      AND g.paid_at IS NOT NULL AND g.claimed_at IS NOT NULL AND g.released_at IS NULL
      AND g.checkout_email=root.checkout_email AND g.device_digest=root.device_digest
      AND p_balance BETWEEN 0 AND g.credits
      AND NOT EXISTS(SELECT FROM public.guest_checkouts n WHERE n.previous_session_id=p_latest
        AND n.released_at IS NULL AND n.claimed_at IS NOT NULL)
      AND EXISTS(SELECT FROM public.credit_ledger WHERE user_id=p_user AND type='purchase'
        AND stripe_session_id=p_latest AND delta=g.credits)
      AND p_balance=(SELECT sum(delta) FROM public.credit_ledger WHERE user_id=p_user)
      AND NOT EXISTS (
        SELECT FROM public.credit_ledger l WHERE l.user_id=p_user AND l.type NOT IN ('consume','refund')
          AND NOT EXISTS (SELECT FROM public.guest_checkouts r WHERE l.type='purchase'
            AND r.session_id=l.stripe_session_id AND coalesce(r.wallet_session_id,r.session_id)=root.session_id
            AND r.claimed_by=p_user AND r.paid_at IS NOT NULL AND r.released_at IS NULL AND r.credits=l.delta)
      )
  );
$$;
REVOKE ALL ON FUNCTION public.guest_pack_balance(uuid,text,integer) FROM PUBLIC,anon,authenticated;

-- Service-role only. Lock the intent first, then the verified profile. Both
-- billing writes and claim ownership commit together, including on retries.
CREATE FUNCTION public.guest_checkout_step(p_action text, p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  g public.guest_checkouts;
  root public.guest_checkouts;
  previous_sid text := p_input->>'previousSession';
  p public.profiles;
  owner_id uuid := (p_input->>'owner')::uuid;
  req uuid := (p_input->>'request')::uuid;
  sid text := p_input->>'session';
  address text := lower(trim(p_input->>'email'));
  device text := p_input->>'deviceDigest';
  member boolean := p_action IN ('member-check','member-start');
  checking boolean := p_action IN ('check','member-check');
  held public.guest_member_holds;
  stale jsonb := '{}'::jsonb;
  ending timestamptz := (p_input->>'periodEnd')::timestamptz;
BEGIN
  IF p_action='recover' THEN
    RETURN jsonb_build_object('pending',coalesce((
      SELECT jsonb_agg(q ORDER BY q.paid_at) FROM public.guest_checkouts q
      JOIN auth.users u ON u.id=owner_id AND u.is_anonymous IS FALSE AND u.email_confirmed_at IS NOT NULL
        AND lower(trim(u.email))=q.checkout_email
      WHERE q.paid_at IS NOT NULL AND q.claimed_by IS NULL
    ),'[]'::jsonb));
  END IF;
  IF p_action='member-bind' THEN
    UPDATE public.guest_member_holds SET session_id=sid
      WHERE request_id=req AND checkout_email=address AND session_id IS NULL AND sid IS NOT NULL;
    RETURN jsonb_build_object('bound',FOUND);
  END IF;
  IF p_action='member-clear' THEN
    DELETE FROM public.guest_member_holds WHERE checkout_email=address AND session_id=sid AND (
      p_input->>'expired'='true' OR EXISTS (SELECT FROM public.credit_ledger WHERE stripe_session_id=sid
        AND delta>0 AND created_at<=now()-interval '5 minutes')
      OR EXISTS (SELECT FROM public.profiles WHERE stripe_subscription_id=p_input->>'subscription'));
    RETURN jsonb_build_object('cleared',FOUND);
  END IF;
  IF member OR p_action IN ('check','start') THEN
    IF req IS NULL OR nullif(address,'') IS NULL OR (NOT member AND (device IS NULL OR device !~ '^[0-9a-f]{64}$'))
      THEN RETURN '{"code":"purchase_exists"}'; END IF;
    -- Different browsers use different request UUIDs. Serialize the final
    -- check and insert by normalized address, with a unique index as backup.
    PERFORM pg_advisory_xact_lock(552028,hashtext(address));
    -- A failed price or customer lookup can leave an intent without a
    -- payable session. Never release a bound session by age alone.
    UPDATE public.guest_checkouts SET released_at=now()
      WHERE checkout_email=address AND session_id IS NULL AND paid_at IS NULL
        AND released_at IS NULL AND created_at<now()-interval '30 minutes';
    IF previous_sid IS NOT NULL THEN
      IF member OR owner_id IS NULL
        THEN RETURN '{"code":"device_mismatch"}'; END IF;
      SELECT * INTO root FROM public.guest_checkouts WHERE device_owner=owner_id FOR UPDATE;
      IF NOT FOUND OR root.claimed_by IS DISTINCT FROM owner_id OR root.device_digest<>device
        OR root.checkout_email<>address OR root.billing_interval<>'once'
        THEN RETURN '{"code":"device_mismatch"}'; END IF;
      PERFORM FROM auth.users WHERE id=owner_id AND is_anonymous IS TRUE AND created_at>=root.paid_at
        AND nullif(trim(email),'') IS NULL AND nullif(trim(phone),'') IS NULL FOR SHARE;
      IF NOT FOUND THEN RETURN '{"code":"device_mismatch"}'; END IF;
      SELECT * INTO p FROM public.profiles WHERE id=owner_id FOR UPDATE;
      IF NOT FOUND OR nullif(trim(p.email),'') IS NOT NULL OR p.account_status IS DISTINCT FROM 'active'
        OR coalesce(p.subscription_status,'free')<>'free' OR coalesce(p.subscription_tier,'free')<>'free'
        OR p.stripe_customer_id IS NOT NULL OR p.stripe_subscription_id IS NOT NULL
        OR p.paid_access_expires_at IS NOT NULL OR p.pack_credits IS DISTINCT FROM 0
        OR EXISTS(SELECT FROM public.generation_reservations WHERE user_id=owner_id AND status='pending')
        OR NOT public.guest_pack_balance(owner_id,previous_sid,0)
        THEN RETURN '{"code":"purchase_exists"}'; END IF;
    END IF;
    SELECT * INTO held FROM public.guest_member_holds WHERE checkout_email=address FOR UPDATE;
    IF FOUND THEN RETURN jsonb_build_object('memberSession',held.session_id); END IF;
    IF EXISTS (SELECT FROM public.guest_checkouts WHERE request_id=req AND
         (checkout_email<>address OR device_digest<>device OR released_at IS NOT NULL OR paid_at IS NOT NULL OR
          previous_session_id IS DISTINCT FROM previous_sid OR
          product IS DISTINCT FROM p_input->>'product' OR billing_interval IS DISTINCT FROM p_input->>'interval'))
      THEN RETURN '{"code":"purchase_exists"}'; END IF;
    IF previous_sid IS NOT NULL AND checking THEN
      SELECT request_id INTO req FROM public.guest_checkouts WHERE previous_session_id=previous_sid
        AND session_id IS NOT NULL AND released_at IS NULL AND paid_at IS NULL AND expires_at>now()
        AND product=p_input->>'product' AND billing_interval=p_input->>'interval'
        AND device_digest=device AND checkout_email=address;
      IF FOUND THEN stale:=jsonb_build_object('reuse',req);
      ELSE req:=(p_input->>'request')::uuid; END IF;
    END IF;
    SELECT * INTO g FROM public.guest_checkouts WHERE checkout_email=address AND released_at IS NULL
      AND (claimed_at IS NULL OR (claimed_at>now()-interval '5 minutes' AND
        (previous_sid IS NULL OR coalesce(wallet_session_id,session_id) IS DISTINCT FROM root.session_id)))
      AND request_id<>req FOR UPDATE;
    IF FOUND THEN
      IF g.paid_at IS NOT NULL OR g.session_id IS NULL OR g.expires_at IS NULL OR g.expires_at>now()
        THEN RETURN '{"code":"purchase_exists"}'; END IF;
      -- Elapsed time is never sufficient. Only the server supplies the ID
      -- after checking the matching expired, unpaid Checkout with Stripe.
      IF checking THEN
        stale:=jsonb_build_object('stale',g.session_id,'request',g.request_id,'customer',g.customer_id);
      ELSIF g.session_id IS DISTINCT FROM p_input->>'expiredSession' THEN RETURN '{"code":"purchase_exists"}';
      ELSE
        UPDATE public.guest_checkouts SET released_at=now() WHERE request_id=g.request_id;
      END IF;
    END IF;
    IF member THEN
      -- Block subscriptions still held by a device. Once transferred, the
      -- member's usual subscription and portal checks apply.
      IF p_input->>'interval'<>'once' AND EXISTS (
        SELECT FROM public.guest_checkouts q JOIN public.guest_checkouts w
          ON w.session_id=coalesce(q.wallet_session_id,q.session_id)
        JOIN public.profiles pr ON pr.id=w.device_owner
        WHERE q.checkout_email=address AND q.claimed_by=w.device_owner AND q.billing_interval<>'once'
          AND (pr.subscription_status NOT IN ('free','canceled','incomplete_expired') OR pr.paid_access_expires_at>now())
      ) THEN RETURN '{"code":"purchase_exists"}'; END IF;
      IF checking THEN RETURN stale||'{"checked":true}'::jsonb; END IF;
      INSERT INTO public.guest_member_holds(checkout_email,request_id) VALUES(address,req);
      RETURN '{"reserved":true}';
    END IF;
    IF EXISTS (SELECT FROM public.profiles pr LEFT JOIN auth.users u ON u.id=pr.id
         WHERE (lower(trim(pr.email))=address OR lower(trim(u.email))=address) AND pr.account_status<>'active')
      OR EXISTS (SELECT FROM public.guest_checkouts q JOIN public.profiles pr ON pr.id=q.claimed_by
         WHERE q.checkout_email=address AND (pr.account_status<>'active' OR
           (p_input->>'interval'<>'once' AND (pr.subscription_status NOT IN ('free','canceled','incomplete_expired')
             OR pr.paid_access_expires_at>now()))))
      THEN RETURN '{"code":"purchase_exists"}'; END IF;
    SELECT pr.* INTO p FROM public.profiles pr LEFT JOIN auth.users u ON u.id=pr.id
      WHERE lower(trim(pr.email))=address OR lower(trim(u.email))=address
      ORDER BY (coalesce(pr.subscription_status,'free') NOT IN ('free','canceled','incomplete_expired')) DESC LIMIT 1;
    IF p_input->>'interval'<>'once' AND
      (coalesce(p.subscription_status,'free') NOT IN ('free','canceled','incomplete_expired') OR p.paid_access_expires_at>now()
        OR (SELECT count(*) FROM public.profiles pr LEFT JOIN auth.users u ON u.id=pr.id
          WHERE lower(trim(pr.email))=address OR lower(trim(u.email))=address)>1)
      THEN RETURN '{"code":"purchase_exists"}'; END IF;
    IF p_action='check' THEN
      RETURN stale||jsonb_build_object('checked',true,'existingCustomer',p.stripe_customer_id,'existingSubscription',p.stripe_subscription_id);
    END IF;
    IF p.stripe_customer_id IS DISTINCT FROM p_input->>'existingCustomer' OR
       p.stripe_subscription_id IS DISTINCT FROM p_input->>'existingSubscription'
      THEN RETURN '{"code":"purchase_exists"}'; END IF;
    INSERT INTO public.guest_checkouts(request_id,product,billing_interval,price_id,amount,credits,checkout_email,device_digest,wallet_session_id,previous_session_id)
    VALUES(req,p_input->>'product',p_input->>'interval',p_input->>'price',(p_input->>'amount')::integer,(p_input->>'credits')::integer,address,device,root.session_id,previous_sid)
    ON CONFLICT DO NOTHING;
  END IF;
  IF p_action='claim' THEN
    -- Serialize grants and verified recovery on the original device receipt.
    SELECT * INTO root FROM public.guest_checkouts WHERE session_id=(
      SELECT coalesce(wallet_session_id,session_id) FROM public.guest_checkouts WHERE session_id=sid
    ) FOR UPDATE;
  END IF;
  SELECT * INTO g FROM public.guest_checkouts
    WHERE CASE WHEN req IS NULL THEN session_id=sid ELSE request_id=req END FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"code":"missing"}'; END IF;
  IF p_action='start' THEN
    IF g.checkout_email IS DISTINCT FROM address OR g.device_digest IS DISTINCT FROM device OR g.released_at IS NOT NULL OR
      g.previous_session_id IS DISTINCT FROM previous_sid OR g.wallet_session_id IS DISTINCT FROM root.session_id OR
      g.product IS DISTINCT FROM p_input->>'product' OR g.billing_interval IS DISTINCT FROM p_input->>'interval'
      OR g.price_id IS DISTINCT FROM p_input->>'price' OR g.amount IS DISTINCT FROM (p_input->>'amount')::integer
      OR g.credits IS DISTINCT FROM (p_input->>'credits')::integer
      OR g.paid_at IS NOT NULL OR (g.session_id IS NULL AND g.created_at < now()-interval '23 hours')
    THEN RETURN '{"code":"purchase_exists"}'; END IF;
    RETURN to_jsonb(g);
  ELSIF p_action='customer' THEN
    IF g.checkout_email IS DISTINCT FROM address OR g.released_at IS NOT NULL OR g.paid_at IS NOT NULL
      OR nullif(p_input->>'customer','') IS NULL OR (g.customer_id IS NOT NULL AND g.customer_id<>p_input->>'customer')
      THEN RETURN '{"code":"purchase_exists"}'; END IF;
    UPDATE public.guest_checkouts SET customer_id=p_input->>'customer' WHERE request_id=req;
    RETURN '{"bound":true}';
  ELSIF p_action='state' THEN
    RETURN to_jsonb(g);
  ELSIF p_action='observe' THEN
    -- An invoice or subscription event may predate Checkout. While pending,
    -- require claims to re-read the latest Stripe state after each change.
    IF g.claimed_by IS NULL THEN
      UPDATE public.guest_checkouts SET revision=revision+1 WHERE request_id=req;
      RETURN '{"pending":true}';
    END IF;
    RETURN jsonb_build_object('pending',NOT EXISTS(
      SELECT FROM public.profiles WHERE id=g.claimed_by AND stripe_customer_id=g.customer_id
        AND stripe_subscription_id=g.payment_id AND stripe_subscription_id=p_input->>'subscription'
    ));
  END IF;
  IF sid IS NULL OR (g.session_id IS NOT NULL AND g.session_id<>sid)
    THEN RETURN '{"code":"request_conflict"}'; END IF;
  IF p_action='bind' THEN
    IF g.released_at IS NOT NULL OR g.paid_at IS NOT NULL OR g.customer_id IS DISTINCT FROM p_input->>'customer'
       OR g.customer_id IS NULL THEN RETURN '{"code":"purchase_exists"}'; END IF;
    UPDATE public.guest_checkouts SET session_id=sid,expires_at=(p_input->>'expiresAt')::timestamptz WHERE request_id=req;
    RETURN '{"bound":true}';
  ELSIF p_action='paid' THEN
    IF g.price_id IS DISTINCT FROM p_input->>'price' OR g.amount IS DISTINCT FROM (p_input->>'amount')::integer
      OR g.checkout_email IS DISTINCT FROM p_input->>'email' OR nullif(p_input->>'payment','') IS NULL
      OR g.released_at IS NOT NULL OR g.customer_id IS NULL OR g.customer_id IS DISTINCT FROM p_input->>'customer'
    THEN RETURN '{"code":"payment_unavailable"}'; END IF;
    IF g.paid_at IS NULL THEN
      UPDATE public.guest_checkouts SET session_id=sid,
        payment_id=p_input->>'payment',paid_at=now() WHERE request_id=req;
    ELSIF g.payment_id IS DISTINCT FROM p_input->>'payment' OR g.checkout_email IS DISTINCT FROM p_input->>'email'
      OR g.customer_id IS DISTINCT FROM p_input->>'customer' THEN RETURN '{"code":"request_conflict"}';
    END IF;
    RETURN '{"paid":true}';
  END IF;
  IF p_action IS DISTINCT FROM 'claim' OR owner_id IS NULL OR g.paid_at IS NULL THEN RETURN '{"code":"payment_pending"}'; END IF;
  -- Check the anonymous identity against the original paid receipt, even
  -- for a later purchase or replay. Never assign the buyer email.
  IF device IS NOT NULL THEN
    IF g.device_digest<>device OR root.device_digest IS DISTINCT FROM device OR
       (g.previous_session_id IS NOT NULL AND
        (root.device_owner IS DISTINCT FROM owner_id OR root.claimed_by IS DISTINCT FROM owner_id OR
         root.checkout_email IS DISTINCT FROM g.checkout_email)) OR
       (g.claimed_by IS NOT NULL AND
       (g.claimed_by<>owner_id OR root.device_owner IS DISTINCT FROM owner_id))
      THEN RETURN '{"code":"device_mismatch"}'; END IF;
    PERFORM 1 FROM auth.users WHERE id=owner_id AND is_anonymous IS TRUE
      AND nullif(trim(email),'') IS NULL AND nullif(trim(phone),'') IS NULL
      AND created_at>=root.paid_at FOR UPDATE;
    IF NOT FOUND THEN RETURN '{"code":"device_mismatch"}'; END IF;
  END IF;
  IF g.claimed_by IS NOT NULL THEN
    RETURN jsonb_build_object('claimed',g.claimed_by=owner_id);
  END IF;
  IF g.revision IS DISTINCT FROM (p_input->>'revision')::integer THEN RETURN '{"code":"payment_pending"}'; END IF;
  IF device IS NOT NULL AND g.previous_session_id IS NULL THEN
    INSERT INTO public.profiles(id,email,free_trial_limit,free_lifetime_generations_used)
      VALUES(owner_id,NULL,1,1) ON CONFLICT(id) DO NOTHING;
  END IF;
  SELECT * INTO p FROM public.profiles WHERE id=owner_id FOR UPDATE;
  IF device IS NOT NULL THEN
    IF NOT FOUND OR nullif(trim(p.email),'') IS NOT NULL OR p.account_status IS DISTINCT FROM 'active'
      OR coalesce(p.subscription_status,'free')<>'free' OR coalesce(p.subscription_tier,'free')<>'free'
      OR p.stripe_customer_id IS NOT NULL OR p.stripe_subscription_id IS NOT NULL
      OR p.paid_access_expires_at IS NOT NULL OR coalesce(p.pack_credits,0)<>0
      OR (g.previous_session_id IS NULL AND EXISTS(SELECT FROM public.guest_checkouts WHERE device_owner=owner_id OR claimed_by=owner_id))
      THEN RETURN '{"code":"device_mismatch"}'; END IF;
    IF g.previous_session_id IS NOT NULL AND (
      EXISTS(SELECT FROM public.generation_reservations WHERE user_id=owner_id AND status='pending')
      OR NOT public.guest_pack_balance(owner_id,g.previous_session_id,0)
    ) THEN RETURN '{"code":"payment_pending"}'; END IF;
  ELSIF NOT FOUND OR lower(trim(p.email)) IS DISTINCT FROM g.checkout_email OR NOT EXISTS(
    SELECT FROM auth.users WHERE id=owner_id AND is_anonymous IS FALSE AND email_confirmed_at IS NOT NULL AND lower(trim(email))=g.checkout_email
  ) THEN RETURN '{"code":"email_mismatch"}'; END IF;
  IF g.billing_interval='once' THEN
    PERFORM public.grant_credit_pack(owner_id,sid,g.credits,jsonb_build_object('pack_id',g.product,'source','guest_checkout'));
    IF NOT EXISTS(SELECT FROM public.credit_ledger WHERE stripe_session_id=sid AND user_id=owner_id AND delta=g.credits)
      THEN RAISE EXCEPTION 'Conflicting credit grant'; END IF;
  ELSE
    IF p.subscription_status IN ('active','trialing','canceling','past_due','unpaid','incomplete') OR
      p.paid_access_expires_at>now() OR
      EXISTS(SELECT FROM public.profiles WHERE id<>owner_id AND (stripe_customer_id=g.customer_id OR stripe_subscription_id=g.payment_id))
    THEN RETURN '{"code":"subscription_conflict"}'; END IF;
    IF ending IS NULL OR ending<=now() OR nullif(p_input->>'invoice','') IS NULL THEN RETURN '{"code":"payment_unavailable"}'; END IF;
    UPDATE public.profiles SET stripe_customer_id=g.customer_id,stripe_subscription_id=g.payment_id,
      subscription_tier=g.product,subscription_status=CASE WHEN (p_input->>'canceling')::boolean THEN 'canceling' ELSE 'active' END,
      seller_interval=g.billing_interval,current_period_end=ending,is_legacy_plan=false,paid_access_expires_at=NULL,
      custom_daily_limit=NULL,custom_monthly_limit=NULL,custom_limit_expires_at=NULL
      WHERE id=owner_id;
    PERFORM public.reset_monthly_usage_for_paid_invoice(owner_id,g.payment_id,p_input->>'invoice',ending);
  END IF;
  IF device IS NOT NULL THEN
    UPDATE public.profiles SET free_lifetime_generations_used=free_trial_limit WHERE id=owner_id;
  END IF;
  UPDATE public.guest_checkouts SET claimed_by=owner_id,claimed_at=now(),
    device_owner=CASE WHEN device IS NOT NULL AND g.previous_session_id IS NULL THEN owner_id END WHERE session_id=sid;
  RETURN '{"claimed":true}';
END;
$$;
REVOKE ALL ON FUNCTION public.guest_checkout_step(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.guest_checkout_step(text,jsonb) TO service_role;
COMMIT;
