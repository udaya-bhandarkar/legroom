-- A copy of Headroom's supabase/migrations/20261230000000_ledger.sql, for tests only. Do not run it on Supabase.
-- Ledger: one row per thing the user owns (setting, category, transaction, bill, goal, saving).
-- Devices read their own rows directly and write only through push(), which numbers every change
-- so a device can ask for "everything after revision N".

create sequence public.records_rev;

-- Rejects malformed data whatever client sent it.
create function public.valid_record(kind text, d jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  day constant text := '^\d{4}-\d\d-\d\d$';
  money boolean;
begin
  if jsonb_typeof(d) <> 'object' or length(d::text) > 4000 then return false; end if;
  money := coalesce(jsonb_typeof(d->'amount') = 'number' and d->>'amount' ~ '^\d{1,13}$' and d->>'amount' !~ '^0+$', false);
  return coalesce(case kind
    when 'settings' then d->>'currency' ~ '^[A-Z]{3}$' and d->>'start' ~ day and jsonb_typeof(d->'opening') = 'number'
    when 'cat'  then length(d->>'name') between 1 and 80 and d->>'kind' in ('expense', 'income') and jsonb_typeof(d->'limits') = 'array' and jsonb_array_length(d->'limits') = 12
    when 'tx'   then money and d->>'date' ~ day and d->>'cat' <> '' and length(d->>'note') <= 300
    when 'rec'  then money and length(d->>'name') between 1 and 120 and d->>'cat' <> '' and d->>'start' ~ day and d->>'through' ~ day
                     and d->>'freq' in ('weekly', 'fortnightly', 'fourweekly', 'monthly', 'quarterly', 'yearly')
    when 'goal' then length(d->>'name') between 1 and 120 and d->>'target' ~ '^\d{1,13}$' and d->>'initial' ~ '^\d{1,13}$' and d->>'start' ~ day and d->>'due' ~ day
    when 'save' then money and d->>'goal' <> '' and d->>'date' ~ day
    else false end, false);
end $$;

create table public.records (
  user_id    uuid not null references auth.users (id) on delete cascade,
  kind       text not null,
  id         text not null check (length(id) between 1 and 100),
  data       jsonb not null,
  deleted    boolean not null default false,
  rev        bigint not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, kind, id),
  constraint records_valid check (deleted or public.valid_record(kind, data))
);
create index records_pull on public.records (user_id, rev);

-- Access: a signed-in person can read their own rows. Nobody can write to the table directly.
alter table public.records enable row level security;
revoke all on public.records from public, anon, authenticated;
revoke all on sequence public.records_rev from public, anon, authenticated;
grant select on public.records to authenticated;
create policy "read own records" on public.records for select to authenticated using (user_id = (select auth.uid()));

-- Saves a batch of changes: [{kind, id, data, deleted, base}]. base is the revision the device last saw, or
-- null for something it believes is new. Returns each row as the server now has it.
create function public.push(changes jsonb)
returns table (kind text, id text, data jsonb, deleted boolean, rev bigint)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  me uuid := auth.uid();
  c jsonb; cur public.records; d jsonb; gone boolean;
begin
  if me is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  if jsonb_typeof(changes) is distinct from 'array' or jsonb_array_length(changes) > 500 then
    raise exception 'Send between 0 and 500 changes' using errcode = '22023';
  end if;
  -- One push at a time per person, so revisions become visible in order and no device skips one.
  perform pg_advisory_xact_lock(hashtextextended(me::text, 0));

  for c in select value from jsonb_array_elements(changes) loop
    gone := coalesce((c->>'deleted')::boolean, false);
    d := case when gone then '{}'::jsonb else c->'data' end;
    select r.* into cur from public.records r where r.user_id = me and r.kind = c->>'kind' and r.id = c->>'id' for update;
    if found then
      -- Two devices made the same thing (such as the same rent payment): the first one stands.
      if c->>'base' is not null and (cur.data <> d or cur.deleted <> gone) then
        -- A bill's "recorded up to" date only moves forward, or old payments would be recorded again.
        if cur.kind = 'rec' and not gone and not cur.deleted then
          d := jsonb_set(d, '{through}', to_jsonb(greatest(cur.data->>'through', d->>'through')));
        end if;
        update public.records r set data = d, deleted = gone, rev = nextval('public.records_rev'), updated_at = now()
          where r.user_id = me and r.kind = cur.kind and r.id = cur.id;
      end if;
    else
      insert into public.records (user_id, kind, id, data, deleted, rev)
        values (me, c->>'kind', c->>'id', d, gone, nextval('public.records_rev'));
    end if;
    return query select r.kind, r.id, r.data, r.deleted, r.rev from public.records r
      where r.user_id = me and r.kind = c->>'kind' and r.id = c->>'id';
  end loop;

  if (select count(*) from public.records r where r.user_id = me) > 50000 then
    raise exception 'This ledger is full' using errcode = '54000';
  end if;
end $$;

-- Deletes the signed-in person's account; their rows go with it.
create function public.delete_account() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  delete from auth.users where id = auth.uid();
end $$;

revoke all on function public.push(jsonb), public.delete_account(), public.valid_record(text, jsonb) from public, anon, authenticated;
grant execute on function public.push(jsonb), public.delete_account() to authenticated;

-- Tells a person's other devices that something changed. Row level security applies here too.
alter publication supabase_realtime add table public.records;
