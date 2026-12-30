-- Planner: its own table and functions beside Headroom's. Nothing of Headroom's is changed.
-- One row per thing (task, habit, tick, ...). Devices read their own rows and write only through planner_push().

create sequence public.planner_rev;

create table public.planner_items (
  user_id uuid not null references auth.users (id) on delete cascade,
  id      text not null check (length(id) between 1 and 100),
  kind    text not null check (kind in ('task', 'habit', 'tick', 'goal', 'step', 'meal', 'shop', 'topic', 'settings')),
  data    jsonb not null check (jsonb_typeof(data) = 'object' and length(data::text) <= 8000),
  deleted boolean not null default false,
  at      bigint not null, -- when it was last changed, in milliseconds, by the device that changed it
  rev     bigint not null,
  primary key (user_id, id)
);
create index planner_items_pull on public.planner_items (user_id, rev);

alter table public.planner_items enable row level security;
revoke all on public.planner_items from public, anon, authenticated;
revoke all on sequence public.planner_rev from public, anon, authenticated;
grant select on public.planner_items to authenticated;
create policy "read own planner items" on public.planner_items for select to authenticated using (user_id = (select auth.uid()));

-- Saves changes: [{id, kind, data, deleted, at}]. The newest change to a thing wins. Returns each row as it now stands.
create function public.planner_push(changes jsonb)
returns table (id text, kind text, data jsonb, deleted boolean, at bigint, rev bigint)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  me uuid := auth.uid();
  c jsonb;
  clock bigint := (extract(epoch from now()) * 1000)::bigint;
begin
  if me is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  if jsonb_typeof(changes) is distinct from 'array' or jsonb_array_length(changes) > 500 then
    raise exception 'Send between 0 and 500 changes' using errcode = '22023';
  end if;
  -- One push at a time per person, so revisions become visible in order and no device skips one.
  perform pg_advisory_xact_lock(hashtextextended('planner:' || me::text, 0));

  for c in select value from jsonb_array_elements(changes) loop
    insert into public.planner_items as p (user_id, id, kind, data, deleted, at, rev)
      -- A device whose clock runs fast must not win every later argument.
      values (me, c->>'id', c->>'kind', c->'data', coalesce((c->>'deleted')::boolean, false), least((c->>'at')::bigint, clock), nextval('public.planner_rev'))
      on conflict (user_id, id) do update
        set kind = excluded.kind, data = excluded.data, deleted = excluded.deleted, at = excluded.at, rev = excluded.rev
        where excluded.at >= p.at; -- on a tie, the later arrival wins
    return query select p.id, p.kind, p.data, p.deleted, p.at, p.rev from public.planner_items p where p.user_id = me and p.id = c->>'id';
  end loop;

  if (select count(*) from public.planner_items p where p.user_id = me) > 50000 then
    raise exception 'This planner is full' using errcode = '54000';
  end if;
end $$;

revoke all on function public.planner_push(jsonb) from public, anon, authenticated;
grant execute on function public.planner_push(jsonb) to authenticated;

-- Tells a person's other devices that something changed. Row level security applies here too.
alter publication supabase_realtime add table public.planner_items;
