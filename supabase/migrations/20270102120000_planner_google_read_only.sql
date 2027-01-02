-- Google Calendar is only read now. Nothing goes from Legroom to Google, so what the sync needed is taken away,
-- and every account is kept in one table.
do $$ begin perform cron.unschedule(jobid) from cron.job where jobname = 'planner-google'; end $$;
drop function public.planner_google_ring(), public.planner_google_claim(uuid), public.planner_google_save(uuid, jsonb, jsonb);
revoke select on public.planner_items from service_role;

alter table public.planner_google_more add column cal text; -- the setting that shows it in Legroom
update public.planner_google_more set cal = 'cal:google:' || id;
insert into public.planner_google_more (user_id, email, refresh, cal) select user_id, email, refresh, 'cal:google' from public.planner_google where refresh is not null and email <> '';
alter table public.planner_google_more drop column id, alter column cal set default 'cal:google:' || gen_random_uuid(), alter column cal set not null, add primary key (user_id, cal);
drop table public.planner_google_links, public.planner_google;
alter table public.planner_google_more rename to planner_google;
