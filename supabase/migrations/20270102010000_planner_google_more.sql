-- More than one Google account. The first keeps the Legroom calendar, in planner_google. The rest are only read, and are kept here.
alter table public.planner_google add column email text not null default ''; -- which Google account it is
create table public.planner_google_more (
  id      uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  email   text not null check (length(email) between 1 and 320),
  refresh text not null, -- Google's key for this account
  unique (user_id, email)
);
alter table public.planner_google_more enable row level security; -- and no policies, so nobody can read it directly
revoke all on public.planner_google_more from public, anon, authenticated;
grant select, insert, update, delete on public.planner_google_more to service_role;
