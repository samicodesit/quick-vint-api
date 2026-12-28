-- Apply after native_generation, native_store and any private-trial-budget patch.
-- Only an explicit link of two authenticated sessions may delegate a draft.
-- Old links and purchase restores have no proof of that consent. Never backfill.
-- To reverse, run this file in a fresh session after SET autolister.undo_linked_fronts='on'.
-- Undo refuses to remove access controls on any still-recoverable linked draft.
BEGIN;
SET LOCAL lock_timeout='250ms';
LOCK TABLE public.native_store_links IN ACCESS EXCLUSIVE MODE NOWAIT;

DO $migration$
DECLARE
  undo boolean:=coalesce(current_setting('autolister.undo_linked_fronts',true)='on',false);
  wallet regprocedure:='public.move_native_wallet(uuid,uuid,boolean)'::regprocedure;
  step regprocedure:='public.native_guest_step(uuid,uuid,text,jsonb)'::regprocedure;
  wallet_marker text:='  IF NOT is_restore AND NOT EXISTS(SELECT FROM public.native_guest_drafts WHERE owner_id=dest_id) THEN';
  guest_marker text:='  SELECT * INTO g FROM public.native_guest_drafts WHERE owner_id=p_owner FOR UPDATE;';
  wallet_patch text:=$wallet$  -- Only the new link can delegate a draft. Retries of existing links
  -- have already returned, including those originally made by a restore.
  IF is_restore IS FALSE AND EXISTS (
    SELECT FROM public.native_guest_drafts d
    WHERE d.owner_id=source_id AND d.state='succeeded' AND (
      EXISTS (SELECT FROM public.native_guest_drafts m WHERE m.owner_id=dest_id AND m.request_id=d.request_id)
      OR EXISTS (SELECT FROM public.native_store_links l WHERE l.destination=dest_id AND l.linked_draft=d.request_id))
  ) THEN RAISE EXCEPTION 'account_mismatch' USING ERRCODE='PT409'; END IF;
$wallet$;
  insert_marker text:='  INSERT INTO public.native_store_links(guest,destination) VALUES(source_id,dest_id);';
  insert_patch text:=$insert$
  -- The primary draft is moved as before. A subsequent one stays on the
  -- guest row so both its receipt and the member's first result survive.
  IF is_restore IS FALSE THEN
    UPDATE public.native_store_links l SET linked_draft=d.request_id
      FROM public.native_guest_drafts d
      WHERE l.guest=source_id AND d.owner_id=l.guest AND d.state='succeeded'
        AND d.started>now()-interval '24 hours';
  END IF;$insert$;
  guest_patch text:=$guest$  -- Called after the original owner lock, shared with move_native_wallet.
  -- Retired guest sessions cannot read, reserve or mutate delegated work.
  IF EXISTS (SELECT FROM public.native_store_links WHERE guest=p_owner AND linked_draft IS NOT NULL)
    THEN RETURN '{"state":"missing"}'; END IF;
  IF p_action IN ('read','start_front','finish_front') THEN
    DECLARE source_id uuid;
    BEGIN
      SELECT guest INTO source_id FROM public.native_store_links
        WHERE destination=p_owner AND linked_draft=p_request;
      IF FOUND THEN
        IF p_action='start_front' AND NOT EXISTS (
          SELECT FROM public.profiles WHERE id=p_owner AND account_status='active'
        ) THEN RETURN '{"state":"denied"}'; END IF;
        p_owner:=source_id;
        PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,552038));
      END IF;
    END;
  END IF;
$guest$;
  original_wallet text;
  original_guest text;
  wallet_body text;
  guest_body text;
BEGIN
  SELECT replace(prosrc,chr(13),'') INTO STRICT wallet_body FROM pg_proc WHERE oid=wallet AND prosecdef;
  SELECT replace(prosrc,chr(13),'') INTO STRICT guest_body FROM pg_proc WHERE oid=step AND prosecdef;
  wallet_patch:=replace(wallet_patch,chr(13),'');
  insert_patch:=replace(insert_patch,chr(13),'');
  guest_patch:=replace(guest_patch,chr(13),'');
  original_wallet:=replace(replace(wallet_body,wallet_patch,''),insert_patch,'');
  original_guest:=replace(guest_body,guest_patch,'');
  -- Fail closed on any other revision. Keep both versions' existing
  -- reservation, cost, emergency stop, source, receipt, and expiry checks.
  IF encode(sha256(convert_to(original_wallet,'UTF8')),'hex')<>
      '7e8c78214888f56e915a3f326b77eff90ff15d99ba412b397f9052714a16cc3a'
    OR encode(sha256(convert_to(original_guest,'UTF8')),'hex') NOT IN (
      'f022d3506ecc93739415ded34628ce8cd57edd11a4aa9fc3aa165f9fbbe6964c',
      '6a183d9e05aa7820fa5054a2bcb9ccc78af4ed2436583a7af3f09638a661caa7')
    OR position(wallet_marker IN original_wallet)=0 OR position(insert_marker IN original_wallet)=0
    OR position(guest_marker IN original_guest)=0 THEN
    RAISE EXCEPTION 'Unreviewed native wallet or guest draft definition';
  END IF;
  IF undo THEN
    IF wallet_body=original_wallet OR guest_body=original_guest THEN
      RAISE EXCEPTION 'Linked fronts not installed';
    END IF;
    IF EXISTS (SELECT FROM public.native_store_links l JOIN public.native_guest_drafts d
      ON d.owner_id=l.guest AND d.request_id=l.linked_draft WHERE d.started>now()-interval '24 hours') THEN
      RAISE EXCEPTION 'Wait for linked draft recovery windows to expire';
    END IF;
    ALTER TABLE public.native_store_links DROP COLUMN linked_draft;
  ELSE
    ALTER TABLE public.native_store_links ADD COLUMN linked_draft uuid;
    CREATE UNIQUE INDEX native_linked_front ON public.native_store_links(destination,linked_draft)
      WHERE linked_draft IS NOT NULL;
    original_wallet:=replace(replace(original_wallet,wallet_marker,wallet_patch||wallet_marker),
      insert_marker,insert_marker||insert_patch);
    original_guest:=replace(original_guest,guest_marker,guest_patch||guest_marker);
  END IF;
  -- CREATE OR REPLACE preserves the original function identities and grants.
  EXECUTE replace(replace(pg_get_functiondef(wallet),chr(13),''),wallet_body,original_wallet);
  EXECUTE replace(replace(pg_get_functiondef(step),chr(13),''),guest_body,original_guest);
END $migration$;
COMMIT;
