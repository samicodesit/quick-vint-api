-- Run outside a transaction for concurrent index creation. Keep ordinary
-- bodies separate from retained analytics so an empty queue stays cheap.
CREATE INDEX CONCURRENTLY IF NOT EXISTS api_logs_body_standard_candidates
  ON public.api_logs (created_at, id)
  WHERE full_request_body IS NOT NULL
    AND full_request_body->>'analyticsOnly' IS NULL
    AND endpoint IS DISTINCT FROM '/event/listing_report_submitted';

CREATE INDEX CONCURRENTLY IF NOT EXISTS api_logs_body_analytics_candidates
  ON public.api_logs (created_at, id)
  WHERE full_request_body IS NOT NULL
    AND full_request_body->>'analyticsOnly' IS NOT NULL
    AND endpoint IS DISTINCT FROM '/event/listing_report_submitted';

CREATE INDEX CONCURRENTLY IF NOT EXISTS api_logs_body_review_candidates
  ON public.api_logs (created_at, id)
  WHERE full_request_body IS NOT NULL
    AND full_request_body->>'analyticsOnly' IS NOT NULL
    AND full_request_body->'inputPhotoReview' IS NOT NULL
    AND endpoint IS DISTINCT FROM '/event/listing_report_submitted';

BEGIN;
CREATE OR REPLACE FUNCTION public.select_api_log_body_compaction_candidates(
  p_now timestamptz,
  p_cutoff timestamptz,
  p_limit integer
)
RETURNS TABLE (id uuid)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public, pg_temp AS $$
  SELECT candidates.id
  FROM (
    (SELECT log.id, log.created_at
      FROM public.api_logs AS log
      WHERE log.full_request_body IS NOT NULL
        AND log.full_request_body->>'analyticsOnly' IS NULL
        AND log.endpoint IS DISTINCT FROM '/event/listing_report_submitted'
        AND log.created_at < p_cutoff
        AND (log.endpoint IS DISTINCT FROM '/event/generation_output_edited'
          OR log.full_request_body->'context'->>'textCaptureVersion' IS NULL
          OR log.created_at < p_now - interval '168 hours')
      ORDER BY log.created_at, log.id
      LIMIT least(greatest(p_limit, 0), 5000))
    UNION ALL
    (SELECT log.id, log.created_at
      FROM public.api_logs AS log
      WHERE log.full_request_body IS NOT NULL
        AND log.full_request_body->>'analyticsOnly' IS NOT NULL
        AND log.endpoint IS DISTINCT FROM '/event/listing_report_submitted'
        AND log.created_at < least(p_cutoff, p_now - interval '720 hours')
      ORDER BY log.created_at, log.id
      LIMIT least(greatest(p_limit, 0), 5000))
    UNION ALL
    (SELECT log.id, log.created_at
      FROM public.api_logs AS log
      WHERE log.full_request_body IS NOT NULL
        AND log.full_request_body->>'analyticsOnly' IS NOT NULL
        AND log.full_request_body->'inputPhotoReview' IS NOT NULL
        AND log.endpoint IS DISTINCT FROM '/event/listing_report_submitted'
        AND log.created_at >= p_now - interval '720 hours'
        AND log.created_at < least(p_cutoff, p_now - interval '24 hours')
        AND (log.endpoint IS DISTINCT FROM '/event/generation_output_edited'
          OR log.full_request_body->'context'->>'textCaptureVersion' IS NULL
          OR log.created_at < p_now - interval '168 hours')
      ORDER BY log.created_at, log.id
      LIMIT least(greatest(p_limit, 0), 5000))
  ) AS candidates
  ORDER BY candidates.created_at, candidates.id
  LIMIT least(greatest(p_limit, 0), 5000);
$$;
REVOKE ALL ON FUNCTION public.select_api_log_body_compaction_candidates(timestamptz, timestamptz, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.select_api_log_body_compaction_candidates(timestamptz, timestamptz, integer)
  TO service_role;
COMMIT;
