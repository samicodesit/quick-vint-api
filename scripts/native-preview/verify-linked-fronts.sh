#!/usr/bin/env bash
# Two disposable PostgreSQL databases, one unmodified and one with the private budget.
set -euo pipefail
cd "$(dirname "$0")/../.."
unset DOCKER_CONTEXT
export DOCKER_HOST=unix:///var/run/docker.sock
name="autolister-linked-fronts-$$-$RANDOM"
cid="$(docker run --name "$name" --rm --detach --pull=never --network none \
  --tmpfs /var/lib/postgresql/data:rw,size=192m \
  -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17-alpine)"
[[ "$cid" =~ ^[0-9a-f]{64}$ ]]
trap 'docker rm --force "$cid" >/dev/null' EXIT
for _ in {1..100}; do
  if docker exec "$cid" pg_isready -q -h 127.0.0.1 -U postgres; then break; fi
  sleep .2
done
db=postgres
sql() { docker exec -i "$cid" psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"; }
sql <<'SQL'
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
CREATE DATABASE linked_standard;
CREATE DATABASE linked_budget;
SQL
migration=migrations/2026-12-26_native_linked_fronts.sql
undo() { sql -c "SET autolister.undo_linked_fronts='on'" -f - < "$migration"; }
for db in linked_standard linked_budget; do
  sql <<'SQL'
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,
  raw_user_meta_data jsonb,raw_app_meta_data jsonb,is_anonymous boolean DEFAULT false,phone text);
CREATE TABLE profiles(id uuid PRIMARY KEY,subscription_status text DEFAULT 'free',
  paid_access_expires_at timestamptz,current_period_end timestamptz,created_at timestamptz DEFAULT now(),
  email text,account_status text DEFAULT 'active',free_trial_limit int DEFAULT 1,
  free_lifetime_generations_used int DEFAULT 0,pack_credits int DEFAULT 0,subscription_tier text DEFAULT 'free',
  stripe_customer_id text,stripe_subscription_id text,seller_interval text);
CREATE TABLE credit_ledger(user_id uuid,type text,delta integer,stripe_session_id text);
CREATE TABLE generation_reservations(user_id uuid,status text,entitlement_type text,metadata jsonb);
CREATE TABLE daily_stats(date text PRIMARY KEY,total_api_calls int,estimated_cost numeric,created_at timestamptz,updated_at timestamptz);
CREATE TABLE system_settings(key text,value text);
INSERT INTO system_settings VALUES ('emergency_brake','false');
CREATE FUNCTION public.listing_photo_daily_cost() RETURNS numeric LANGUAGE sql AS 'SELECT 0';
CREATE FUNCTION public.claim_generation_offer(uuid,uuid) RETURNS bool LANGUAGE sql AS 'SELECT false';
CREATE FUNCTION public.dismiss_generation_offer(uuid,uuid) RETURNS bool LANGUAGE sql AS 'SELECT false';
SQL
  for m in 2026-12-21_guest_first_draft 2026-12-23_guest_checkout 2026-12-24_guest_purchase_recovery \
    20261223142121_release_web_checkout 20261223145100_direct_guest_checkout; do
    sql < "migrations/$m.sql"
  done
  sql < scripts/native-preview/prerequisites.sql
  sql < migrations/2026-12-26_native_generation.sql
  sql < migrations/2026-12-26_native_store.sql
  if [[ "$db" == linked_budget ]]; then
    sql < scripts/native-preview/private-trial-budget.sql
    sql -c 'ALTER TABLE profiles ADD COLUMN native_plan_id uuid'
  else
    sql < scripts/native-preview/activate-store.sql
  fi
  sql < scripts/native-preview/activate-admission.sql
  sql <<'SQL'
CREATE TABLE before_patch AS SELECT oid,prosrc,proacl FROM pg_proc
  WHERE proname IN ('move_native_wallet','native_guest_step','native_store_step');
