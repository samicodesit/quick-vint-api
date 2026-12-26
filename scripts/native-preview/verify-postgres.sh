#!/usr/bin/env bash
# No database URL, published port, network, external data or persistent volume.
set -euo pipefail
cd "$(dirname "$0")/../.."
cid="$(docker run --rm --detach --pull=never --network none \
  --tmpfs /var/lib/postgresql/data:rw,size=192m \
  -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17-alpine)"
[[ "$cid" =~ ^[0-9a-f]{64}$ ]]
trap 'docker rm --force "$cid" >/dev/null' EXIT
for _ in {1..100}; do
  if docker exec "$cid" pg_isready -q -h 127.0.0.1 -U postgres; then break; fi
  sleep .2
done
sql() { docker exec -i "$cid" psql -X -qAt -v ON_ERROR_STOP=1 -U postgres "$@"; }
sql <<'SQL'
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,
  raw_user_meta_data jsonb,raw_app_meta_data jsonb,is_anonymous boolean DEFAULT false,phone text);
CREATE TABLE profiles(id uuid PRIMARY KEY,subscription_status text DEFAULT 'free',
  paid_access_expires_at timestamptz,current_period_end timestamptz);
CREATE TABLE credit_ledger(user_id uuid,type text,delta integer,stripe_session_id text);
CREATE TABLE generation_reservations(user_id uuid, status text,entitlement_type text,metadata jsonb);
CREATE FUNCTION public.claim_generation_offer(uuid,uuid) RETURNS bool LANGUAGE sql AS 'SELECT false';
CREATE FUNCTION public.dismiss_generation_offer(uuid,uuid) RETURNS bool LANGUAGE sql AS 'SELECT false';
SQL
for m in 2026-12-21_guest_first_draft 2026-12-23_guest_checkout 2026-12-24_guest_purchase_recovery \
  20261223142121_release_web_checkout 20261223145100_direct_guest_checkout 2026-12-25_live_guest_packs; do
  sql < "migrations/$m.sql"
done
sql <<'SQL'
INSERT INTO guest_checkouts(request_id,product,billing_interval,price_id,amount,credits,session_id,checkout_email,device_digest,paid_at)
  VALUES(gen_random_uuid(),'credits_10','once','fixture',299,10,'cs_live_fixture','test@example.invalid',repeat('c',64),now());
CREATE FUNCTION accept_guest(proof jsonb) RETURNS bool LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO auth.users(id,is_anonymous,raw_user_meta_data) VALUES(gen_random_uuid(),true,proof);
  RETURN true;
EXCEPTION WHEN insufficient_privilege THEN RETURN false;
END $$;
CREATE FUNCTION accept_pack() RETURNS bool LANGUAGE sql AS $$
  SELECT accept_guest(jsonb_build_object('pack_proof',repeat('c',64)));
$$;
DO $$
BEGIN
  ASSERT NOT accept_guest('{}');
  ASSERT accept_pack();
END $$;
SQL
sql < migrations/2026-12-26_native_generation.sql
for m in native_store native_support mobile_transfer; do
  sql < "migrations/2026-12-26_$m.sql"
done
sql <<'SQL'
DO $$
BEGIN
  ASSERT NOT has_function_privilege('service_role','public.native_store_step(text,jsonb)','execute');
  ASSERT NOT has_function_privilege('service_role','public.issue_native_signup(text,text)','execute');
  ASSERT NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='public.profiles'::regclass AND attname='native_plan_id');
  ASSERT NOT EXISTS(SELECT FROM pg_trigger WHERE tgname IN ('native_pack_debit','native_pack_release'));
  ASSERT (SELECT position('native_proof' IN prosrc)=0 FROM pg_proc WHERE oid='public.admit_paid_guest()'::regprocedure);
  ASSERT accept_pack();
END $$;
SQL
sql < scripts/native-preview/activate-admission.sql
# Exercise NOWAIT with a separate transaction holding an ordinary reader lock.
sql -c "BEGIN; LOCK public.profiles IN ACCESS SHARE MODE; SELECT pg_sleep(2); COMMIT" >/dev/null &
holder=$!
for _ in {1..60}; do
  [[ "$(sql -c "SELECT count(*) FROM pg_locks WHERE relation='profiles'::regclass AND granted")" != 0 ]] && break
  sleep .05
done
if result="$(sql < scripts/native-preview/activate-store.sql 2>&1)"; then
  echo "Store DDL did not abort on active reader" >&2
  exit 1
fi
[[ "$result" == *'could not obtain lock on relation "'*'profiles"'* ]] || { echo "$result" >&2; exit 1; }
wait "$holder"
[[ "$(sql -c "SELECT NOT has_function_privilege('service_role','public.native_store_step(text,jsonb)','execute')")" == t ]]
sql < scripts/native-preview/activate-store.sql
sql <<'SQL'
DO $$
BEGIN
  ASSERT NOT accept_guest('{}');
  ASSERT NOT accept_guest(jsonb_build_object('native_proof',repeat('a',64),'pack_proof',repeat('c',64)));
  FOR i IN 1..3 LOOP ASSERT accept_pack(); END LOOP;
  ASSERT NOT accept_pack();
  ASSERT (SELECT activation_attempts=5 FROM guest_checkouts);
  ASSERT NOT EXISTS(SELECT FROM auth.users WHERE raw_user_meta_data ? 'pack_proof' OR raw_app_meta_data ? 'native_mobile');
  ASSERT issue_native_signup(repeat('b',64),encode(sha256(convert_to(repeat('a',64),'UTF8')),'hex'));
END $$;
SQL
signup="SELECT accept_guest(jsonb_build_object('native_proof',repeat('a',64)))"
# Two concurrent clients submit the same valid mobile proof.
sql -c "$signup" >/dev/null &
first=$!
sql -c "$signup" >/dev/null
wait "$first"
sql <<'SQL'
DO $$
BEGIN
  ASSERT NOT accept_guest(jsonb_build_object('native_proof',repeat('a',64)));
  ASSERT (SELECT count(*)=1 FROM auth.users WHERE raw_app_meta_data->>'native_mobile'='true');
  ASSERT NOT EXISTS(SELECT FROM auth.users WHERE raw_user_meta_data ? 'native_proof');
  ASSERT (SELECT count(*)=6 FROM auth.users);
  ASSERT NOT EXISTS(SELECT FROM credit_ledger);
  ASSERT NOT EXISTS(SELECT FROM native_store_receipts);
  ASSERT NOT EXISTS(SELECT FROM first_draft_attempts);
  ASSERT NOT EXISTS(SELECT FROM native_trial_attempts);
END $$;
SQL
echo "PostgreSQL 17 passed. Web checkout preserved, one mobile admission, no grants, busy schema refused."
