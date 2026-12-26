-- Apply after 2026-12-26_native_generation.sql. Keep sandbox and live
-- databases separate. Raw Play tokens, signed data and store credentials
-- are never written to these tables or put in profile fields.
BEGIN;
SET LOCAL lock_timeout='250ms';

CREATE TABLE public.native_store_accounts(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  mode text NOT NULL CHECK(mode IN ('sandbox','production')),
  created_at timestamptz NOT NULL DEFAULT now(),
  attempts int NOT NULL DEFAULT 0,
  attempt_window timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX native_store_owner ON public.native_store_accounts(owner_id,mode,created_at);
CREATE TABLE public.native_store_receipts(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.native_store_accounts(id),
  mode text NOT NULL CHECK(mode IN ('sandbox','production')),
  platform text NOT NULL CHECK(platform IN ('android','ios')),
  original text NOT NULL CHECK(length(original) BETWEEN 1 AND 128),
  purchase text NOT NULL CHECK(length(purchase) BETWEEN 1 AND 128),
  product text NOT NULL CHECK(product IN ('credits_10','credits_30','starter_monthly','pro_monthly','starter_annual','pro_annual')),
  state text NOT NULL CHECK(state IN ('active','canceling','inactive','revoked','replaced')),
  remaining int NOT NULL DEFAULT 0 CHECK(remaining BETWEEN 0 AND 30),
  period_end timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz NOT NULL,
  UNIQUE(mode,platform,original),
  UNIQUE(mode,platform,purchase),
  CHECK((product IN ('credits_10','credits_30'))=(period_end IS NULL))
);
CREATE INDEX native_store_receipt_owner ON public.native_store_receipts(account_id);
CREATE TABLE public.native_store_links(
  guest uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  destination uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  CHECK(guest<>destination)
);
ALTER TABLE public.native_store_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.native_store_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.native_store_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.native_store_accounts,public.native_store_receipts,public.native_store_links
  FROM PUBLIC,anon,authenticated,service_role;
-- Shared DDL and billing access are deferred to activate-store.sql.

-- Attribute individual holds to their pack so an App Store refund never
-- subtracts a different seller purchase or an unrelated Stripe credit.
CREATE FUNCTION public.native_pack_hold() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path='' AS $$
DECLARE receipt_id uuid;
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT r.id INTO receipt_id FROM public.native_store_receipts r
      JOIN public.native_store_accounts a ON a.id=r.account_id
      WHERE a.owner_id=NEW.user_id AND r.remaining>0 AND r.period_end IS NULL AND r.state='active'
      ORDER BY r.created_at,r.id LIMIT 1 FOR UPDATE OF r;
    IF FOUND THEN
      UPDATE public.native_store_receipts SET remaining=remaining-1 WHERE id=receipt_id;
      NEW.metadata:=coalesce(NEW.metadata,'{}')||jsonb_build_object('nativePack',receipt_id);
    END IF;
  ELSIF OLD.metadata ? 'nativePack' THEN
    -- The standard refund procedure has already returned one credit.
    UPDATE public.native_store_receipts SET remaining=remaining+1
      WHERE id=(OLD.metadata->>'nativePack')::uuid AND state='active';
    IF NOT FOUND THEN
      UPDATE public.profiles SET pack_credits=pack_credits-1 WHERE id=NEW.user_id;
      INSERT INTO public.credit_ledger(user_id,type,delta,balance_after,metadata)
        SELECT id,'adjustment',-1,pack_credits,jsonb_build_object('source','native_refund','reservation',NEW.id)
        FROM public.profiles WHERE id=NEW.user_id;
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.native_pack_hold() FROM PUBLIC,anon,authenticated,service_role;

-- Transfer only a native guest wallet. Member-to-member transfers, Stripe
-- guest claims and merging subscriptions are not supported. Both parties
-- are re-read from Auth and all reservations must be settled first.
CREATE FUNCTION public.move_native_wallet(source_id uuid,dest_id uuid,is_restore boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  src public.profiles;
  dst public.profiles;
  dest_auth auth.users;
  balance integer;
BEGIN
  IF source_id IS NULL OR dest_id IS NULL OR source_id=dest_id THEN RAISE EXCEPTION 'invalid_owner' USING ERRCODE='PT409'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(source_id::text,552038));
  PERFORM FROM auth.users WHERE id IN (source_id,dest_id) ORDER BY id FOR SHARE;
  IF NOT EXISTS(SELECT FROM auth.users WHERE id=source_id AND is_anonymous IS TRUE
      AND raw_app_meta_data->>'native_mobile'='true' AND nullif(email,'') IS NULL AND nullif(phone,'') IS NULL)
    THEN RAISE EXCEPTION 'account_mismatch' USING ERRCODE='PT409'; END IF;
  SELECT * INTO dest_auth FROM auth.users WHERE id=dest_id;
  IF NOT FOUND OR (dest_auth.is_anonymous IS TRUE AND
      (NOT is_restore OR dest_auth.raw_app_meta_data->>'native_mobile' IS DISTINCT FROM 'true'))
    OR (dest_auth.is_anonymous IS NOT TRUE AND (dest_auth.email_confirmed_at IS NULL OR nullif(dest_auth.email,'') IS NULL))
    OR EXISTS(SELECT FROM public.native_store_links WHERE guest=dest_id)
    THEN RAISE EXCEPTION 'account_mismatch' USING ERRCODE='PT409'; END IF;
  IF EXISTS(SELECT FROM public.native_store_links WHERE guest=source_id AND destination=dest_id) THEN RETURN; END IF;
  IF EXISTS(SELECT FROM public.native_store_links WHERE guest=source_id)
    THEN RAISE EXCEPTION 'account_mismatch' USING ERRCODE='PT409'; END IF;
  IF EXISTS(SELECT FROM public.native_guest_drafts WHERE owner_id IN (source_id,dest_id)
      AND ((state='pending' AND started>now()-interval '5 minutes')
        OR (front_state='pending' AND front_started>now()-interval '5 minutes')))
    THEN RAISE EXCEPTION 'payment_pending' USING ERRCODE='PT409'; END IF;
  INSERT INTO public.profiles(id,email,free_trial_limit,free_lifetime_generations_used)
    VALUES(source_id,NULL,1,1) ON CONFLICT(id) DO NOTHING;
  INSERT INTO public.profiles(id,email) VALUES(dest_id,nullif(dest_auth.email,'')) ON CONFLICT(id) DO NOTHING;
  PERFORM FROM public.profiles WHERE id IN (source_id,dest_id) ORDER BY id FOR UPDATE;
  SELECT * INTO dst FROM public.profiles WHERE id=dest_id;
  SELECT * INTO src FROM public.profiles WHERE id=source_id;
  IF dst.account_status IS DISTINCT FROM 'active' OR
     (src.id IS NOT NULL AND (src.account_status IS DISTINCT FROM 'active' OR src.stripe_customer_id IS NOT NULL
       OR src.stripe_subscription_id IS NOT NULL OR nullif(src.email,'') IS NOT NULL))
    THEN RAISE EXCEPTION 'account_mismatch' USING ERRCODE='PT409'; END IF;
  IF EXISTS(SELECT FROM public.generation_reservations WHERE user_id IN (source_id,dest_id) AND status='pending')
    THEN RAISE EXCEPTION 'payment_pending' USING ERRCODE='PT409'; END IF;
  SELECT coalesce(sum(r.remaining),0) INTO balance FROM public.native_store_receipts r
    JOIN public.native_store_accounts a ON a.id=r.account_id WHERE a.owner_id=source_id AND r.state='active';
  IF coalesce(src.pack_credits,0)<>balance THEN RAISE EXCEPTION 'balance_conflict' USING ERRCODE='PT409'; END IF;
  IF src.native_plan_id IS NOT NULL AND src.current_period_end>now() THEN
    IF dst.native_plan_id IS NOT NULL OR dst.subscription_status NOT IN ('free','canceled','incomplete_expired')
      OR dst.stripe_subscription_id IS NOT NULL OR dst.paid_access_expires_at IS NOT NULL OR dst.current_period_end>now()
      THEN RAISE EXCEPTION 'subscription_conflict' USING ERRCODE='PT409'; END IF;
    UPDATE public.profiles SET native_plan_id=src.native_plan_id,
      subscription_tier=src.subscription_tier,subscription_status=src.subscription_status,
      seller_interval=src.seller_interval,current_period_end=src.current_period_end,
      paid_access_expires_at=src.current_period_end,
      api_calls_this_month=CASE WHEN src.seller_interval='annual' AND src.seller_reset_at<=now() THEN 0
        ELSE src.api_calls_this_month END,last_api_call_reset=src.last_api_call_reset WHERE id=dest_id;
  END IF;
  IF balance>0 THEN
    UPDATE public.profiles SET pack_credits=pack_credits+balance WHERE id=dest_id;
    INSERT INTO public.credit_ledger(user_id,type,delta,balance_after,metadata) VALUES
      (source_id,'adjustment',-balance,0,'{"source":"native_link"}'),
      (dest_id,'adjustment',balance,dst.pack_credits+balance,'{"source":"native_link"}');
  END IF;
  IF dest_auth.is_anonymous THEN
    UPDATE public.profiles SET free_lifetime_generations_used=greatest(free_lifetime_generations_used,1) WHERE id=dest_id;
  ELSE
    -- Match first_draft_step('claim'). Preserve existing members' balances.
    UPDATE public.profiles p SET free_lifetime_generations_used=1
      FROM public.native_guest_drafts d
      WHERE p.id=dest_id AND d.owner_id=source_id AND d.state='succeeded'
        AND p.created_at>=d.started AND p.subscription_status='free'
        AND coalesce(p.free_lifetime_generations_used,0)=0
        AND coalesce(p.pack_credits,0)=0 AND coalesce(p.paid_access_expires_at<=now(),true);
  END IF;
  -- Only a verified link supplies both sessions. Store recovery by itself
  -- must never transfer private seller content between identities.
  IF NOT is_restore AND NOT EXISTS(SELECT FROM public.native_guest_drafts WHERE owner_id=dest_id) THEN
    UPDATE public.native_guest_drafts SET owner_id=dest_id WHERE owner_id=source_id AND state='succeeded';
  END IF;
  UPDATE public.profiles SET pack_credits=0,free_lifetime_generations_used=free_trial_limit,
    native_plan_id=NULL,seller_interval=NULL,subscription_status='free',subscription_tier='free',
    current_period_end=NULL,paid_access_expires_at=now() WHERE id=source_id;
  UPDATE public.native_store_accounts SET owner_id=dest_id WHERE owner_id=source_id;
  INSERT INTO public.native_store_links(guest,destination) VALUES(source_id,dest_id);
END $$;
REVOKE ALL ON FUNCTION public.move_native_wallet(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.native_store_step(p_action text,p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  owner_id_arg uuid:=(p_input->>'owner')::uuid;
  store_mode text:=p_input->>'mode';
  platform_arg text:=p_input->>'platform';
  product_arg text:=p_input->>'product';
  reference text:=p_input->>'original';
  tx text:=p_input->>'transaction';
  new_state text:=p_input->>'state';
  expiry timestamptz:=(p_input->>'expires')::timestamptz;
  observed timestamptz:=(p_input->>'observedAt')::timestamptz;
  account public.native_store_accounts;
  receipt public.native_store_receipts;
  current_plan public.native_store_receipts;
  p public.profiles;
  buyer auth.users;
  activated boolean:=false;
  credit_count int;
  credit_delta int:=0;
  monthly_refill boolean;
  can_restore boolean:=coalesce((p_input->>'restore')::boolean,false);
BEGIN
  IF p_action='link' THEN
    PERFORM pg_advisory_xact_lock(552045,1);
    PERFORM public.move_native_wallet((p_input->>'guest')::uuid,owner_id_arg,false);
    RETURN '{"linked":true}';
  END IF;
  IF store_mode IS NULL OR store_mode NOT IN ('production','sandbox') THEN RETURN '{"code":"invalid_mode"}'; END IF;
  IF p_action='access' THEN
    RETURN jsonb_build_object('paid',EXISTS(
      SELECT FROM public.native_store_accounts a JOIN public.native_store_receipts r ON r.account_id=a.id
      WHERE a.owner_id=owner_id_arg AND a.mode=store_mode AND r.state IN ('active','canceling')
        AND (r.period_end IS NULL OR r.period_end>now())));
  END IF;

  -- Only short local mutations take this lock. Store API requests always
  -- complete outside the transaction. This also serializes guest transfers.
  PERFORM pg_advisory_xact_lock(552045,1);
  IF p_action IN ('start','admit') THEN
    SELECT * INTO buyer FROM auth.users WHERE id=owner_id_arg FOR SHARE;
    IF NOT FOUND OR (buyer.is_anonymous AND buyer.raw_app_meta_data->>'native_mobile' IS DISTINCT FROM 'true')
      OR EXISTS(SELECT FROM public.native_store_links WHERE guest=owner_id_arg) THEN RETURN '{"code":"account_mismatch"}'; END IF;
    SELECT * INTO p FROM public.profiles WHERE id=owner_id_arg FOR UPDATE;
    -- Do not invite payment on an account unable to generate. A purchase
    -- that already completed still needs verification and settlement.
    IF p_action='start' AND FOUND THEN
      IF p.account_status IS DISTINCT FROM 'active' THEN RETURN '{"code":"account_inactive"}'; END IF;
      IF p.subscription_status IN ('past_due','unpaid') OR p.paid_access_expires_at<=now()
        THEN RETURN '{"code":"payment_required"}'; END IF;
    END IF;
    IF p_action='start' AND product_arg IN ('starter_monthly','pro_monthly','starter_annual','pro_annual') AND
      (p.subscription_status NOT IN ('free','canceled','incomplete_expired') OR
        p.stripe_subscription_id IS NOT NULL OR p.current_period_end>now() OR p.paid_access_expires_at IS NOT NULL)
      THEN RETURN '{"code":"subscription_conflict"}'; END IF;
    SELECT * INTO account FROM public.native_store_accounts WHERE owner_id=owner_id_arg AND mode=store_mode
      ORDER BY created_at,id LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO public.native_store_accounts(owner_id,mode) VALUES(owner_id_arg,store_mode) RETURNING * INTO account;
    END IF;
    IF account.attempt_window<now()-interval '1 minute' THEN
      UPDATE public.native_store_accounts SET attempts=1,attempt_window=now() WHERE id=account.id;
    ELSIF account.attempts>=50 THEN RETURN '{"code":"rate_limited"}';
    ELSE UPDATE public.native_store_accounts SET attempts=attempts+1 WHERE id=account.id;
    END IF;
    RETURN jsonb_build_object('accountToken',account.id);
  END IF;

  IF p_action IS DISTINCT FROM 'settle' OR observed IS NULL OR observed>now()+interval '5 minutes'
    OR reference IS NULL OR tx IS NULL OR platform_arg IS NULL OR new_state IS NULL
    OR new_state NOT IN ('active','canceling','inactive','revoked')
    OR product_arg IS NULL OR product_arg NOT IN ('credits_10','credits_30','starter_monthly','pro_monthly','starter_annual','pro_annual')
    THEN RETURN '{"code":"invalid_purchase"}'; END IF;
  credit_count:=CASE product_arg WHEN 'credits_10' THEN 10 WHEN 'credits_30' THEN 30 ELSE 0 END;
  IF (credit_count>0)<>(expiry IS NULL) OR (credit_count>0 AND (tx<>reference OR new_state NOT IN ('active','revoked')))
    THEN RETURN '{"code":"invalid_purchase"}'; END IF;
  IF expiry<=now() AND new_state<>'revoked' THEN new_state:='inactive'; END IF;
  SELECT * INTO account FROM public.native_store_accounts
    WHERE id=(p_input->>'accountToken')::uuid AND mode=store_mode FOR UPDATE;
  IF NOT FOUND OR account.owner_id IS NULL THEN RETURN '{"code":"unknown_owner"}'; END IF;
  SELECT * INTO receipt FROM public.native_store_receipts
    WHERE mode=store_mode AND platform=platform_arg AND original=reference;
  IF receipt.id IS NOT NULL AND (receipt.account_id<>account.id OR
      (credit_count>0 AND receipt.product<>product_arg) OR (receipt.period_end IS NULL)<>(expiry IS NULL))
    THEN RETURN '{"code":"account_mismatch"}'; END IF;
  IF owner_id_arg IS NOT NULL AND owner_id_arg<>account.owner_id THEN
    IF NOT can_restore OR new_state NOT IN ('active','canceling') OR receipt.state IN ('revoked','replaced')
      THEN RETURN '{"code":"account_mismatch"}'; END IF;
    -- The store proof may only restore an existing anonymous wallet. It
    -- cannot move a verified member's purchases to a new phone user.
    PERFORM public.move_native_wallet(account.owner_id,owner_id_arg,true);
  ELSE owner_id_arg:=account.owner_id; END IF;
  SELECT * INTO buyer FROM auth.users WHERE id=owner_id_arg FOR SHARE;
  IF NOT FOUND OR EXISTS(SELECT FROM public.native_store_links WHERE guest=owner_id_arg)
    THEN RAISE EXCEPTION 'account_mismatch' USING ERRCODE='PT409'; END IF;
  INSERT INTO public.profiles(id,email) VALUES(owner_id_arg,nullif(buyer.email,'')) ON CONFLICT(id) DO NOTHING;
  SELECT * INTO p FROM public.profiles WHERE id=owner_id_arg FOR UPDATE;
  -- Generation reservations lock profiles before their receipt. Use the same order here.
  SELECT * INTO receipt FROM public.native_store_receipts
    WHERE mode=store_mode AND platform=platform_arg AND original=reference FOR UPDATE;
  IF receipt.id IS NOT NULL AND (receipt.checked_at>observed OR receipt.state='replaced'
      OR (receipt.state='revoked' AND receipt.purchase=tx)) THEN
    RETURN jsonb_build_object('applied',false,'status',
      CASE WHEN receipt.state IN ('active','canceling') AND (receipt.period_end IS NULL OR receipt.period_end>now())
        THEN 'granted' ELSE 'revoked' END);
  END IF;
  IF receipt.id IS NULL THEN
    INSERT INTO public.native_store_receipts(account_id,mode,platform,original,purchase,product,state,period_end,checked_at)
      VALUES(account.id,store_mode,platform_arg,reference,tx,product_arg,new_state,expiry,observed)
      RETURNING * INTO receipt;
    activated:=new_state IN ('active','canceling');
  END IF;

  IF credit_count>0 THEN
    IF activated THEN credit_delta:=credit_count;
    ELSIF new_state='revoked' THEN credit_delta:=-receipt.remaining;
    END IF;
    IF credit_delta<>0 THEN
      IF coalesce(p.pack_credits,0)+credit_delta<0 THEN RAISE EXCEPTION 'balance_conflict' USING ERRCODE='PT409'; END IF;
      UPDATE public.profiles SET pack_credits=pack_credits+credit_delta WHERE id=owner_id_arg;
      INSERT INTO public.credit_ledger(user_id,type,delta,balance_after,metadata)
        VALUES(owner_id_arg,CASE WHEN credit_delta>0 THEN 'purchase' ELSE 'adjustment' END,credit_delta,
          p.pack_credits+credit_delta,jsonb_build_object('source','native_store','platform',platform_arg,'receipt',receipt.id));
    END IF;
  ELSIF new_state IN ('active','canceling') THEN
    IF p.native_plan_id IS NOT NULL AND p.native_plan_id<>receipt.id THEN
      SELECT * INTO current_plan FROM public.native_store_receipts WHERE id=p.native_plan_id FOR UPDATE;
      IF current_plan.period_end>now() AND (platform_arg<>'android' OR current_plan.platform<>'android'
           OR current_plan.original IS DISTINCT FROM p_input->>'prior')
        THEN RAISE EXCEPTION 'subscription_conflict' USING ERRCODE='PT409'; END IF;
      UPDATE public.native_store_receipts SET state='replaced' WHERE id=p.native_plan_id;
    ELSIF p.native_plan_id IS NULL AND (p.subscription_status NOT IN ('free','canceled','incomplete_expired')
      OR p.current_period_end>now() OR p.paid_access_expires_at IS NOT NULL)
      THEN RAISE EXCEPTION 'subscription_conflict' USING ERRCODE='PT409';
    END IF;
    IF p.stripe_subscription_id IS NOT NULL THEN RAISE EXCEPTION 'subscription_conflict' USING ERRCODE='PT409'; END IF;
    monthly_refill:=activated OR receipt.purchase<>tx;
    -- Replaying a receipt or extending grace never refreshes usage.
    UPDATE public.profiles SET native_plan_id=receipt.id,
      subscription_tier=split_part(product_arg,'_',1),subscription_status=new_state,
      seller_interval=split_part(product_arg,'_',2),current_period_end=expiry,paid_access_expires_at=expiry,
      api_calls_this_month=CASE WHEN monthly_refill THEN 0 ELSE api_calls_this_month END,
      last_api_call_reset=CASE WHEN monthly_refill THEN now() ELSE last_api_call_reset END WHERE id=owner_id_arg;
    activated:=monthly_refill;
  ELSIF p.native_plan_id=receipt.id AND p.stripe_subscription_id IS NULL THEN
    UPDATE public.profiles SET native_plan_id=NULL,subscription_tier='free',subscription_status='free',
      seller_interval=NULL,current_period_end=NULL,paid_access_expires_at=NULL WHERE id=owner_id_arg;
  END IF;
  IF buyer.is_anonymous THEN
    UPDATE public.profiles SET free_lifetime_generations_used=free_trial_limit WHERE id=owner_id_arg;
  END IF;
  UPDATE public.native_store_receipts SET state=new_state,remaining=remaining+credit_delta,
    purchase=tx,product=product_arg,period_end=expiry,checked_at=observed WHERE id=receipt.id;
  RETURN jsonb_build_object('applied',activated OR credit_delta<>0,'status',
    CASE WHEN new_state IN ('active','canceling') THEN 'granted' ELSE 'revoked' END);
EXCEPTION
  WHEN SQLSTATE 'PT409' THEN RETURN jsonb_build_object('code',SQLERRM);
  WHEN unique_violation THEN RETURN '{"code":"purchase_conflict"}';
END $$;
REVOKE ALL ON FUNCTION public.native_store_step(text,jsonb) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.native_store_step(text,jsonb) FROM service_role;
COMMIT;
