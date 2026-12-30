-- Google calendars. The private link is kept here and can be added or removed, but never read back by a device.
create extension if not exists http with schema extensions;

create table public.planner_calendars (
  user_id uuid not null references auth.users (id) on delete cascade,
  id      text not null check (length(id) between 1 and 100),
  link    text not null,
  primary key (user_id, id)
);
alter table public.planner_calendars enable row level security; -- and no policy, so nobody can read it directly
revoke all on public.planner_calendars from public, anon, authenticated;

create function public.planner_add_calendar(id text, link text) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  -- Only Google's own calendar files, so this can't be used to fetch anything else.
  if link is null or link !~ '^https://calendar\.google\.com/calendar/ical/[A-Za-z0-9._%+@-]+/(private-[A-Za-z0-9]+|public)/basic\.ics$' then
    raise exception 'Not a Google calendar link' using errcode = '22023';
  end if;
  if (select count(*) from public.planner_calendars c where c.user_id = me) >= 10 then raise exception 'Too many calendars' using errcode = '54000'; end if;
  insert into public.planner_calendars values (me, planner_add_calendar.id, planner_add_calendar.link);
end $$;

create function public.planner_remove_calendar(id text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  delete from public.planner_calendars c where c.user_id = auth.uid() and c.id = planner_remove_calendar.id;
end $$;

-- The calendar file as Google has it now.
create function public.planner_calendar(id text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  url text;
  code integer;
  body text;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  select c.link into url from public.planner_calendars c where c.user_id = auth.uid() and c.id = planner_calendar.id;
  if url is null then return null; end if;
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '7000');
  select r.status, r.content into code, body from extensions.http_get(url) r;
  if code <> 200 or body not like 'BEGIN:VCALENDAR%' then raise exception 'Google did not return the calendar' using errcode = '22000'; end if;
  return body;
end $$;

revoke all on function public.planner_add_calendar(text, text), public.planner_remove_calendar(text), public.planner_calendar(text) from public, anon, authenticated;
grant execute on function public.planner_add_calendar(text, text), public.planner_remove_calendar(text), public.planner_calendar(text) to authenticated;
