-- Guest capabilities never identify a seller. Only the server receives their digests.
CREATE TABLE public.guest_models (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  ip_key text NOT NULL CHECK (ip_key ~ '^[0-9a-f]{64}$'),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  operation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  recipe jsonb NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','failed','ready','claimed','discarded')),
  enabled boolean NOT NULL DEFAULT true,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 2),
  lease_token uuid,
  owner uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  bound boolean NOT NULL DEFAULT false
);
CREATE INDEX guest_models_expiry ON public.guest_models(created_at);
CREATE INDEX guest_models_ip ON public.guest_models(ip_key);
CREATE INDEX guest_models_owner ON public.guest_models(owner) WHERE owner IS NOT NULL;
ALTER TABLE public.guest_models ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.guest_models FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.guest_models TO service_role;

CREATE FUNCTION public.guest_model_step(p_digest text, p_action text, p_input jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE g guest_models; destination uuid; source_id uuid; key_path text; cap integer; n integer;
BEGIN
  IF p_action='recover' THEN
    -- Billing has already independently verified and transferred the wallet.
    -- Never infer ownership from an email, checkout id or guest-supplied user id.
    destination:=(p_input->>'owner')::uuid;
    SELECT c.device_owner INTO source_id FROM guest_checkouts c
      JOIN user_models m ON m.user_id=c.device_owner AND m.state='ready'
      WHERE c.claimed_by=destination AND c.device_owner<>destination
        AND c.claimed_at IS NOT NULL AND c.paid_at IS NOT NULL AND c.released_at IS NULL
      ORDER BY c.claimed_at DESC LIMIT 1;
    IF source_id IS NULL THEN RETURN NULL; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(source_id::text,17));
    PERFORM pg_advisory_xact_lock(hashtextextended(destination::text,17));
    PERFORM pg_advisory_xact_lock(hashtextextended(source_id::text,29));
    PERFORM pg_advisory_xact_lock(hashtextextended(destination::text,29));
    IF EXISTS(SELECT FROM user_models WHERE user_id=destination)
      OR EXISTS(SELECT FROM user_model_settings WHERE user_id IN (source_id,destination) AND erasing)
      OR NOT EXISTS(SELECT FROM profiles WHERE id=destination AND account_status='active') THEN RETURN NULL; END IF;
    UPDATE user_models SET user_id=destination WHERE user_id=source_id AND state='ready';
    IF NOT FOUND THEN RETURN NULL; END IF;
    -- Retire item fingerprints with the device. Do not expose its original
    -- photos to an email claimant. Only the reusable rear pose follows the model.
    UPDATE listing_photo_jobs SET fingerprint='retired:'||id::text
      WHERE user_id=source_id AND kind='listing' AND model_id=(SELECT id FROM user_models WHERE user_id=destination);
    WITH moved AS (
      UPDATE listing_photo_jobs SET user_id=destination WHERE user_id=source_id AND kind='rear'
        AND model_id=(SELECT id FROM user_models WHERE user_id=destination) RETURNING id
    )
    UPDATE listing_photo_attempts SET user_id=destination WHERE user_id=source_id AND job_id IN (SELECT id FROM moved);
    UPDATE user_model_attempts SET user_id=destination WHERE user_id=source_id;
    INSERT INTO user_model_settings(user_id,enabled,invitation_state)
      SELECT destination,enabled,'created' FROM user_model_settings WHERE user_id=source_id
      ON CONFLICT(user_id) DO UPDATE SET enabled=excluded.enabled,invitation_state='created',updated_at=now();
    UPDATE user_model_settings SET enabled=false WHERE user_id=source_id;
    RETURN '{"state":"claimed"}';
  END IF;
  IF p_action='expire' THEN
    -- Hand abandoned uploads to the existing deletion worker. A claimed model's
    -- accepted object already has a permanent attempt row.
    FOR g IN DELETE FROM guest_models WHERE digest IN
      (SELECT digest FROM guest_models WHERE created_at<=now()-interval '24 hours'
       ORDER BY created_at LIMIT 50 FOR UPDATE SKIP LOCKED) RETURNING *
    LOOP
      FOR n IN 1..g.attempt_count LOOP
        IF g.state='claimed' AND n=g.attempt_count THEN CONTINUE; END IF;
        INSERT INTO user_model_attempts(operation_id,attempt_number,lease_token,object_key,status,created_at,cleanup_after)
        VALUES(g.operation_id,n,gen_random_uuid(),g.id::text||'/'||g.operation_id::text||'/'||n||'.jpg','expired',g.created_at,now())
        ON CONFLICT DO NOTHING;
      END LOOP;
    END LOOP;
    RETURN NULL;
  END IF;
  IF p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$' THEN RETURN NULL; END IF;
  IF p_action='create' THEN
    PERFORM pg_advisory_xact_lock(901129);
    cap:=(p_input->>'cap')::integer;
    IF NOT EXISTS(SELECT FROM guest_models WHERE digest=p_digest) THEN
      IF cap IS NULL OR cap NOT BETWEEN 1 AND 500 OR
        EXISTS(SELECT FROM system_settings WHERE key='emergency_brake' AND value='true') OR
        EXISTS(SELECT FROM guest_models WHERE ip_key=p_input->>'ip' AND created_at>now()-interval '24 hours') OR
        (SELECT count(*) FROM guest_models WHERE created_at>=date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')>=cap OR
        coalesce((SELECT estimated_cost FROM daily_stats WHERE date=current_date::text),0)+listing_photo_daily_cost()+0.05>100
        THEN RETURN NULL; END IF;
      INSERT INTO daily_stats(date,total_api_calls,estimated_cost,created_at,updated_at)
      VALUES(current_date::text,1,0.05,now(),now()) ON CONFLICT(date) DO UPDATE SET
        total_api_calls=coalesce(daily_stats.total_api_calls,0)+1,estimated_cost=coalesce(daily_stats.estimated_cost,0)+0.05,updated_at=now();
      INSERT INTO guest_models(digest,ip_key,recipe) VALUES(p_digest,p_input->>'ip',p_input->'recipe');
    END IF;
  END IF;
  SELECT * INTO g FROM guest_models WHERE digest=p_digest AND created_at>now()-interval '24 hours' FOR UPDATE;
  IF NOT FOUND OR g.state IN ('claimed','discarded') THEN RETURN NULL; END IF;
  IF g.state IN ('queued','running') AND g.created_at<=now()-interval '3 minutes' THEN
    UPDATE guest_models SET state='failed' WHERE digest=p_digest RETURNING * INTO g;
  END IF;
  IF p_action='claim' THEN
    IF g.state<>'queued' OR g.operation_id IS DISTINCT FROM (p_input->>'operationId')::uuid OR
       EXISTS(SELECT FROM system_settings WHERE key='emergency_brake' AND value='true') THEN RETURN NULL; END IF;
    UPDATE guest_models SET state='running',lease_token=gen_random_uuid(),attempt_count=attempt_count+1
      WHERE digest=p_digest RETURNING * INTO g;
    RETURN jsonb_build_object('id',g.id,'user_id',g.id,'operation_id',g.operation_id,'lease_token',g.lease_token,
      'attempt_count',g.attempt_count,'preferences',g.recipe->'preferences','scene',g.recipe->'scene',
      'prompt_version',g.recipe->'promptVersion','catalog_version',g.recipe->'catalogVersion');
  ELSIF p_action IN ('finish','fail') THEN
    IF g.state<>'running' OR g.lease_token IS DISTINCT FROM (p_input->>'lease')::uuid OR
       g.operation_id IS DISTINCT FROM (p_input->>'operationId')::uuid THEN RETURN NULL; END IF;
    UPDATE guest_models SET state=CASE WHEN p_action='finish' THEN 'ready'
      WHEN attempt_count<2 THEN 'queued' ELSE 'failed' END WHERE digest=p_digest RETURNING * INTO g;
  ELSIF p_action='link' THEN
    destination:=(p_input->>'owner')::uuid;
    IF destination IS NULL OR (g.bound AND g.owner IS DISTINCT FROM destination) THEN RETURN NULL; END IF;
    UPDATE guest_models SET bound=true,owner=destination WHERE digest=p_digest RETURNING * INTO g;
  ELSIF g.bound THEN RETURN NULL;
  ELSIF p_action='enable' THEN
    IF g.state<>'ready' OR jsonb_typeof(p_input->'enabled') IS DISTINCT FROM 'boolean' THEN RETURN NULL; END IF;
    UPDATE guest_models SET enabled=(p_input->>'enabled')::boolean WHERE digest=p_digest RETURNING * INTO g;
  ELSIF p_action NOT IN ('get','create') THEN RETURN NULL;
  END IF;
  key_path:=g.id::text||'/'||g.operation_id::text||'/'||g.attempt_count||'.jpg';
  IF g.bound AND g.state='ready' THEN
    -- Use the account creator's lock, including for a sign-in while the worker is running.
    PERFORM pg_advisory_xact_lock(hashtextextended(g.owner::text,17));
    SELECT c.claimed_by INTO destination FROM guest_checkouts c
      WHERE c.device_owner=g.owner AND c.claimed_by<>g.owner
        AND c.claimed_at IS NOT NULL AND c.paid_at IS NOT NULL AND c.released_at IS NULL
      ORDER BY c.claimed_at DESC LIMIT 1;
    IF destination IS NOT NULL THEN
      g.owner:=destination;
      PERFORM pg_advisory_xact_lock(hashtextextended(destination::text,17));
    END IF;
    IF g.owner IS NULL OR NOT EXISTS(SELECT FROM profiles WHERE id=g.owner AND account_status='active') OR
      EXISTS(SELECT FROM user_models WHERE user_id=g.owner) OR
      EXISTS(SELECT FROM user_model_settings WHERE user_id=g.owner AND erasing) THEN
      UPDATE guest_models SET state='discarded',recipe='{}',owner=NULL WHERE digest=p_digest;
      RETURN NULL;
    END IF;
    INSERT INTO user_models(id,user_id,preferences,seed,scene,scene_fingerprint,prompt_version,catalog_version,
      state,operation_id,attempt_count,total_attempts,object_key,width,height)
    VALUES(g.id,g.owner,g.recipe->'preferences',g.recipe->>'seed',g.recipe->'scene',g.recipe->>'fingerprint',
      (g.recipe->>'promptVersion')::int,(g.recipe->>'catalogVersion')::int,'ready',g.operation_id,g.attempt_count,g.attempt_count,key_path,1024,1536);
    INSERT INTO user_model_settings(user_id,enabled,invitation_state) VALUES(g.owner,g.enabled,'created')
      ON CONFLICT(user_id) DO UPDATE SET enabled=excluded.enabled,invitation_state='created',updated_at=now();
    INSERT INTO user_model_attempts(user_id,operation_id,attempt_number,lease_token,object_key,status,created_at,completed_at)
      VALUES(g.owner,g.operation_id,g.attempt_count,g.lease_token,key_path,'accepted',g.created_at,now());
    UPDATE guest_models SET state='claimed',recipe='{}',owner=NULL WHERE digest=p_digest;
    RETURN '{"state":"claimed"}';
  END IF;
  RETURN jsonb_build_object('state',g.state,'operationId',g.operation_id,'enabled',g.enabled,
    'key',CASE WHEN g.state='ready' THEN key_path END);
END;
$$;
REVOKE ALL ON FUNCTION public.guest_model_step(text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.guest_model_step(text,text,jsonb) TO service_role;
