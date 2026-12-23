BEGIN;
SET LOCAL lock_timeout='3s';

-- Only after the server verified the bound Checkout is expired and unpaid.
CREATE FUNCTION public.release_web_checkout(p_session text,p_request uuid,p_digest text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.guest_checkouts SET released_at = coalesce(released_at,now())
    WHERE session_id=p_session AND request_id=p_request AND device_digest=p_digest
      AND billing_interval='once' AND paid_at IS NULL AND payment_id IS NULL
      AND claimed_by IS NULL AND claimed_at IS NULL;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.release_web_checkout(text,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_web_checkout(text,uuid,text) TO service_role;
COMMIT;
