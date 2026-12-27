BEGIN;
SET LOCAL lock_timeout='3s';

-- Keep only a non-redeemable receipt fingerprint after the two-day attempt
-- cleanup. A successful account claim can attach a member, never an email
-- match, a shared network or a client-supplied user ID.
CREATE TABLE public.guest_draft_conversions (
  digest text PRIMARY KEY,
  completed_at timestamptz NOT NULL DEFAULT now(),
  owner_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  claimed_at timestamptz
);
CREATE INDEX guest_draft_member ON public.guest_draft_conversions(owner_id, claimed_at DESC)
  WHERE owner_id IS NOT NULL;
ALTER TABLE public.guest_draft_conversions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.guest_draft_conversions FROM PUBLIC, anon, authenticated, service_role;

-- A draft may have several abandoned checkouts. One order can only belong
-- to the draft presented on its first reservation.
CREATE TABLE public.guest_draft_orders (
  request_id uuid PRIMARY KEY REFERENCES public.guest_checkouts(request_id) ON DELETE CASCADE,
  digest text NOT NULL REFERENCES public.guest_draft_conversions(digest)
);
CREATE INDEX guest_draft_orders_digest ON public.guest_draft_orders(digest);
ALTER TABLE public.guest_draft_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.guest_draft_orders FROM PUBLIC, anon, authenticated, service_role;

ALTER FUNCTION public.first_draft_step(text,uuid,text,int,uuid) RENAME TO first_draft_step_core;
REVOKE ALL ON FUNCTION public.first_draft_step_core(text,uuid,text,int,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.first_draft_step(
  p_action text, p_receipt uuid, p_ip text DEFAULT NULL, p_cap int DEFAULT NULL, p_owner uuid DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  accepted boolean;
  fingerprint text;
BEGIN
  accepted := public.first_draft_step_core(p_action,p_receipt,p_ip,p_cap,p_owner);
  IF accepted AND p_action IN ('complete','claim') THEN
    fingerprint := encode(sha256(convert_to(p_receipt::text,'UTF8')),'hex');
    IF p_action='complete' THEN
      INSERT INTO public.guest_draft_conversions(digest) VALUES(fingerprint) ON CONFLICT DO NOTHING;
    ELSE
      UPDATE public.guest_draft_conversions SET owner_id=p_owner, claimed_at=now()
      WHERE digest=fingerprint AND claimed_at IS NULL
        AND EXISTS(SELECT FROM public.profiles WHERE id=p_owner);
      -- Older clients may only send the receipt when importing the draft
      -- after checkout. Accept that proof solely from the activated wallet
      -- for a purchase started after this draft. Never reassign an order.
      IF FOUND THEN
        INSERT INTO public.guest_draft_orders(request_id,digest)
          SELECT g.request_id,d.digest FROM public.guest_draft_conversions d
          JOIN public.guest_checkouts g ON g.device_owner=d.owner_id
          WHERE d.digest=fingerprint AND g.claimed_by=p_owner AND g.paid_at IS NOT NULL
            AND g.created_at>=d.completed_at AND g.released_at IS NULL
          ON CONFLICT DO NOTHING;
      END IF;
    END IF;
  END IF;
  RETURN accepted;
END $$;
REVOKE ALL ON FUNCTION public.first_draft_step(text,uuid,text,int,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.first_draft_step(text,uuid,text,int,uuid) TO service_role;

ALTER FUNCTION public.direct_guest_step(text,jsonb) RENAME TO direct_guest_step_core;
REVOKE ALL ON FUNCTION public.direct_guest_step_core(text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.direct_guest_step(p_action text,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
  result := public.direct_guest_step_core(p_action,p_input-'draftDigest');
  -- The core validates the request and locks it through commit. created_at
  -- defaults to transaction time, so later retries cannot change attribution.
  IF p_action='start' AND result ? 'request_id' AND p_input ? 'draftDigest'
     AND (result->>'created_at')::timestamptz=now() THEN
    INSERT INTO public.guest_draft_orders(request_id,digest)
      SELECT (result->>'request_id')::uuid,digest FROM public.guest_draft_conversions
      WHERE digest=p_input->>'draftDigest' AND completed_at<=now()
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.direct_guest_step(text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.direct_guest_step(text,jsonb) TO service_role;

-- Gross first payments only. Match direct checkout by receipt, including
-- delayed settlement, even if the buyer never returns to the checkout tab.
-- After sign-in, match each payment to the last claim preceding it.
-- A pack grant, webhook retry or account transfer cannot count twice.
CREATE FUNCTION public.first_draft_conversion_stats()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  WITH orders AS (
    SELECT o.digest, bool_or(g.paid_at IS NOT NULL AND g.amount>0) AS paid
    FROM public.guest_draft_orders o JOIN public.guest_checkouts g USING(request_id)
    WHERE left(g.session_id,8)='cs_live_'
    GROUP BY o.digest
  ), members AS (
    SELECT owner_id,digest,claimed_at,
      lead(claimed_at,1,'infinity') OVER(PARTITION BY owner_id ORDER BY claimed_at,digest) AS next_claim
    FROM public.guest_draft_conversions WHERE owner_id IS NOT NULL
  ), paid_members AS (
    SELECT m.digest FROM members m JOIN public.profiles p ON p.id=m.owner_id
    WHERE EXISTS (
      SELECT FROM public.credit_ledger l
      WHERE l.user_id=m.owner_id AND l.type='purchase' AND l.delta>0
        AND left(l.stripe_session_id,8)='cs_live_' AND l.created_at>=m.claimed_at AND l.created_at<m.next_claim
        AND NOT EXISTS(SELECT FROM public.guest_checkouts g WHERE g.session_id=l.stripe_session_id)
    ) OR EXISTS (
      SELECT FROM public.billing_events b
      WHERE b.source='stripe_webhook' AND b.event_type='invoice.payment_succeeded'
        AND b.billing_reason='subscription_create' AND b.status='paid'
        AND b.stripe_event_created_at>=m.claimed_at AND b.stripe_event_created_at<m.next_claim
        AND b.raw_event->>'livemode'='true' AND b.raw_event->>'amount_paid' ~ '^[1-9][0-9]*$'
        AND (b.user_id=m.owner_id OR b.stripe_customer_id=p.stripe_customer_id)
        AND NOT EXISTS(SELECT FROM public.guest_checkouts g WHERE g.payment_id=b.stripe_subscription_id)
    )
  )
  SELECT jsonb_build_object(
    'since',min(d.completed_at), 'completed',count(*),
    'checkouts',count(*) FILTER(WHERE o.digest IS NOT NULL OR m.digest IS NOT NULL),
    'paid',count(*) FILTER(WHERE o.paid OR m.digest IS NOT NULL))
  FROM public.guest_draft_conversions d LEFT JOIN orders o USING(digest)
  LEFT JOIN paid_members m USING(digest)
$$;
REVOKE ALL ON FUNCTION public.first_draft_conversion_stats() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.first_draft_conversion_stats() TO service_role;
GRANT SELECT(checkout_email,session_id,billing_interval,amount) ON public.guest_checkouts TO service_role;
COMMIT;
