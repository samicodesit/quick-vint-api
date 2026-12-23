-- Accelerate the two bounded admin queries without adding any sale writes.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
CREATE INDEX billing_events_overview_paid_window
  ON public.billing_events (stripe_event_created_at, id)
  WHERE stripe_event_created_at IS NOT NULL;
CREATE INDEX guest_checkouts_overview_paid_window
  ON public.guest_checkouts (paid_at, session_id) WHERE paid_at IS NOT NULL;
COMMIT;
