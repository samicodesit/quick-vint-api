BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.profiles ADD COLUMN web_feedback_seen_at timestamptz;
CREATE TABLE public.web_paywall_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  feedback text NOT NULL CHECK (char_length(btrim(feedback)) BETWEEN 4 AND 600),
  locale text NOT NULL CHECK (locale ~ '^[a-z]{2}$'),
  source text NOT NULL CHECK (source IN ('member','guest')),
  owner_id uuid UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  receipt uuid UNIQUE,
  rewarded_at timestamptz,
  dismissed_at timestamptz,
  CHECK ((source='guest')=(receipt IS NOT NULL)),
  CHECK (rewarded_at IS NULL OR (owner_id IS NOT NULL AND dismissed_at IS NULL))
);
CREATE INDEX web_paywall_feedback_recent ON public.web_paywall_feedback(created_at DESC);
CREATE INDEX web_paywall_feedback_pending ON public.web_paywall_feedback(created_at DESC)
  WHERE rewarded_at IS NULL AND dismissed_at IS NULL;
ALTER TABLE public.web_paywall_feedback ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.web_paywall_feedback FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.web_paywall_feedback TO service_role;

-- Submissions and sign-in can only queue a suggestion. The authenticated
-- admin review function below is the only path that changes credits.
CREATE FUNCTION public.web_feedback_step(
  p_action text, p_owner uuid DEFAULT NULL, p_receipt uuid DEFAULT NULL,
  p_feedback text DEFAULT NULL, p_locale text DEFAULT NULL
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_action='guest' AND p_owner IS NULL AND p_receipt IS NOT NULL THEN
    PERFORM 1 FROM public.first_draft_attempts
      WHERE receipt=p_receipt AND state='complete' AND started>now()-interval '25 hours' FOR UPDATE;
    IF NOT FOUND THEN RETURN 'unavailable'; END IF;
    INSERT INTO public.web_paywall_feedback(feedback,locale,source,receipt)
      VALUES (p_feedback,p_locale,'guest',p_receipt) ON CONFLICT(receipt) DO NOTHING;
    IF NOT FOUND THEN RETURN 'already'; END IF;
    RETURN 'submitted';
  END IF;
  IF p_owner IS NULL OR p_action IS NULL OR p_action NOT IN ('member','dismiss') THEN RETURN 'unavailable'; END IF;
  UPDATE public.profiles SET web_feedback_seen_at=now()
    WHERE id=p_owner AND web_feedback_seen_at IS NULL AND account_status='active'
      AND coalesce(subscription_status,'free') NOT IN ('past_due','unpaid')
      AND (paid_access_expires_at IS NULL OR paid_access_expires_at>now());
  IF NOT FOUND THEN RETURN 'already'; END IF;
  IF p_action='dismiss' THEN RETURN 'dismissed'; END IF;
  INSERT INTO public.web_paywall_feedback(feedback,locale,source,owner_id)
    VALUES(p_feedback,p_locale,'member',p_owner) ON CONFLICT(owner_id) DO NOTHING;
  IF NOT FOUND THEN RETURN 'already'; END IF;
  RETURN 'submitted';
END;
$$;

-- Bind a pending guest submission only in the transaction that consumes
-- the successful first-draft receipt. A replay cannot reassign the owner.
CREATE FUNCTION public.claim_feedback_draft(p_receipt uuid, p_owner uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_owner IS NULL OR NOT public.first_draft_step('claim',p_receipt,NULL,NULL,p_owner) THEN RETURN false; END IF;
  IF NOT EXISTS(SELECT FROM public.web_paywall_feedback WHERE receipt=p_receipt) THEN RETURN true; END IF;
  UPDATE public.profiles SET web_feedback_seen_at=coalesce(web_feedback_seen_at,now()) WHERE id=p_owner;
  IF FOUND AND NOT EXISTS(SELECT FROM public.web_paywall_feedback WHERE owner_id=p_owner) THEN
    UPDATE public.web_paywall_feedback SET owner_id=p_owner WHERE receipt=p_receipt AND owner_id IS NULL;
  ELSE
    UPDATE public.web_paywall_feedback SET dismissed_at=coalesce(dismissed_at,now()) WHERE receipt=p_receipt AND owner_id IS NULL;
  END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION public.review_web_feedback(p_id uuid,p_decision text)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  reply public.web_paywall_feedback%ROWTYPE;
  balance integer;
BEGIN
  SELECT * INTO reply FROM public.web_paywall_feedback WHERE id=p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'missing'; END IF;
  IF reply.rewarded_at IS NOT NULL THEN RETURN 'already_granted'; END IF;
  IF reply.dismissed_at IS NOT NULL THEN RETURN 'already_dismissed'; END IF;
  IF p_decision='dismiss' THEN
    UPDATE public.web_paywall_feedback SET dismissed_at=now() WHERE id=p_id;
    RETURN 'dismissed';
  END IF;
  IF p_decision IS DISTINCT FROM 'approve' OR reply.owner_id IS NULL THEN RETURN 'unavailable'; END IF;
  UPDATE public.profiles SET pack_credits=coalesce(pack_credits,0)+5
    WHERE id=reply.owner_id AND account_status='active'
      AND coalesce(subscription_status,'free') NOT IN ('past_due','unpaid')
      AND (paid_access_expires_at IS NULL OR paid_access_expires_at>now())
    RETURNING pack_credits INTO balance;
  IF NOT FOUND THEN RETURN 'unavailable'; END IF;
  INSERT INTO public.credit_ledger(user_id,type,delta,balance_after,metadata)
    VALUES(reply.owner_id,'adjustment',5,balance,jsonb_build_object('reason','web_feedback','feedback_id',p_id));
  UPDATE public.web_paywall_feedback SET rewarded_at=now() WHERE id=p_id;
  RETURN 'granted';
END;
$$;
REVOKE ALL ON FUNCTION public.web_feedback_step(text,uuid,uuid,text,text),public.claim_feedback_draft(uuid,uuid),
 public.review_web_feedback(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.web_feedback_step(text,uuid,uuid,text,text),public.claim_feedback_draft(uuid,uuid),
 public.review_web_feedback(uuid,text) TO service_role;
COMMIT;
