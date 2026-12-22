-- Local checkout pilot. Apply after 2026-12-23_guest_checkout.sql.
BEGIN;
SET LOCAL lock_timeout='3s';

CREATE INDEX guest_checkout_device_recovery ON public.guest_checkouts(checkout_email)
  WHERE device_owner IS NOT NULL AND paid_at IS NOT NULL AND released_at IS NULL;

-- Discover receipts by the verified Auth address. After payment verification,
-- lock one receipt and both accounts, then move the entitlement in one commit.
CREATE FUNCTION public.recover_guest_purchase(p_owner uuid, p_session text, p_verified jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  g public.guest_checkouts;
  root public.guest_checkouts;
  src public.profiles;
  dst public.profiles;
  address text;
  balance integer;
  refill boolean;
BEGIN
  IF p_verified IS NULL THEN
    SELECT lower(trim(email)) INTO address FROM auth.users WHERE id=p_owner
      AND is_anonymous IS FALSE AND email_confirmed_at IS NOT NULL;
    IF nullif(address,'') IS NULL THEN RETURN '{"code":"email_mismatch"}'; END IF;
    RETURN (
      SELECT jsonb_build_object(
        'claimed',coalesce(bool_or(claimed_by=p_owner),false),
        'pending',coalesce(jsonb_agg(jsonb_build_object(
          'request_id',request_id,'session_id',session_id,'payment_id',payment_id,
          'checkout_email',checkout_email,'customer_id',customer_id,'price_id',price_id,
          'amount',amount,'billing_interval',billing_interval) ORDER BY paid_at)
          FILTER(WHERE claimed_by=device_owner AND device_owner<>p_owner),'[]'::jsonb))
      FROM (
        -- Earlier packs have been spent. Verify the newest settled receipt
        -- holding the balance, even when recovery started from an older ID.
        SELECT r.request_id,r.session_id,r.payment_id,r.checkout_email,r.customer_id,r.price_id,
          r.amount,r.billing_interval,r.paid_at,r.claimed_by,w.device_owner
        FROM public.guest_checkouts w JOIN public.guest_checkouts r
          ON coalesce(r.wallet_session_id,r.session_id)=w.session_id
        WHERE w.checkout_email=address AND w.device_owner IS NOT NULL AND r.checkout_email=address
          AND r.paid_at IS NOT NULL AND r.released_at IS NULL AND r.claimed_at IS NOT NULL
          AND (p_session IS NULL OR EXISTS (SELECT FROM public.guest_checkouts requested
            WHERE requested.session_id=p_session AND requested.paid_at IS NOT NULL
              AND coalesce(requested.wallet_session_id,requested.session_id)=w.session_id))
          -- Automatic sign-in skips the spent wallet while a repeat order
          -- awaits its signed webhook. Other receipts can still recover.
          AND NOT EXISTS (SELECT FROM public.guest_checkouts n WHERE n.previous_session_id=r.session_id
            AND n.released_at IS NULL AND (n.claimed_at IS NOT NULL OR
              (p_session IS NULL AND n.paid_at IS NULL)))
      ) receipts
    );
  END IF;

  SELECT * INTO root FROM public.guest_checkouts WHERE session_id=(
    SELECT coalesce(wallet_session_id,session_id) FROM public.guest_checkouts WHERE session_id=p_session
  ) FOR UPDATE;
  SELECT * INTO g FROM public.guest_checkouts WHERE session_id=p_session FOR UPDATE;
  IF NOT FOUND OR root.device_owner IS NULL OR g.paid_at IS NULL OR g.claimed_at IS NULL
    OR g.released_at IS NOT NULL OR g.request_id::text IS DISTINCT FROM p_verified->>'request'
    OR g.customer_id IS DISTINCT FROM p_verified->>'customer'
    OR g.payment_id IS DISTINCT FROM p_verified->>'payment'
    THEN RETURN '{"code":"payment_unavailable"}'; END IF;

  PERFORM FROM auth.users WHERE id=p_owner AND is_anonymous IS FALSE
    AND email_confirmed_at IS NOT NULL AND lower(trim(email))=g.checkout_email FOR SHARE;
  IF NOT FOUND THEN RETURN '{"code":"email_mismatch"}'; END IF;
  IF g.claimed_by=p_owner THEN RETURN '{"claimed":true}'; END IF;
  IF g.claimed_by IS DISTINCT FROM root.device_owner OR root.claimed_by IS DISTINCT FROM root.device_owner
    THEN RETURN '{"code":"email_mismatch"}'; END IF;
  -- Topup start locks the same root. Check again here in case the new order
  -- appeared during Stripe verification. Only a paid or released successor
  -- lets us retire the paying browser and recover an unclaimed payment.
  IF EXISTS(SELECT FROM public.guest_checkouts n WHERE n.wallet_session_id=root.session_id
      AND n.released_at IS NULL AND n.paid_at IS NULL)
    THEN RETURN '{"code":"payment_pending"}'; END IF;
  PERFORM FROM auth.users WHERE id=root.device_owner AND is_anonymous IS TRUE
    AND created_at>=root.paid_at AND nullif(trim(email),'') IS NULL
    AND nullif(trim(phone),'') IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN '{"code":"email_mismatch"}'; END IF;

  SELECT * INTO src FROM public.profiles WHERE id=root.device_owner FOR UPDATE;
  IF NOT FOUND OR src.account_status IS DISTINCT FROM 'active' OR nullif(trim(src.email),'') IS NOT NULL
    OR src.paid_access_expires_at IS NOT NULL THEN RETURN '{"code":"payment_unavailable"}'; END IF;
  SELECT * INTO dst FROM public.profiles WHERE id=p_owner FOR UPDATE;
  IF NOT FOUND OR dst.account_status IS DISTINCT FROM 'active'
    OR lower(trim(dst.email)) IS DISTINCT FROM g.checkout_email
    THEN RETURN '{"code":"email_mismatch"}'; END IF;
  -- Pending reservations can still refund to the original owner. Admission
  -- uses the same profile locks and checks paid_access_expires_at under lock.
  IF EXISTS(SELECT FROM public.generation_reservations
      WHERE user_id IN (src.id,dst.id) AND status='pending')
    THEN RETURN '{"code":"payment_pending"}'; END IF;

  IF g.billing_interval='once' THEN
    -- Only a reconciled chain of depleted packs and its last grant can move.
    balance:=src.pack_credits;
    IF src.stripe_customer_id IS NOT NULL OR src.stripe_subscription_id IS NOT NULL
      OR coalesce(src.subscription_status,'free')<>'free' OR balance IS NULL OR balance NOT BETWEEN 0 AND g.credits
      OR NOT public.guest_pack_balance(src.id,g.session_id,balance)
      THEN RETURN '{"code":"payment_unavailable"}'; END IF;
    IF balance>0 THEN
      UPDATE public.profiles SET pack_credits=pack_credits+balance WHERE id=p_owner;
      INSERT INTO public.credit_ledger(user_id,type,delta,balance_after,metadata) VALUES
        (src.id,'adjustment',-balance,0,'{"source":"guest_recovery"}'),
        (dst.id,'adjustment',balance,dst.pack_credits+balance,'{"source":"guest_recovery"}');
    END IF;
  ELSE
    IF coalesce(dst.subscription_status,'free') NOT IN ('free','canceled','incomplete_expired')
      OR dst.paid_access_expires_at>now() OR dst.current_period_end>now()
      OR EXISTS(SELECT FROM public.profiles WHERE id<>src.id
        AND (stripe_customer_id=g.customer_id OR stripe_subscription_id=g.payment_id))
      THEN RETURN '{"code":"subscription_conflict"}'; END IF;
    IF src.stripe_customer_id IS DISTINCT FROM g.customer_id OR src.stripe_subscription_id IS DISTINCT FROM g.payment_id
      OR src.subscription_tier IS DISTINCT FROM g.product OR src.seller_interval IS DISTINCT FROM g.billing_interval
      OR coalesce(src.subscription_status,'free') NOT IN ('active','canceling') OR src.pack_credits<>0
      OR src.current_period_end IS NULL OR src.current_period_end<=now()
      OR src.current_period_end IS DISTINCT FROM (p_verified->>'periodEnd')::timestamptz
      OR src.last_usage_period_end IS DISTINCT FROM src.current_period_end
      OR src.last_usage_reset_invoice_id IS NULL
      OR src.last_usage_reset_invoice_id IS DISTINCT FROM p_verified->>'invoice'
      THEN RETURN '{"code":"payment_unavailable"}'; END IF;
    refill:=src.seller_interval='annual' AND src.seller_reset_at<=now();
  END IF;

  -- Retire this isolated identity before assigning its Stripe identifiers.
  -- A pre-transfer request arriving late must fail the paid-access check too.
  UPDATE public.profiles SET pack_credits=0,free_lifetime_generations_used=free_trial_limit,
    stripe_customer_id=NULL,stripe_subscription_id=NULL,subscription_status='free',subscription_tier='free',
    paid_access_expires_at=g.paid_at,seller_interval=NULL,seller_reset_at=NULL,current_period_end=NULL,
    last_usage_period_end=NULL,last_usage_reset_invoice_id=NULL WHERE id=src.id;
  IF g.billing_interval<>'once' THEN
    UPDATE public.profiles SET stripe_customer_id=g.customer_id,stripe_subscription_id=g.payment_id,
      subscription_status=CASE WHEN (p_verified->>'canceling')::boolean THEN 'canceling' ELSE 'active' END,
      subscription_tier=g.product,seller_interval=g.billing_interval,current_period_end=src.current_period_end,
      is_legacy_plan=false,paid_access_expires_at=NULL,custom_daily_limit=NULL,custom_monthly_limit=NULL,
      custom_limit_expires_at=NULL,last_usage_period_end=src.last_usage_period_end,
      last_usage_reset_invoice_id=src.last_usage_reset_invoice_id,
      api_calls_this_month=CASE WHEN refill THEN 0 ELSE src.api_calls_this_month END,
      last_api_call_reset=CASE WHEN refill THEN now() ELSE src.last_api_call_reset END
      WHERE id=p_owner;
  END IF;
  UPDATE public.guest_checkouts SET claimed_by=p_owner,claimed_at=now()
    WHERE coalesce(wallet_session_id,session_id)=root.session_id AND claimed_by=src.id;
  RETURN '{"claimed":true}';
END;
$$;
REVOKE ALL ON FUNCTION public.recover_guest_purchase(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.recover_guest_purchase(uuid,text,jsonb) TO service_role;
COMMIT;
