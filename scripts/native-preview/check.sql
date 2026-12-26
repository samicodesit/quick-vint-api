-- Read-only post-migration check for an isolated test project. This reports
-- missing or unsafe dependencies by name only. No account data is read.
WITH
required_tables(name) AS (SELECT unnest(ARRAY[
  'profiles','api_logs','system_settings','daily_stats','rate_limits','generation_reservations',
  'credit_ledger','mobile_generation_idempotency','first_draft_attempts','free_trial_ip_usage',
  'user_model_settings','user_models','user_model_attempts','listing_photo_jobs',
  'listing_photo_attempts','guest_checkouts','guest_models'
])),
required_fields(name) AS (SELECT unnest(ARRAY[
  'id','email','api_calls_this_month','subscription_status','subscription_tier','last_api_call_reset',
  'is_legacy_plan','current_period_end','seller_interval','seller_reset_at','free_trial_limit',
  'free_lifetime_generations_used','pack_credits','custom_daily_limit','custom_monthly_limit',
  'custom_limit_expires_at','account_status','abuse_reason','ai_instructions','paid_access_expires_at',
  'web_feedback_seen_at','stripe_customer_id','stripe_subscription_id','native_plan_id'
])),
private_tables(name) AS (SELECT unnest(ARRAY[
  'native_signup_admissions','native_guest_drafts','native_trial_attempts','native_event_quota','native_event_daily',
  'native_store_accounts','native_store_receipts','native_store_links','native_support_requests',
  'mobile_transfers','mobile_transfer_photos'
])),
required_rpc(name) AS (SELECT unnest(ARRAY[
  'issue_native_signup(text,text)','record_native_events(date,text,text,jsonb)',
  'native_guest_step(uuid,uuid,text,jsonb)','cleanup_native_generation()','native_store_step(text,jsonb)',
  'submit_native_support(text,text,uuid,boolean,text,uuid)',
  'mobile_transfer(text,uuid,text,text,text,jsonb,int,int,text)',
  'first_draft_step(text,uuid,text,int,uuid)','guest_model_step(text,text,jsonb)',
  'user_model_mutate(uuid,text,jsonb)','listing_photo_mutate(uuid,text,jsonb)'
])),
required_triggers(target,name) AS (VALUES
  ('auth.users','admit_paid_guest'), ('public.profiles','seller_profile_guard'),
  ('public.generation_reservations','native_pack_debit'),
  ('public.generation_reservations','native_pack_release')
),
buckets(name) AS (VALUES ('user-models'), ('listing-model-photos'), ('temp-uploads')),
checks(issue,dependency) AS (
  SELECT 'missing table',name FROM required_tables WHERE to_regclass('public.'||name) IS NULL
  UNION ALL
  SELECT 'missing profile field',name FROM required_fields r WHERE NOT EXISTS(
    SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.profiles') AND attname=r.name AND NOT attisdropped)
  UNION ALL
  SELECT 'missing or exposed table',name FROM private_tables p WHERE NOT EXISTS(
    SELECT 1 FROM pg_class c WHERE c.oid=to_regclass('public.'||p.name) AND c.relrowsecurity
      AND NOT has_any_column_privilege('anon',c.oid,'SELECT,INSERT,UPDATE')
      AND NOT has_any_column_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE')
      AND NOT has_table_privilege('anon',c.oid,'DELETE,TRUNCATE')
      AND NOT has_table_privilege('authenticated',c.oid,'DELETE,TRUNCATE'))
  UNION ALL
  SELECT 'missing or unsafe RPC',name FROM required_rpc r WHERE NOT EXISTS(
    SELECT 1 FROM pg_proc p WHERE p.oid=to_regprocedure('public.'||r.name)
      AND has_function_privilege('service_role',p.oid,'EXECUTE')
      AND NOT has_function_privilege('anon',p.oid,'EXECUTE')
      AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE'))
  UNION ALL
  SELECT 'missing or disabled trigger',name FROM required_triggers r WHERE NOT EXISTS(
    SELECT 1 FROM pg_trigger t WHERE t.tgrelid=to_regclass(r.target) AND t.tgname=r.name
      AND t.tgenabled IN ('O','A'))
  UNION ALL
  SELECT 'missing or public bucket',name FROM buckets b WHERE NOT EXISTS(
    SELECT 1 FROM storage.buckets s WHERE s.id=b.name AND s.public IS FALSE)
  UNION ALL
  SELECT 'missing sandbox constraint','guest_checkouts_session_id_check' WHERE NOT EXISTS(
    SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.guest_checkouts')
      AND conname='guest_checkouts_session_id_check' AND convalidated
      AND position('cs_test_' IN replace(pg_get_constraintdef(oid),chr(92),'')) > 0)
)
SELECT issue,dependency FROM checks ORDER BY issue,dependency;
