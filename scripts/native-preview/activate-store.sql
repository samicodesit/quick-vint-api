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
GRANT EXECUTE ON FUNCTION public.native_store_step(text,jsonb) TO service_role;
COMMIT;
