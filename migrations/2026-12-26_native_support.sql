BEGIN;
SET LOCAL lock_timeout='250ms';

-- A report holds no raw generated content, contact information or photos.
-- The optional generation_id is a seller-supplied reference, never a lookup
-- authority. Review it only in combination with the authenticated owner_id.
CREATE TABLE public.native_support_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('report','deletion')),
  identity_kind text NOT NULL CHECK (identity_kind IN ('guest','member')),
  platform text NOT NULL CHECK (platform IN ('ios','android')),
  reason text,
  generation_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  CHECK ((kind='report' AND reason IS NOT NULL AND reason IN ('incorrect','offensive','other'))
     OR (kind='deletion' AND reason IS NULL AND generation_id IS NULL))
);
CREATE INDEX native_support_pending ON public.native_support_requests(kind, created_at, id)
  WHERE reviewed_at IS NULL;
CREATE INDEX native_support_owner ON public.native_support_requests(owner_id, created_at);
CREATE UNIQUE INDEX native_deletion_once ON public.native_support_requests(owner_id)
  WHERE kind='deletion' AND reviewed_at IS NULL;
ALTER TABLE public.native_support_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.native_support_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.native_support_requests TO service_role;

CREATE FUNCTION public.submit_native_support(
  p_kind text, p_platform text, p_owner uuid, p_guest boolean, p_reason text, p_generation uuid
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  ticket uuid;
BEGIN
  -- Bind the queue entry to the same account type at commit. A guest may
  -- have linked to a different identity while the request was in flight.
  PERFORM FROM auth.users WHERE id=p_owner AND coalesce(is_anonymous,false)=p_guest
    AND (NOT p_guest OR (raw_app_meta_data->>'native_mobile'='true' AND
      coalesce(email,'')='' AND coalesce(phone,'')=''))
    AND (p_kind<>'deletion' OR p_guest OR email_confirmed_at IS NOT NULL OR phone_confirmed_at IS NOT NULL)
    FOR UPDATE;
  IF NOT FOUND THEN RETURN 'identity_changed'; END IF;

  SELECT id INTO ticket FROM public.native_support_requests
    WHERE owner_id=p_owner AND kind=p_kind AND reviewed_at IS NULL
      AND reason IS NOT DISTINCT FROM p_reason AND generation_id IS NOT DISTINCT FROM p_generation
      AND (kind='deletion' OR generation_id IS NOT NULL OR created_at>now()-interval '1 minute')
    ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN RETURN ticket::text; END IF;
  IF p_kind='report' AND (SELECT count(*) FROM public.native_support_requests
      WHERE owner_id=p_owner AND kind='report' AND created_at>now()-interval '1 day')>=30 THEN
    RETURN 'limited';
  END IF;
  INSERT INTO public.native_support_requests(owner_id,kind,identity_kind,platform,reason,generation_id)
    VALUES (p_owner,p_kind,CASE WHEN p_guest THEN 'guest' ELSE 'member' END,p_platform,p_reason,p_generation)
    RETURNING id INTO ticket;
  RETURN ticket::text;
END;
$$;
REVOKE ALL ON FUNCTION public.submit_native_support(text,text,uuid,boolean,text,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_native_support(text,text,uuid,boolean,text,uuid)
  TO service_role;
COMMIT;
