-- Google Calendar, both ways. The "gcal" function does the work; this is what it needs to remember.
-- No device can read any of it: Google's key to the person's calendar stays on the server.
create table public.planner_google (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  refresh  text,        -- Google's key for this person. Empty once disconnected.
  calendar text,        -- the "Legroom" calendar made in their account. Kept, so connecting again finds it.
  synced   timestamptz, -- when a sync last finished
  tried    timestamptz, -- when one last started
  busy     timestamptz, -- one at a time: nobody else starts before this
  trouble  text check (trouble in ('signin', 'calendar', 'setup', 'other'))
);
-- Which event goes with which thing, and how each looked when they last agreed. That tells which side has changed since.
create table public.planner_google_links (
  user_id uuid not null references auth.users (id) on delete cascade,
  item    text not null check (length(item) between 1 and 100),
  event   text not null,
  mine    jsonb not null,
  theirs  jsonb not null,
  primary key (user_id, item),
  unique (user_id, event)
);
alter table public.planner_google enable row level security; -- and no policies, so nobody can read these directly
alter table public.planner_google_links enable row level security;
revoke all on public.planner_google, public.planner_google_links from public, anon, authenticated;
grant select, insert, update, delete on public.planner_google, public.planner_google_links to service_role;
grant select on public.planner_items to service_role;

-- For the function only: takes the next sync to do. With nobody named, everyone whose turn it is.
create function public.planner_google_claim(who uuid default null) returns table (user_id uuid, refresh text, calendar text)
language sql security definer set search_path = '' as $$
  update public.planner_google g set busy = now() + interval '3 minutes', tried = now()
  where g.refresh is not null and g.calendar is not null and (g.busy is null or g.busy < now())
    and case when who is null then g.trouble is distinct from 'signin' and (g.tried is null or g.tried < now() - interval '4 minutes') else g.user_id = who end
  returning g.user_id, g.refresh, g.calendar
$$;

-- For the function only: saves changes that came from Google as that person, by the same rules as their own devices.
create function public.planner_google_save(who uuid, changes jsonb, list jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform set_config('request.jwt.claim.sub', who::text, true), set_config('request.jwt.claims', jsonb_build_object('sub', who)::text, true);
  perform public.planner_push(changes);
  perform public.planner_remind(list);
end $$;

-- Every five minutes, if anyone is connected.
create function public.planner_google_ring() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.planner_google g where g.refresh is not null and g.trouble is distinct from 'signin') then
    perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '20000');
    perform extensions.http_post('https://zfxzeltbqkrxjrjlnnso.supabase.co/functions/v1/gcal', '{"action":"all"}', 'application/json');
  end if;
end $$;

revoke all on function public.planner_google_claim(uuid), public.planner_google_save(uuid, jsonb, jsonb), public.planner_google_ring() from public, anon, authenticated;
grant execute on function public.planner_google_claim(uuid), public.planner_google_save(uuid, jsonb, jsonb) to service_role;

select cron.schedule('planner-google', '*/5 * * * *', 'select public.planner_google_ring()');
