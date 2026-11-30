BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='15s';

-- Background failures and their recoveries can arrive seconds apart, even
-- when the browser already renewed. Use only receipts at least a minute old
-- to establish persistence. Fresh failures still count for broad impact and
-- confirmed user blocks still take priority.
CREATE OR REPLACE FUNCTION incident_prepare_auth_notifications() RETURNS SETOF uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  g incident_groups; clients jsonb; c jsonb; sample jsonb; info jsonb; snapshot jsonb;
  recovered integer; outstanding integer; blocked integer; generate_blocked integer; sign_in_required integer; persistent integer; widespread integer;
  known boolean; reason text; notice text; proof_at timestamptz; cutoff timestamptz;
  renewed_at timestamptz; mail_count integer; scope_start timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(73150030);
  INSERT INTO incident_daily_budgets(day) VALUES ((now() AT TIME ZONE 'UTC')::date) ON CONFLICT DO NOTHING;
  FOR g IN SELECT * FROM incident_groups
      WHERE event='token_refresh_failed' AND source='extension_background' AND severity='transient'
        AND status<>'resolved' AND evidence_expires_at>now()
        AND (notification_status IN ('quiet','pending','failed','sending','sent')
          OR (notification_status='suppressed' AND notification_error IN ('Email policy: alert budget exhausted','Delivery day email budget exhausted')))
        AND NOT (notification_status IN ('pending','failed','sending') AND coalesce(notification_payload ? 'email',false))
        AND NOT (notification_status='sending' AND coalesce(notification_locked_until>now(),false))
        AND (notification_next_at IS NULL OR notification_next_at<=now())
        AND (last_seen>=now()-interval '30 minutes' OR notification_status IN ('pending','failed','sending')
          OR (last_seen>=now()-interval '6 hours' AND notification_status IN ('quiet','suppressed'))
          OR (last_seen>=now()-interval '6 hours' AND notification_status='sent' AND notification_payload->'authPolicy'->>'reason' IN ('persistent','widespread')))
      ORDER BY CASE WHEN notification_status IN ('pending','failed','sending') THEN 0 ELSE 1 END,
        notification_next_at NULLS FIRST,last_seen DESC LIMIT 50 FOR UPDATE LOOP
    IF (g.notification_status IN ('pending','failed','sending') AND g.notification_payload ? 'email')
      OR (g.notification_status='sending' AND g.notification_locked_until>now()) THEN CONTINUE; END IF;
    scope_start:=CASE WHEN g.notification_status='sent' AND g.notification_payload->'authPolicy'->>'reason' IN ('persistent','widespread')
      THEN greatest(now()-interval '6 hours',incident_auth_event_time(g.notification_payload->'authPolicy'->>'windowStart')) ELSE now()-interval '30 minutes' END;

    -- Complete retained cohort, not the three rotating examples. Examples are
    -- a fallback for originals that reached the diagnostic but not api_logs.
    WITH failures AS MATERIALIZED (
      SELECT r.attempt_id,r.owner_key,r.occurred_at,r.created_at,
        coalesce(l.full_request_body->'context',e.value->'context','{}'::jsonb) AS context,
        jsonb_build_object('eventId',r.id,'occurredAt',r.occurred_at,'userId',nullif(r.owner_key,'anonymous'),
          'identityVerified',l.user_id IS NOT NULL OR e.value->'identityVerified'='true'::jsonb,
          'source',g.source,'operationId',r.attempt_id,
          'context',coalesce(l.full_request_body->'context',e.value->'context','{}'::jsonb)) AS example
      FROM incident_receipts r
      LEFT JOIN LATERAL (SELECT a.user_id,a.full_request_body FROM api_logs a
        WHERE a.user_id=nullif(r.owner_key,'anonymous')::uuid AND a.endpoint='/event/token_refresh_failed'
          AND a.full_request_body->'context'->>'operationId'=r.attempt_id
          AND a.created_at>=r.created_at-interval '5 minutes' AND a.created_at<=now()
        ORDER BY a.created_at DESC LIMIT 1) l ON true
      LEFT JOIN LATERAL (SELECT value FROM jsonb_array_elements(g.examples) WHERE value->>'eventId'=r.id::text LIMIT 1) e ON true
      WHERE r.incident_id=g.id AND r.occurred_at BETWEEN now()-interval '6 hours' AND now() AND r.created_at<=now()
    ), scopes AS (
      SELECT DISTINCT owner_key,context->>'analyticsClientId' AS client FROM failures
      WHERE occurred_at>=scope_start OR EXISTS (
        SELECT 1 FROM api_logs a WHERE a.user_id=nullif(failures.owner_key,'anonymous')::uuid
          AND a.endpoint='/event/auth_session_result'
          AND a.created_at BETWEEN now()-interval '10 minutes' AND now()
          AND a.full_request_body->'context'->>'analyticsClientId'=failures.context->>'analyticsClientId'
          AND a.full_request_body->'context'->>'operationId'=failures.attempt_id
      ) OR EXISTS (
        SELECT 1 FROM api_logs a WHERE a.user_id=nullif(failures.owner_key,'anonymous')::uuid
          AND a.endpoint='/event/auth_action_result'
          AND a.created_at BETWEEN now()-interval '10 minutes' AND now()
          AND a.full_request_body->'context'->>'analyticsClientId'=failures.context->>'analyticsClientId'
          AND a.full_request_body->'context'->>'authRefreshOperationId'=failures.attempt_id
      )
    ), renewals AS MATERIALIZED (
        SELECT original.owner_key,original.context->>'analyticsClientId' AS client,
          max(t.at) AS at,max(t.at) FILTER (WHERE a.full_request_body->'context'->'signInRequired'='true') AS required_at,
          max(a.created_at) AS received_at
        FROM api_logs a
        JOIN failures original ON a.user_id=nullif(original.owner_key,'anonymous')::uuid
          AND original.context->>'analyticsClientId'=a.full_request_body->'context'->>'analyticsClientId'
          AND (original.attempt_id=a.full_request_body->'context'->>'operationId'
            -- The durable observer can arrive before its original failure (or
            -- outlive that failure's retained detail). Its bounded same-client
            -- episode is sufficient for background renewal, never Generate.
            OR (a.full_request_body->'context'->>'resultStatus'='silent_renewed'
              AND a.full_request_body->'context'->'signInRequired'='false'::jsonb
              AND a.full_request_body->'context'->>'operationId' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
              AND a.full_request_body->'context'->>'firstFailureClientId'=original.context->>'analyticsClientId'
              AND a.full_request_body->'context'->>'firstFailureEvent'='token_refresh_failed'
              AND incident_auth_event_time(a.full_request_body->'context'->>'firstFailureObservedAt')
                BETWEEN incident_auth_event_time(a.full_request_body->>'occurredAt')-interval '24 hours' AND original.occurred_at))
        CROSS JOIN LATERAL (SELECT incident_auth_event_time(a.full_request_body->>'occurredAt') AS at) t
        WHERE a.endpoint='/event/auth_session_result'
          AND a.created_at BETWEEN now()-interval '35 minutes' AND now()
          AND a.full_request_body->>'source'='extension_background'
          AND (regexp_match(a.full_request_body->>'extensionVersion','^([0-9]+)\.([0-9]+)\.([0-9]+)(?:\.[0-9]+)?$'))::numeric[]>=ARRAY[1,4,21]::numeric[]
          AND jsonb_typeof(a.full_request_body->'context'->'signInRequired')='boolean'
          AND ((a.full_request_body->'context'->>'resultStatus'='silent_renewed'
              AND a.full_request_body->'context'->>'reason'='token_refresh_success'
              AND a.full_request_body->'context'->>'authRefreshOperationId' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$')
            OR (a.full_request_body->'context'->>'resultStatus'='signed_in' AND a.full_request_body->'context'->>'reason'='auth_success'))
          AND t.at BETWEEN original.occurred_at AND now()
        GROUP BY original.owner_key,original.context->>'analyticsClientId'
    ), actions AS MATERIALIZED (
        SELECT original.owner_key,original.context->>'analyticsClientId' AS client,
          max(t.at) AS at,max(a.created_at) AS received_at FROM api_logs a
        JOIN failures original ON a.user_id=nullif(original.owner_key,'anonymous')::uuid
          AND original.context->>'analyticsClientId'=a.full_request_body->'context'->>'analyticsClientId'
          AND original.attempt_id=a.full_request_body->'context'->>'authRefreshOperationId'
        CROSS JOIN LATERAL (SELECT incident_auth_event_time(a.full_request_body->>'occurredAt') AS at) t
        WHERE a.endpoint='/event/auth_action_result'
          AND a.created_at BETWEEN now()-interval '35 minutes' AND now()
          AND a.full_request_body->>'source'='extension_content'
          AND (regexp_match(a.full_request_body->>'extensionVersion','^([0-9]+)\.([0-9]+)\.([0-9]+)(?:\.[0-9]+)?$'))::numeric[]>=ARRAY[1,4,19]::numeric[]
          AND a.full_request_body->'context'->>'entryPoint'='generate'
          AND a.full_request_body->'context'->>'resultStatus'='blocked'
          AND (a.full_request_body->'context'->'statusCode'='401' OR a.full_request_body->'context'->>'reason'='session_missing')
          AND a.full_request_body->'context'->>'operationId' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
          AND length(a.full_request_body->'context'->>'generationAttemptId')>0
          AND t.at BETWEEN original.occurred_at AND now()
        GROUP BY original.owner_key,original.context->>'analyticsClientId'
    ), facts AS (
      SELECT s.*,renewal.at AS renewed_at,renewal.required_at,action.at AS blocked_at,
        greatest(CASE WHEN renewal.required_at IS NOT NULL THEN renewal.received_at END,action.received_at,max(f.created_at)) AS proof_at,
        count(DISTINCT f.attempt_id) FILTER (WHERE f.occurred_at>coalesce(renewal.at,'-infinity')) AS outstanding,
        count(DISTINCT f.attempt_id) FILTER (WHERE f.occurred_at>coalesce(renewal.at,'-infinity')
          AND f.created_at<=now()-interval '1 minute') AS mature_outstanding,
        min(f.occurred_at) FILTER (WHERE f.occurred_at>coalesce(renewal.at,'-infinity')
          AND f.created_at<=now()-interval '1 minute') AS mature_first_failure,
        max(f.occurred_at) FILTER (WHERE f.occurred_at>coalesce(renewal.at,'-infinity')
          AND f.created_at<=now()-interval '1 minute') AS mature_last_failure,
        max(f.occurred_at) FILTER (WHERE f.occurred_at>coalesce(renewal.at,'-infinity')) AS last_failure,
        bool_and(coalesce(f.context->>'entryPoint' IN ('scheduled_refresh','startup_restore','sdk_refresh')
          AND coalesce(f.context->>'parentOperationId','')='' AND s.client IS NOT NULL,false)) AS known,
        (array_agg(f.example ORDER BY f.occurred_at DESC))[1] AS example
      FROM scopes s JOIN failures f ON f.owner_key=s.owner_key AND (f.context->>'analyticsClientId') IS NOT DISTINCT FROM s.client
      LEFT JOIN renewals renewal ON renewal.owner_key=s.owner_key AND renewal.client=s.client
      LEFT JOIN actions action ON action.owner_key=s.owner_key AND action.client=s.client
      WHERE f.occurred_at>=scope_start OR action.at>=now()-interval '30 minutes' OR renewal.required_at>=now()-interval '30 minutes'
      GROUP BY s.owner_key,s.client,renewal.at,renewal.required_at,renewal.received_at,action.at,action.received_at
    ) SELECT coalesce(jsonb_agg(to_jsonb(facts)),'[]') INTO clients FROM facts;

    recovered:=0; outstanding:=0; blocked:=0; generate_blocked:=0; sign_in_required:=0; persistent:=0; widespread:=0; known:=jsonb_array_length(clients)>0; sample:=NULL; proof_at:=NULL; renewed_at:=NULL;
    FOR c IN SELECT value FROM jsonb_array_elements(clients) LOOP
      known:=known AND coalesce((c->>'known')::boolean,false);
      proof_at:=greatest(proof_at,(c->>'proof_at')::timestamptz);
      renewed_at:=greatest(renewed_at,(c->>'renewed_at')::timestamptz);
      IF (c->>'outstanding')::integer=0 THEN recovered:=recovered+1; ELSE outstanding:=outstanding+1; END IF;
      IF c->>'blocked_at' IS NOT NULL THEN generate_blocked:=generate_blocked+1; END IF;
      IF c->>'required_at' IS NOT NULL THEN sign_in_required:=sign_in_required+1; END IF;
      IF c->>'blocked_at' IS NOT NULL OR c->>'required_at' IS NOT NULL THEN
        blocked:=blocked+1; sample:=c->'example';
      ELSIF (c->>'mature_outstanding')::integer>=3 AND (c->>'mature_last_failure')::timestamptz>=now()-interval '30 minutes'
        AND (c->>'mature_last_failure')::timestamptz-(c->>'mature_first_failure')::timestamptz>=interval '5 minutes' THEN
        persistent:=persistent+1; IF blocked=0 THEN sample:=c->'example'; END IF;
      END IF;
      IF (c->>'outstanding')::integer>0 AND (c->>'last_failure')::timestamptz>=now()-interval '10 minutes' THEN
        widespread:=widespread+1; IF sample IS NULL THEN sample:=c->'example'; END IF;
      END IF;
    END LOOP;
    -- Unknown/foreground attribution never gets suppressed by this policy.
    IF NOT known THEN
      IF g.notification_status NOT IN ('pending','failed','sending') THEN
        UPDATE incident_groups SET notification_next_at=now()+interval '2 minutes' WHERE id=g.id;
      END IF;
      RETURN NEXT g.id; CONTINUE;
    END IF;
    reason:=CASE WHEN blocked>0 THEN 'blocked' WHEN persistent>0 THEN 'persistent' WHEN widespread>=3 THEN 'widespread' ELSE NULL END;
    notice:=g.notification_payload->'authPolicy'->>'reason';
    cutoff:=incident_auth_event_time(g.notification_payload->'authPolicy'->>'checkedAt');
    IF reason IS NULL AND recovered>0 AND outstanding=0 AND blocked=0
        AND g.notification_status='sent' AND notice IN ('persistent','widespread') THEN reason:='recovery'; END IF;

    IF reason IS NULL THEN
      IF g.notification_status IN ('pending','failed','sending') THEN
        IF g.notification_budget_day IS NOT NULL THEN
          UPDATE incident_daily_budgets SET emails=greatest(0,emails-1) WHERE day=g.notification_budget_day;
        END IF;
        UPDATE incident_groups SET notification_status='quiet',notification_budget_day=NULL,
          notification_locked_until=NULL,notification_error='Email policy: background-only; no blocked action or persistent failures',
          notification_next_at=now()+interval '2 minutes' WHERE id=g.id;
      ELSIF g.notification_status='suppressed' THEN
        UPDATE incident_groups SET notification_status='quiet',notification_error='Email policy: background-only; no blocked action or persistent failures',
          notification_next_at=now()+interval '2 minutes' WHERE id=g.id;
      ELSE
        UPDATE incident_groups SET notification_next_at=now()+interval '2 minutes' WHERE id=g.id;
      END IF;
      CONTINUE;
    END IF;
    IF g.notification_status='sent' AND reason<>'recovery' AND (proof_at<=cutoff
        OR (notice<>'recovery' AND reason<>'blocked' AND g.notified_at>now()-interval '1 hour')) THEN
      UPDATE incident_groups SET notification_next_at=now()+interval '2 minutes' WHERE id=g.id;
      CONTINUE;
    END IF;
    info:=jsonb_build_object('reason',reason,'checkedAt',now(),'windowStart',CASE WHEN reason='recovery' THEN scope_start ELSE now()-interval '30 minutes' END,
      'blockedClients',blocked,'persistentClients',persistent,'recentFailureClients',widespread,
      'generateBlockedClients',generate_blocked,'signInRequiredClients',sign_in_required,
      'unrecoveredClients',outstanding,'recoveredClients',recovered,'renewedAt',renewed_at);
    snapshot:=jsonb_build_object('incidentId',g.id,'event',g.event,'source',g.source,'stage',g.stage,
      'severity',g.severity,'release',g.release,'market',g.market,'example',coalesce(sample,g.notification_payload->'example',g.examples->-1),'authPolicy',info);
    IF NOT incident_fit_payload(greatest(0,octet_length(snapshot::text)-coalesce(octet_length(g.notification_payload::text),0))) THEN CONTINUE; END IF;
    IF g.notification_status NOT IN ('pending','failed','sending') THEN
      UPDATE incident_daily_budgets SET emails=emails+1 WHERE day=(now() AT TIME ZONE 'UTC')::date AND emails<19 RETURNING emails INTO mail_count;
      IF NOT FOUND THEN
        IF g.notification_status<>'suppressed' THEN
          UPDATE incident_daily_budgets SET suppressed=suppressed+1 WHERE day=(now() AT TIME ZONE 'UTC')::date;
        END IF;
        UPDATE incident_groups SET notification_status='suppressed',notification_payload=snapshot,
          notification_error='Email policy: alert budget exhausted',notification_next_at=now()+interval '2 minutes' WHERE id=g.id;
        CONTINUE;
      END IF;
      UPDATE incident_groups SET notification_key=gen_random_uuid(),notification_created_at=now(),notification_attempts=0,
        notification_budget_day=(now() AT TIME ZONE 'UTC')::date WHERE id=g.id;
    END IF;
    UPDATE incident_groups SET notification_status='pending',notification_payload=snapshot,
      notification_next_at=now(),notification_locked_until=NULL,notification_error=NULL WHERE id=g.id;
    RETURN NEXT g.id;
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION incident_prepare_auth_notifications() FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