CREATE FUNCTION fixture_guest() RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE g uuid:=gen_random_uuid(); proof text:=encode(sha256(convert_to(g::text,'UTF8')),'hex');
BEGIN
  ASSERT issue_native_signup(repeat('c',64),encode(sha256(convert_to(proof,'UTF8')),'hex'));
  INSERT INTO auth.users(id,is_anonymous,raw_user_meta_data)
    VALUES(g,true,jsonb_build_object('native_proof',proof));
  RETURN g;
END $$;
-- An ambiguous historical link must never become a source of private content.
CREATE TABLE old_link AS SELECT fixture_guest() AS guest,gen_random_uuid() AS member,gen_random_uuid() AS request;
INSERT INTO auth.users(id,email,email_confirmed_at) SELECT member,'old@example.invalid',now() FROM old_link;
INSERT INTO native_store_links SELECT guest,member FROM old_link;
INSERT INTO native_guest_drafts(owner_id,request_id,receipt,state,result)
  SELECT guest,request,gen_random_uuid(),'succeeded','{}' FROM old_link;
SQL
  sql < "$migration"
  sql <<'SQL'
DO $$
DECLARE
  member uuid:=gen_random_uuid(); other_user uuid:=gen_random_uuid();
  first_guest uuid:=fixture_guest(); second_guest uuid:=fixture_guest(); restored uuid:=fixture_guest();
  first_req uuid:=gen_random_uuid(); req uuid:=gen_random_uuid(); restored_req uuid:=gen_random_uuid();
  args jsonb:=jsonb_build_object('ip',repeat('a',64),'cap',5,'sourceHash',repeat('b',64),'requestHash',repeat('c',64));
  proof jsonb; old old_link; r record; link jsonb;
