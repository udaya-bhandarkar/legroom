-- Reminders. Devices work out what is coming up and leave the list here. Every minute the database looks for
-- anything due and, only then, calls the "remind" function, which sends it to the person's devices.
create extension if not exists pg_cron with schema pg_catalog;

create table public.planner_devices (
  endpoint text primary key,
  user_id  uuid not null references auth.users (id) on delete cascade,
  p256dh   text not null check (length(p256dh) between 80 and 100),
  auth     text not null check (length(auth) between 16 and 40),
  seen     timestamptz not null default now(),
  -- Only the browsers' own message services, so this can't be used to call anything else.
  check (length(endpoint) < 1000 and endpoint ~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+notify\.windows\.com)/')
);
create index planner_devices_user on public.planner_devices (user_id);

create table public.planner_reminders (
  user_id uuid not null references auth.users (id) on delete cascade,
  tag     text not null check (length(tag) <= 100),
  at      timestamptz not null,
  title   text not null,
  body    text not null,
  primary key (user_id, tag)
);
create index planner_reminders_at on public.planner_reminders (at);

-- What proves to the message services that a reminder is ours. The function makes it the first time it runs.
create table public.planner_push_key (one boolean primary key default true check (one), jwk jsonb not null);

alter table public.planner_devices enable row level security; -- and no policies, so nobody can read these directly
alter table public.planner_reminders enable row level security;
alter table public.planner_push_key enable row level security;
revoke all on public.planner_devices, public.planner_reminders, public.planner_push_key from public, anon, authenticated;
grant select, insert on public.planner_push_key to service_role;

create function public.planner_device(endpoint text, p256dh text, auth text) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  insert into public.planner_devices as d (endpoint, user_id, p256dh, auth) values (planner_device.endpoint, me, planner_device.p256dh, planner_device.auth)
    on conflict on constraint planner_devices_pkey do update set user_id = me, p256dh = excluded.p256dh, auth = excluded.auth, seen = now();
  -- The ten used most recently.
  delete from public.planner_devices d where d.user_id = me and d.endpoint not in (select x.endpoint from public.planner_devices x where x.user_id = me order by x.seen desc limit 10);
end $$;

create function public.planner_forget_device(endpoint text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  delete from public.planner_devices d where d.user_id = auth.uid() and d.endpoint = planner_forget_device.endpoint;
end $$;

-- Replaces everything still to come: [{tag, at, title, body}], with at in milliseconds.
create function public.planner_remind(list jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  if jsonb_array_length(list) > 300 then raise exception 'Too many reminders' using errcode = '54000'; end if;
  perform pg_advisory_xact_lock(hashtextextended('planner_remind' || me, 0));
  delete from public.planner_reminders r where r.user_id = me and r.at > now();
  insert into public.planner_reminders as r (user_id, tag, at, title, body)
    select distinct on (i->>'tag') me, i->>'tag', to_timestamp((i->>'at')::double precision / 1000), left(i->>'title', 200), left(i->>'body', 100)
    from jsonb_array_elements(list) i where to_timestamp((i->>'at')::double precision / 1000) between now() and now() + interval '60 days'
    on conflict on constraint planner_reminders_pkey do update set at = excluded.at, title = excluded.title, body = excluded.body;
end $$;

-- For the function only: takes what is due, with where to send it. Anything over an hour late is dropped.
create function public.planner_due() returns table (tag text, title text, body text, endpoint text, p256dh text, auth text)
language sql security definer set search_path = '' as $$
  with due as (delete from public.planner_reminders r where r.at <= now() returning r.*)
  select r.tag, r.title, r.body, d.endpoint, d.p256dh, d.auth from due r join public.planner_devices d on d.user_id = r.user_id where r.at > now() - interval '1 hour'
$$;
-- For the function only: a device that no longer accepts reminders.
create function public.planner_gone(endpoint text) returns void
language sql security definer set search_path = '' as $$ delete from public.planner_devices d where d.endpoint = planner_gone.endpoint $$;

-- Runs every minute.
create function public.planner_ring() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.planner_reminders r where r.at <= now()) then
    perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '20000');
    perform extensions.http_post('https://zfxzeltbqkrxjrjlnnso.supabase.co/functions/v1/remind', '{"send":true}', 'application/json');
  end if;
  if to_char(now(), 'HH24MI') = '0300' then delete from cron.job_run_details where end_time < now() - interval '1 day'; end if;
end $$;

revoke all on function public.planner_device(text, text, text), public.planner_forget_device(text), public.planner_remind(jsonb), public.planner_due(), public.planner_gone(text), public.planner_ring() from public, anon, authenticated;
grant execute on function public.planner_device(text, text, text), public.planner_forget_device(text), public.planner_remind(jsonb) to authenticated;
grant execute on function public.planner_due(), public.planner_gone(text) to service_role;

select cron.schedule('planner-reminders', '* * * * *', 'select public.planner_ring()');
