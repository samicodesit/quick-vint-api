BEGIN;
SET LOCAL lock_timeout='250ms';

-- A transient relay. Never retain the reader, writer or upload keys themselves.
-- An interrupted transfer can be sent again from its original local draft.
CREATE UNLOGGED TABLE public.mobile_transfers (
  id uuid PRIMARY KEY,
  reader text NOT NULL,
  writer text NOT NULL,
  ip_key text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '15 minutes'),
  items jsonb,
  expected smallint NOT NULL DEFAULT 0 CHECK (expected BETWEEN 0 AND 100),
  ready boolean NOT NULL DEFAULT false,
  closed boolean NOT NULL DEFAULT false,
  traffic bigint NOT NULL DEFAULT 0
);
CREATE INDEX mobile_transfers_expiry ON public.mobile_transfers(expires_at);
CREATE UNLOGGED TABLE public.mobile_transfer_photos (
  transfer_id uuid NOT NULL REFERENCES public.mobile_transfers(id) ON DELETE CASCADE,
  slot smallint NOT NULL CHECK (slot BETWEEN 0 AND 99),
  jpeg bytea NOT NULL CHECK (octet_length(jpeg) BETWEEN 1 AND 2400000),
  PRIMARY KEY (transfer_id, slot)
);
ALTER TABLE public.mobile_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mobile_transfer_photos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mobile_transfers, public.mobile_transfer_photos FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.mobile_transfer(
  p_action text, p_id uuid, p_key text, p_next_key text DEFAULT NULL,
  p_ip text DEFAULT NULL, p_items jsonb DEFAULT NULL, p_count int DEFAULT NULL,
  p_slot int DEFAULT NULL, p_jpeg text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  t public.mobile_transfers%ROWTYPE;
  photo bytea;
  used bigint;
  denied CONSTANT jsonb := '{"error":"expired"}';
  limited CONSTANT jsonb := '{"error":"limited"}';
  invalid CONSTANT jsonb := '{"error":"invalid"}';
BEGIN
  IF p_id IS NULL OR p_key IS NULL OR p_key !~ '^[a-f0-9]{64}$' THEN RETURN denied; END IF;
  IF p_action = 'open' THEN
    IF p_ip IS NULL OR p_ip !~ '^[a-f0-9]{64}$'
      OR p_next_key IS NULL OR p_next_key !~ '^[a-f0-9]{64}$' THEN RETURN invalid; END IF;
    PERFORM pg_advisory_xact_lock(19692612);
    DELETE FROM public.mobile_transfers WHERE expires_at <= now();
    IF (SELECT count(*) FROM public.mobile_transfers WHERE ip_key = p_ip) >= 8
       OR (SELECT count(*) FROM public.mobile_transfers) >= 500 THEN RETURN limited; END IF;
    INSERT INTO public.mobile_transfers(id,reader,writer,ip_key) VALUES (p_id,p_key,p_next_key,p_ip);
    RETURN '{"ok":true}';
  END IF;

  SELECT * INTO t FROM public.mobile_transfers WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR t.expires_at <= now() OR t.closed THEN RETURN denied; END IF;
  IF p_action IN ('status', 'read', 'close') THEN
    IF p_key <> t.reader THEN RETURN denied; END IF;
  ELSIF p_key <> t.writer THEN
    RETURN denied;
  END IF;

  IF p_action = 'start' THEN
    IF t.items IS NOT NULL OR p_next_key IS NULL OR p_next_key !~ '^[a-f0-9]{64}$'
       OR p_items IS NULL OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 20
       OR p_count IS NULL OR p_count NOT BETWEEN 1 AND 100 THEN RETURN invalid; END IF;
    -- One phone wins. The QR secret can no longer change any item.
    UPDATE public.mobile_transfers SET writer = p_next_key, items = p_items, expected = p_count
      WHERE id = p_id;
  ELSIF p_action = 'put' THEN
    IF t.ready OR t.items IS NULL OR p_slot IS NULL OR p_slot NOT BETWEEN 0 AND t.expected - 1
       OR p_jpeg IS NULL THEN RETURN invalid; END IF;
    photo := decode(p_jpeg, 'base64');
    IF EXISTS (SELECT FROM public.mobile_transfer_photos WHERE transfer_id = p_id AND slot = p_slot) THEN
      IF NOT EXISTS (SELECT FROM public.mobile_transfer_photos
        WHERE transfer_id = p_id AND slot = p_slot AND jpeg = photo) THEN RETURN invalid; END IF;
    ELSE
      PERFORM pg_advisory_xact_lock(19692613);
      SELECT coalesce(sum(traffic),0) INTO used FROM public.mobile_transfers WHERE expires_at > now();
      IF used + octet_length(photo) > 2000000000 THEN RETURN limited; END IF;
      INSERT INTO public.mobile_transfer_photos VALUES (p_id,p_slot,photo);
      UPDATE public.mobile_transfers SET traffic = traffic + octet_length(photo) WHERE id = p_id;
    END IF;
  ELSIF p_action = 'finish' THEN
    IF t.items IS NULL OR (SELECT count(*) FROM public.mobile_transfer_photos WHERE transfer_id = p_id) <> t.expected
       THEN RETURN invalid; END IF;
    UPDATE public.mobile_transfers SET ready = true WHERE id = p_id;
  ELSIF p_action = 'status' THEN
    IF t.ready THEN RETURN jsonb_build_object('items', t.items); END IF;
    RETURN jsonb_build_object('started', t.items IS NOT NULL);
  ELSIF p_action = 'read' THEN
    IF NOT t.ready THEN RETURN invalid; END IF;
    SELECT jpeg INTO photo FROM public.mobile_transfer_photos WHERE transfer_id = p_id AND slot = p_slot;
    IF NOT FOUND THEN RETURN invalid; END IF;
    RETURN jsonb_build_object('jpeg', replace(encode(photo, 'base64'), E'\n', ''));
  ELSIF p_action = 'close' OR (p_action = 'abort' AND t.items IS NOT NULL AND NOT t.ready) THEN
    DELETE FROM public.mobile_transfer_photos WHERE transfer_id = p_id;
    -- Keep only the rate-limit counter and spent capability hashes until expiry.
    UPDATE public.mobile_transfers SET items = NULL, closed = true WHERE id = p_id;
  ELSE
    RETURN invalid;
  END IF;
  RETURN '{"ok":true}';
END;
$$;

REVOKE ALL ON FUNCTION public.mobile_transfer(text,uuid,text,text,text,jsonb,int,int,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mobile_transfer(text,uuid,text,text,text,jsonb,int,int,text)
  TO service_role;

-- Schedule purging during activation, before enabling the relay.
COMMIT;
