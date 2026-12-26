-- Read-only, before the native migrations. Safe to compare main and an
-- unmodified preview. This reads PostgreSQL catalogs only. No account,
-- purchase, object, migration body, setting value or API key is returned.
WITH
required_tables(area, names) AS (VALUES
  ('trial', ARRAY['profiles','first_draft_attempts','free_trial_ip_usage','daily_stats','system_settings','guest_checkouts']),
  ('model', ARRAY['guest_models','user_models','user_model_settings','user_model_attempts','listing_photo_jobs','listing_photo_attempts']),
  ('account', ARRAY['api_logs','rate_limits','generation_reservations','mobile_generation_idempotency','credit_ledger'])
),
required_fields(area,target,names) AS (VALUES
  ('trial','auth.users', ARRAY['id','is_anonymous','raw_app_meta_data','raw_user_meta_data','email','phone']),
  ('trial','public.profiles', ARRAY['id','account_status','subscription_status','free_lifetime_generations_used','pack_credits']),
  ('trial','public.guest_checkouts', ARRAY['activation_attempts','device_digest','previous_session_id','claimed_by','released_at','paid_at']),
  ('trial','public.first_draft_attempts', ARRAY['receipt','state','started']),
  ('support','auth.users', ARRAY['email_confirmed_at','phone_confirmed_at']),
  ('account','public.profiles', ARRAY['email','api_calls_this_month','subscription_tier','last_api_call_reset','is_legacy_plan',
    'current_period_end','seller_interval','seller_reset_at','free_trial_limit','custom_daily_limit','custom_monthly_limit',
    'custom_limit_expires_at','abuse_reason','ai_instructions','paid_access_expires_at','web_feedback_seen_at',
    'stripe_customer_id','stripe_subscription_id']),
  ('account','public.mobile_generation_idempotency', ARRAY['request_id','user_id','client','status','response_json',
    'commit_pending','reservation_id','expires_at','created_at']),
  ('store','public.generation_reservations', ARRAY['id','user_id','entitlement_type','metadata','status']),
  ('store','public.credit_ledger', ARRAY['user_id','type','delta','balance_after','metadata'])
),
required_triggers(area,target,name) AS (VALUES
  ('account','auth.users','on_auth_user_created_create_profile'),
  ('account','public.profiles','seller_profile_guard'),
  ('account','public.generation_reservations','snapshot_seller_usage_period'),
  ('account','public.generation_reservations','track_free_trial_ip_insert'),
  ('account','public.generation_reservations','track_free_trial_ip_resolution')
),
protected_rpcs(area,signature) AS (VALUES
  ('trial','first_draft_step(text,uuid,text,integer,uuid)'),
  ('trial','listing_photo_daily_cost()'),
  ('model','guest_model_step(text,text,jsonb)'),
  ('model','user_model_mutate(uuid,text,jsonb)'),
  ('model','listing_photo_mutate(uuid,text,jsonb)')
),
new_tables(name) AS (SELECT unnest(ARRAY[
  'native_signup_admissions','native_guest_drafts','native_trial_attempts','native_event_quota','native_event_daily','native_store_accounts',
  'native_store_receipts','native_store_links','native_support_requests','mobile_transfers','mobile_transfer_photos'
])),
new_functions(name) AS (SELECT unnest(ARRAY[
  'issue_native_signup','record_native_events','native_guest_step','cleanup_native_generation',
  'native_pack_hold','native_store_step','move_native_wallet','submit_native_support','mobile_transfer'
])),
checks(area,item,ok) AS (
  SELECT area,name,to_regclass('public.'||name) IS NOT NULL FROM required_tables,unnest(names) name
  UNION ALL
  SELECT area,target||'.'||name,EXISTS(
    SELECT 1 FROM pg_attribute a WHERE a.attrelid=to_regclass(target) AND a.attname=name AND NOT a.attisdropped
  ) FROM required_fields,unnest(names) name
  UNION ALL
  SELECT area,name,EXISTS(
    SELECT 1 FROM pg_trigger t WHERE t.tgrelid=to_regclass(r.target) AND t.tgname=r.name AND t.tgenabled IN ('O','A')
  ) FROM required_triggers r
  UNION ALL
  SELECT area,signature,EXISTS(
    SELECT 1 FROM pg_proc p WHERE p.oid=to_regprocedure('public.'||signature)
      AND has_function_privilege(to_regrole('service_role'),p.oid,'EXECUTE')
      AND NOT has_function_privilege(to_regrole('anon'),p.oid,'EXECUTE')
      AND NOT has_function_privilege(to_regrole('authenticated'),p.oid,'EXECUTE')
  ) FROM protected_rpcs
  UNION ALL
  SELECT 'account',name,EXISTS(
    SELECT 1 FROM pg_proc p WHERE p.pronamespace=to_regnamespace('public') AND p.proname=name
      AND has_function_privilege(to_regrole('service_role'),p.oid,'EXECUTE')
  ) FROM unnest(ARRAY['claim_mobile_generation_idempotency','reserve_and_bind_mobile_generation_reservation',
       'complete_mobile_generation_idempotency','fail_mobile_generation_idempotency','cleanup_expired_mobile_generation_idempotency']) name
  UNION ALL
  SELECT 'trial','admit_paid_guest',EXISTS(
    SELECT 1 FROM pg_trigger t WHERE t.tgrelid=to_regclass('auth.users') AND t.tgname='admit_paid_guest'
      AND t.tgenabled IN ('O','A') AND t.tgfoid=to_regprocedure('public.admit_paid_guest()')
      AND t.tgtype=7 AND t.tgqual IS NOT NULL AND position('is_anonymous' IN pg_get_triggerdef(t.oid))>0)
  UNION ALL
  SELECT 'store','ledger purchase and adjustment',EXISTS(
    SELECT 1 FROM pg_constraint c WHERE c.conrelid=to_regclass('public.credit_ledger')
      AND c.conname='credit_ledger_type_check' AND c.convalidated
      AND position('adjustment' IN pg_get_constraintdef(c.oid))>0
      AND position('purchase' IN pg_get_constraintdef(c.oid))>0)
  UNION ALL
  SELECT 'store','pack credit hold',EXISTS(
    SELECT 1 FROM pg_constraint c WHERE c.conrelid=to_regclass('public.generation_reservations')
      AND c.conname='generation_reservations_entitlement_type_check' AND c.convalidated
      AND position('pack_credit' IN pg_get_constraintdef(c.oid))>0)
  UNION ALL
  SELECT 'unused_names',name,to_regclass('public.'||name) IS NULL FROM new_tables
  UNION ALL
  SELECT 'unused_names',name,NOT EXISTS(
    SELECT 1 FROM pg_proc p WHERE p.pronamespace=to_regnamespace('public') AND p.proname=name
  ) FROM new_functions
  UNION ALL
  SELECT 'unused_names','profiles.native_plan_id',NOT EXISTS(
    SELECT 1 FROM pg_attribute a WHERE a.attrelid=to_regclass('public.profiles') AND a.attname='native_plan_id' AND NOT a.attisdropped)
  UNION ALL
  SELECT 'unused_names',name,NOT EXISTS(
    SELECT 1 FROM pg_trigger t WHERE t.tgrelid=to_regclass('public.generation_reservations') AND t.tgname=name
  ) FROM unnest(ARRAY['native_pack_debit','native_pack_release']) name
  UNION ALL
  SELECT 'desktop','pg_cron',EXISTS(SELECT 1 FROM pg_extension WHERE extname='pg_cron')
)
SELECT area,count(*) AS checks,count(*) FILTER (WHERE ok) AS matched,
       coalesce(array_agg(item ORDER BY item) FILTER (WHERE NOT ok),'{}') AS review
FROM checks GROUP BY area ORDER BY area;
