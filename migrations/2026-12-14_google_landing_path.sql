-- Apply before deploying the claim API. Existing claims stay unknown.
ALTER TABLE public.user_attributions
  ADD COLUMN IF NOT EXISTS landing_path text
  CHECK (landing_path IS NULL OR (
    source = 'google' AND medium = 'search'
    AND campaign IS NULL AND content IS NULL
    AND referrer_host IS NOT NULL AND referrer_host IN ('google.com','www.google.com')
    AND length(landing_path) <= 160
    AND landing_path ~ '^/([a-z0-9-]+/)*[a-z0-9-]*$'
  ));
