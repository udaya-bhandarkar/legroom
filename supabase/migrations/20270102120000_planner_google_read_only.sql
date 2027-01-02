-- Google Calendar is only read now, and nothing goes from Legroom to Google. Every connected account is kept here.
-- What the two-way sync used (planner_google, planner_google_more, planner_google_links and their functions) is left as it was, and nothing uses it.
create table public.planner_google_accounts (
  user_id uuid not null references auth.users (id) on delete cascade,
  cal     text not null default 'cal:google:' || gen_random_uuid(), -- the setting that shows it in Legroom
  email   text not null check (length(email) between 1 and 320),
  refresh text not null, -- Google's key for this account
  primary key (user_id, cal),
  unique (user_id, email)
);
alter table public.planner_google_accounts enable row level security; -- and no policies, so nobody can read it directly
revoke all on public.planner_google_accounts from public, anon, authenticated;
grant select, insert, update, delete on public.planner_google_accounts to service_role;
insert into public.planner_google_accounts (user_id, cal, email, refresh)
  select user_id, 'cal:google', email, refresh from public.planner_google where refresh is not null and email <> ''
  union all select user_id, 'cal:google:' || id, email, refresh from public.planner_google_more;
-- The sync no longer runs every five minutes.
do $$ begin perform cron.unschedule(jobid) from cron.job where jobname = 'planner-google'; end $$;
