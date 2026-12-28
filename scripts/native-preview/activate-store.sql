-- Apply only to an approved billing environment. Application of the base
-- schema alone must never attach hooks to existing sellers' reservations.
BEGIN;
SET LOCAL lock_timeout='250ms';
-- The existing seller_profile_guard trigger protects the added reference.
-- Abort instead of queuing the DDL behind active seller requests.
LOCK TABLE public.profiles IN ACCESS EXCLUSIVE MODE NOWAIT;
LOCK TABLE public.generation_reservations IN SHARE ROW EXCLUSIVE MODE NOWAIT;
ALTER TABLE public.profiles ADD COLUMN native_plan_id uuid REFERENCES public.native_store_receipts(id);
CREATE TRIGGER native_pack_debit BEFORE INSERT ON public.generation_reservations
 FOR EACH ROW WHEN (NEW.entitlement_type='pack_credit') EXECUTE FUNCTION public.native_pack_hold();
CREATE TRIGGER native_pack_release BEFORE UPDATE ON public.generation_reservations
 FOR EACH ROW WHEN (OLD.entitlement_type='pack_credit' AND OLD.status='pending' AND NEW.status='refunded')
 EXECUTE FUNCTION public.native_pack_hold();

-- A missed renewal callback must not suspend unrelated permanent credits.
-- Match the paid window, product and owner under the same profile-first lock
-- order as settlement. Leave checked_at intact so a late verified renewal can
-- still supersede this local expiry. Never clear a Stripe or manual hold.
CREATE FUNCTION public.expire_native_plan(p_owner uuid,p_mode text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE plan_id uuid;
BEGIN
  SELECT native_plan_id INTO plan_id FROM public.profiles
    WHERE id=p_owner AND native_plan_id IS NOT NULL AND stripe_subscription_id IS NULL
      AND subscription_status IN ('active','canceling')
      AND current_period_end=paid_access_expires_at AND current_period_end<=now()
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.native_store_receipts r SET state='inactive'
    FROM public.native_store_accounts a, public.profiles p
    WHERE r.id=plan_id AND r.account_id=a.id AND a.owner_id=p_owner AND p.id=p_owner
      AND r.mode=p_mode AND a.mode=p_mode AND r.state IN ('active','canceling')
      AND r.period_end=p.current_period_end
      AND r.product=p.subscription_tier||'_'||p.seller_interval;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.profiles SET native_plan_id=NULL,subscription_tier='free',subscription_status='free',
    seller_interval=NULL,current_period_end=NULL,paid_access_expires_at=NULL WHERE id=p_owner;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.expire_native_plan(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.expire_native_plan(uuid,text) TO service_role;

-- The legacy single debit has no reservation row. Attribute it directly to
-- the same oldest native pack as native_pack_hold, under the existing lock.
CREATE FUNCTION public.attribute_native_debit(p_owner uuid,p_metadata jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE receipt_id uuid;
BEGIN
  SELECT r.id INTO receipt_id FROM public.native_store_receipts r
    JOIN public.native_store_accounts a ON a.id=r.account_id
    WHERE a.owner_id=p_owner AND r.remaining>0 AND r.period_end IS NULL AND r.state='active'
    ORDER BY r.created_at,r.id LIMIT 1 FOR UPDATE OF r;
  IF NOT FOUND THEN RETURN p_metadata; END IF;
  UPDATE public.native_store_receipts SET remaining=remaining-1 WHERE id=receipt_id;
  RETURN coalesce(p_metadata,'{}')||jsonb_build_object('nativePack',receipt_id);
END $$;
REVOKE ALL ON FUNCTION public.attribute_native_debit(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Preserve RPC identities, permissions and web-only accounting. Only extend
-- the reviewed bodies from pricing_entitlements and seller_plans. Minimal
-- schema fixtures without either RPC have no debit path to extend.
DO $wallet$
DECLARE
  debit regprocedure:=to_regprocedure('public.consume_pack_credit(uuid,jsonb)');
  admission regprocedure:=to_regprocedure('public.reserve_generation_request_for_current_status(uuid,text,text,integer,integer,integer,integer,boolean)');
  marker text;
BEGIN
  IF debit IS NULL AND admission IS NULL THEN RETURN; END IF;
  IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=debit AND prosecdef AND
      encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex')=
      '24f53cb753c8a601f0165720a70c802395b0734b77af59df443fc61c9000e105')
    OR NOT EXISTS (SELECT FROM pg_proc WHERE oid=admission AND prosecdef AND
      encode(sha256(convert_to(replace(prosrc,chr(13),''),'UTF8')),'hex')=
      '8a0e4707c3937ac6b5098d088bc4e9628b652096b4961716e7d2f0b1f9f608fc') THEN
    RAISE EXCEPTION 'Unreviewed pack debit or seller admission function';
  END IF;
  marker:='RETURNING pack_credits INTO new_balance;';
  EXECUTE replace(pg_get_functiondef(debit),marker,marker||$charge$
  p_metadata:=public.attribute_native_debit(p_user_id,p_metadata);$charge$);

  -- Direct generation can race the usage read. After expiry, never spend a
  -- cached monthly allowance. Continue through the normal free/pack gate.
  marker:='p_free_lifetime_limit:=p.free_trial_limit;';
  EXECUTE replace(pg_get_functiondef(admission),marker,marker||$expire$
 IF p.native_plan_id IS NOT NULL AND p.paid_access_expires_at<=now() THEN
   IF public.expire_native_plan(p_user_id,
       (SELECT mode FROM public.native_store_receipts WHERE id=p.native_plan_id)) THEN
     p_effective_tier:='free';
   END IF;
 ELSIF p_effective_tier<>'free' AND p.subscription_status='free' AND p.stripe_subscription_id IS NULL
   AND EXISTS(SELECT FROM public.native_store_accounts a JOIN public.native_store_receipts r ON r.account_id=a.id
              WHERE a.owner_id=p_user_id AND r.period_end IS NOT NULL AND r.state IN ('inactive','revoked')) THEN
   p_effective_tier:='free';
 END IF;$expire$);
END $wallet$;
GRANT EXECUTE ON FUNCTION public.native_store_step(text,jsonb) TO service_role;
COMMIT;
