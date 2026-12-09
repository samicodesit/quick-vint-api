-- Keep the admin outcome after request-body compaction without extending
-- full diagnostic retention or changing the incident notification inputs.
BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE public.api_logs ADD COLUMN IF NOT EXISTS admin_auth jsonb;

CREATE OR REPLACE FUNCTION public.capture_admin_auth_log()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public AS $$
DECLARE
  body jsonb := NEW.full_request_body;
  facts jsonb := body->'context';
  result_status text := facts->>'resultStatus';
  uuid_pattern constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
BEGIN
  IF NEW.user_id IS NULL OR body->>'source' IS DISTINCT FROM 'extension_background' THEN
    RETURN NEW;
  END IF;

  IF NEW.endpoint = '/event/auth_session_result' THEN
    IF result_status IS NULL OR result_status NOT IN ('silent_renewed', 'signed_in')
       OR jsonb_typeof(facts->'signInRequired') IS DISTINCT FROM 'boolean' THEN
      RETURN NEW;
    END IF;
  END IF;

  NEW.admin_auth := jsonb_strip_nulls(jsonb_build_object(
    'resultStatus', CASE WHEN NEW.endpoint = '/event/auth_session_result' THEN result_status END,
    'signInRequired', CASE
      WHEN NEW.endpoint = '/event/token_refresh_expired' THEN 'true'::jsonb
      WHEN NEW.endpoint = '/event/auth_session_result' THEN facts->'signInRequired'
    END,
    'operationId', CASE WHEN facts->>'operationId' ~* uuid_pattern THEN lower(facts->>'operationId') END,
    'analyticsClientId', CASE WHEN facts->>'analyticsClientId' ~* uuid_pattern THEN lower(facts->>'analyticsClientId') END,
    'extensionVersion', CASE WHEN body->>'extensionVersion' ~ '^[0-9]{1,6}(\.[0-9]{1,6}){1,3}$' THEN body->>'extensionVersion' END,
    'firstFailureClientId', CASE WHEN facts->>'firstFailureClientId' ~* uuid_pattern THEN lower(facts->>'firstFailureClientId') END,
    'firstFailureVersion', CASE WHEN facts->>'firstFailureVersion' ~ '^[0-9]{1,6}(\.[0-9]{1,6}){1,3}$' THEN facts->>'firstFailureVersion' END,
    'firstFailureEvent', CASE WHEN facts->>'firstFailureEvent' IN ('token_refresh_failed', 'token_refresh_expired') THEN facts->>'firstFailureEvent' END,
    'firstFailureObservedAt', CASE WHEN facts->>'firstFailureObservedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$' THEN facts->>'firstFailureObservedAt' END,
    'occurredAt', CASE WHEN body->>'occurredAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$' THEN body->>'occurredAt' END,
    'entryPoint', CASE WHEN facts->>'entryPoint' IN ('startup_restore', 'scheduled_refresh') THEN facts->>'entryPoint' END
  ));
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.capture_admin_auth_log() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS capture_admin_auth_log ON public.api_logs;
CREATE TRIGGER capture_admin_auth_log
  BEFORE INSERT OR UPDATE OF full_request_body ON public.api_logs
  FOR EACH ROW
  WHEN (NEW.endpoint IN ('/event/token_refresh_failed', '/event/token_refresh_expired', '/event/auth_session_result')
    AND NEW.admin_auth IS NULL AND NEW.full_request_body IS NOT NULL)
  EXECUTE FUNCTION public.capture_admin_auth_log();

CREATE OR REPLACE VIEW public.admin_log_activity WITH (security_invoker = true) AS
SELECT log.*,
  CASE WHEN log.endpoint IN ('/event/auth_session_result', '/event/token_refresh_expired')
    AND log.user_email IS NULL THEN (
      SELECT profile.email FROM public.profiles AS profile WHERE profile.id = log.user_id
    ) END AS auth_account_email,
  COALESCE(log.admin_auth->'signInRequired' = 'true'::jsonb, false) AS auth_sign_in_required,
  CASE WHEN log.endpoint IN ('/event/token_refresh_failed', '/event/token_refresh_expired')
    AND log.admin_auth->>'operationId' IS NOT NULL
    AND log.admin_auth->>'analyticsClientId' IS NOT NULL
    AND log.admin_auth->>'extensionVersion' IS NOT NULL
    AND NOT COALESCE(log.suspicious_activity, false) AND log.response_status < 400
    AND (log.endpoint = '/event/token_refresh_expired' OR log.admin_auth->>'entryPoint' IS NOT NULL)
  THEN EXISTS (
    SELECT 1 FROM public.api_logs AS outcome
    WHERE outcome.endpoint = '/event/auth_session_result'
      AND outcome.admin_auth IS NOT NULL
      AND outcome.user_id = log.user_id
      AND outcome.admin_auth->>'operationId' = log.admin_auth->>'operationId'
      AND outcome.admin_auth->>'analyticsClientId' = log.admin_auth->>'analyticsClientId'
      AND COALESCE(outcome.admin_auth->>'firstFailureClientId', outcome.admin_auth->>'analyticsClientId') =
        log.admin_auth->>'analyticsClientId'
      AND COALESCE(outcome.admin_auth->>'firstFailureVersion', outcome.admin_auth->>'extensionVersion') =
        log.admin_auth->>'extensionVersion'
      AND outcome.admin_auth->>'firstFailureEvent' = substr(log.endpoint, 8)
      AND outcome.admin_auth->>'occurredAt' >= log.admin_auth->>'occurredAt'
      AND outcome.response_status < 400 AND NOT COALESCE(outcome.suspicious_activity, false)
      AND (
        (log.endpoint = '/event/token_refresh_failed' AND outcome.admin_auth->>'resultStatus' IN ('silent_renewed', 'signed_in'))
        OR (log.endpoint = '/event/token_refresh_expired' AND outcome.admin_auth->'signInRequired' = 'true'::jsonb)
      )
  ) ELSE false END AS auth_warning_resolved
FROM public.api_logs AS log;

REVOKE ALL ON public.admin_log_activity FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admin_log_activity TO service_role;
COMMIT;

-- Build concurrently before turning on the admin API. Keep lookups confined to
-- recorded outcomes with an authenticated owner and operation.
CREATE INDEX CONCURRENTLY IF NOT EXISTS api_logs_admin_auth_outcome_operation
  ON public.api_logs (user_id, (admin_auth->>'operationId'))
  WHERE endpoint = '/event/auth_session_result' AND admin_auth IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS api_logs_admin_auth_sign_in_time
  ON public.api_logs (created_at DESC, id DESC)
  WHERE COALESCE(admin_auth->'signInRequired' = 'true'::jsonb, false);

-- Copy only currently retained evidence. Already compacted rows stay unknown.
UPDATE public.api_logs SET full_request_body = full_request_body
WHERE created_at >= now() - interval '24 hours' AND admin_auth IS NULL
  AND endpoint IN ('/event/token_refresh_failed', '/event/token_refresh_expired', '/event/auth_session_result')
  AND user_id IS NOT NULL AND full_request_body->>'source' = 'extension_background';