BEGIN
  ASSERT NOT EXISTS(SELECT FROM before_patch b JOIN pg_proc p USING(oid) WHERE b.proacl IS DISTINCT FROM p.proacl);
  ASSERT NOT has_function_privilege('authenticated','public.native_guest_step(uuid,uuid,text,jsonb)','execute');
  ASSERT NOT has_function_privilege('service_role','public.move_native_wallet(uuid,uuid,boolean)','execute');
  ASSERT NOT has_column_privilege('service_role','public.native_store_links','linked_draft','select');
  SELECT * INTO old FROM old_link;
  PERFORM move_native_wallet(old.guest,old.member,false);
  ASSERT native_guest_step(old.member,old.request,'read')->>'state'='missing';
  INSERT INTO auth.users(id,email,email_confirmed_at)
    VALUES(member,'member@example.invalid',now()),(other_user,'other@example.invalid',now());
  IF current_database()='linked_budget' THEN
    INSERT INTO native_test_budget(day,enabled) VALUES(current_date,true);
  END IF;
  FOR r IN SELECT * FROM (VALUES(first_guest,first_req),(second_guest,req),(restored,restored_req)) AS items(g,q)
  LOOP
    proof:=native_guest_step(r.g,r.q,'reserve',args);
    ASSERT proof->>'state'='reserved';
    ASSERT native_guest_step(r.g,r.q,'complete',proof||'{"result":{"title":"shirt","description":"blue"}}')->>'state'='succeeded';
    link:=jsonb_build_object('owner',member,'guest',r.g);
    IF r.g=restored THEN
      PERFORM move_native_wallet(restored,member,true);
    ELSE
      ASSERT native_store_step('link',link)='{"linked":true}'::jsonb;
    END IF;
    -- Retrying a link must never convert a restore to an authorized content transfer.
    ASSERT native_store_step('link',link)='{"linked":true}'::jsonb;
  END LOOP;
  ASSERT native_guest_step(member,restored_req,'read')->>'state'='missing';
  ASSERT native_guest_step(member,restored_req,'start_front',args)->>'state'='missing';
  ASSERT native_guest_step(member,first_req,'read')->>'state'='succeeded';
  ASSERT native_guest_step(member,req,'read')->>'state'='succeeded';
  -- Duplicate client IDs cannot shadow the primary or delegated receipt.
  FOR r IN SELECT fixture_guest() AS g,q FROM (VALUES(first_req),(req)) AS duplicate(q)
  LOOP
    INSERT INTO native_guest_drafts(owner_id,request_id,receipt,state,result)
      VALUES(r.g,r.q,gen_random_uuid(),'succeeded','{}');
    ASSERT native_store_step('link',jsonb_build_object('owner',member,'guest',r.g))->>'code'='account_mismatch';
    ASSERT NOT EXISTS(SELECT FROM native_store_links WHERE guest=r.g);
  END LOOP;
  ASSERT native_guest_step(second_guest,req,'read')->>'state'='missing';
  ASSERT native_guest_step(second_guest,req,'reserve',args)->>'state'='missing';
  ASSERT native_guest_step(other_user,req,'read')->>'state'='missing';
  ASSERT native_guest_step(other_user,req,'start_front',args)->>'state'='missing';
  ASSERT native_guest_step(member,req,'start_front','{}')->>'state'='conflict';
  UPDATE profiles SET account_status='paused' WHERE id=member;
  ASSERT native_guest_step(member,req,'start_front',args)->>'state'='denied';
  UPDATE profiles SET account_status='active' WHERE id=member;
  UPDATE system_settings SET value='true';
  ASSERT native_guest_step(member,req,'start_front',args)->>'state'='denied';
  UPDATE system_settings SET value='false';
  IF current_database()='linked_budget' THEN
    UPDATE native_test_budget SET enabled=false;
    ASSERT native_guest_step(member,req,'start_front',args)->>'state'='busy';
    UPDATE native_test_budget SET enabled=true;
  END IF;
  proof:=native_guest_step(member,req,'start_front',args);
  ASSERT proof->>'state'='reserved';
  ASSERT native_guest_step(member,req,'start_front',args)->>'state'='pending';
  ASSERT native_guest_step(member,req,'finish_front',args)->>'state'='conflict';
  ASSERT native_guest_step(member,req,'finish_front',args||proof||'{"front":"blue-shirt"}')->>'state'='succeeded';
  ASSERT native_guest_step(member,req,'start_front',args)->>'front'='blue-shirt';
  ASSERT native_guest_step(member,req,'read')#>>'{result,front}'='blue-shirt';
  ASSERT native_guest_step(member,first_req,'read')->>'frontState'='idle';
  ASSERT (SELECT count(*)=3 FROM native_trial_attempts);
  ASSERT NOT EXISTS(SELECT FROM native_store_receipts);
  ASSERT NOT EXISTS(SELECT FROM credit_ledger);
  IF current_database()='linked_budget' THEN
    ASSERT (SELECT fronts=1 AND drafts=3 FROM native_test_budget);
  END IF;
END $$;
SQL
  if result="$(undo 2>&1)"; then echo 'Rollback accepted unexpired drafts' >&2; exit 1; fi
  [[ "$result" == *'Wait for linked draft recovery windows to expire'* ]] || { echo "$result" >&2; exit 1; }
  sql <<'SQL'
UPDATE native_guest_drafts SET started=now()-interval '25 hours';
SELECT cleanup_native_generation();
DO $$
DECLARE link native_store_links;
BEGIN
  SELECT * INTO STRICT link FROM native_store_links WHERE linked_draft IS NOT NULL;
  ASSERT native_guest_step(link.destination,link.linked_draft,'read')->>'state'='expired';
  ASSERT native_guest_step(link.destination,link.linked_draft,'start_front')->>'state'='expired';
  ASSERT NOT EXISTS(SELECT FROM native_guest_drafts WHERE result IS NOT NULL OR front IS NOT NULL);
END $$;
SQL
  undo
  sql <<'SQL'
DO $$ BEGIN
  ASSERT NOT EXISTS(SELECT FROM before_patch b LEFT JOIN pg_proc p USING(oid)
    WHERE b.proacl IS DISTINCT FROM p.proacl OR b.prosrc IS DISTINCT FROM p.prosrc);
  ASSERT NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='native_store_links'::regclass AND attname='linked_draft');
END $$;
SQL
  echo "$db passed. Linked fronts, restore isolation, replay, limits, expiry and rollback."
done
