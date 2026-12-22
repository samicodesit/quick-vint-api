-- A single, manually opened window for the extension guest pilot.
-- No seed row. Applying this migration alone admits no guest requests.
create table public.guest_pilot_slots (
  singleton boolean primary key default true check (singleton),
  opened_at timestamptz not null default now(),
  enabled_until timestamptz not null default (now() + interval '30 minutes'),
  ip_key text check (ip_key ~ '^[0-9a-f]{64}$'),
  sessions text[] not null default '{}' check (cardinality(sessions) <= 3),
  receipt uuid unique,
  started_at timestamptz,
  state text not null default 'open' check (state in ('open','pending','complete','failed')),
  check (enabled_until <= opened_at + interval '30 minutes')
);
alter table public.guest_pilot_slots enable row level security;
revoke all on public.guest_pilot_slots from public, anon, authenticated, service_role;
grant select, update on public.guest_pilot_slots to service_role;

create function public.guest_pilot_step(
  p_action text, p_ip text, p_receipt uuid default null, p_session_key text default null
) returns text language plpgsql security invoker set search_path = '' as $$
declare
  slot public.guest_pilot_slots%rowtype;
begin
  if p_ip is null or p_ip !~ '^[0-9a-f]{64}$' then return 'unavailable'; end if;
  select * into slot from public.guest_pilot_slots where singleton for update;
  if not found or (slot.ip_key is not null and slot.ip_key <> p_ip) then
    return 'unavailable';
  end if;
  if p_action in ('complete','fail') then
    if slot.state <> 'pending' or p_receipt is distinct from slot.receipt
      or slot.started_at < now() - interval '3 minutes' then return 'unavailable'; end if;
    update public.guest_pilot_slots set state = case when p_action='complete' then 'complete' else 'failed' end where singleton;
    return 'recorded';
  end if;
  if slot.enabled_until <= now() then return 'unavailable'; end if;
  if slot.state = 'complete' then return 'used'; end if;
  if slot.state <> 'open' then return 'limited'; end if;
  if exists (select from public.system_settings where key='emergency_brake' and value='true')
     or coalesce((select estimated_cost from public.daily_stats where date=current_date::text),0)
       + public.listing_photo_daily_cost() + 0.20 > 100 then return 'unavailable'; end if;
  if p_action = 'phone' and p_session_key ~ '^[0-9a-f]{64}$' then
    if p_session_key = any(slot.sessions) then return 'duplicate'; end if;
    if cardinality(slot.sessions) >= 3 then return 'limited'; end if;
    update public.guest_pilot_slots set sessions=array_append(sessions,p_session_key),ip_key=p_ip where singleton;
    return 'reserved';
  end if;
  if p_action = 'reserve' and p_receipt is not null then
    update public.guest_pilot_slots set ip_key=p_ip, receipt=p_receipt, state='pending', started_at=now() where singleton;
    return 'reserved';
  end if;
  return 'unavailable';
end;
$$;
revoke all on function public.guest_pilot_step(text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.guest_pilot_step(text,text,uuid,text) to service_role;
