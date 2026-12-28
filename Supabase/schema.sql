-- NoxBudget (NoxFlow-app) — Stage 3 Supabase Schema & Strict RLS
-- Run this script in: Supabase Dashboard -> SQL Editor -> New query -> Run.
-- Safe to re-run (idempotent). Never exposes service_role to the client.

-- 1. Optional budget metadata table (prepared for Stage 4 shared workspaces)
create table if not exists public.nox_budgets (
  id text not null,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null default '',
  updated_at bigint not null default 0,
  server_updated_at timestamptz not null default clock_timestamp(),
  updated_by text not null default 'local',
  deleted_at bigint,
  schema_version integer not null default 1,
  primary key (user_id, id)
);

-- 2. Main flat entities table (periods, earners, extras, items, purchases, pinnedMonthly)
create table if not exists public.nox_entities (
  id uuid not null default gen_random_uuid() unique,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  budget_id text not null default 'default',
  entity_type text not null check (entity_type in ('period', 'earner', 'extra', 'item', 'purchase', 'pinnedMonthly')),
  entity_id text not null,
  period_id text not null default '',
  item_id text not null default '',
  pin_id text not null default '',
  debt_id text not null default '',
  payload jsonb,
  updated_at bigint not null default 0,
  server_updated_at timestamptz not null default clock_timestamp(),
  updated_by text not null default 'local',
  deleted_at bigint,
  schema_version integer not null default 1,
  primary key (user_id, budget_id, entity_type, entity_id),
  constraint nox_entities_deleted_payload_chk check (deleted_at is null or payload is null)
);

-- Indexes for fast incremental cursor pulls and budget/parent lookups
create index if not exists idx_nox_entities_pull_cursor
  on public.nox_entities (user_id, budget_id, server_updated_at asc, id asc);

create index if not exists idx_nox_entities_budget_type
  on public.nox_entities (user_id, budget_id, entity_type);

create index if not exists idx_nox_entities_period
  on public.nox_entities (user_id, budget_id, period_id)
  where period_id <> '';

-- 3. Trigger: enforce ownership & authoritative server_updated_at on INSERT
create or replace function public.nox_entities_before_insert()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if auth.uid() is not null then
    new.user_id := auth.uid();
  end if;
  new.server_updated_at := clock_timestamp();
  if new.deleted_at is not null then
    new.payload := null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_nox_entities_before_insert on public.nox_entities;
create trigger trg_nox_entities_before_insert
  before insert on public.nox_entities
  for each row
  execute function public.nox_entities_before_insert();

-- 4. Trigger: server-side Last-Write-Wins guard matching sync-engine.js rules
--    Prevents a stale offline device from overwriting a newer record.
create or replace function public.nox_entities_lww_before_update()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  eff_new bigint;
  eff_old bigint;
  new_is_del boolean;
  old_is_del boolean;
begin
  if auth.uid() is not null and old.user_id <> auth.uid() then
    raise exception 'Permission denied';
  end if;

  eff_new := greatest(coalesce(new.deleted_at, 0), coalesce(new.updated_at, 0));
  eff_old := greatest(coalesce(old.deleted_at, 0), coalesce(old.updated_at, 0));
  new_is_del := new.deleted_at is not null;
  old_is_del := old.deleted_at is not null;

  -- Reject stale write silently (keep existing newer row intact)
  if eff_new < eff_old then
    return null;
  end if;

  -- Tie-break: tombstone beats active record; otherwise higher updated_by wins
  if eff_new = eff_old then
    if not new_is_del and old_is_del then
      return null;
    end if;
    if new_is_del = old_is_del and coalesce(new.updated_by, '') < coalesce(old.updated_by, '') then
      return null;
    end if;
  end if;

  -- Force ownership immutability & authoritative server cursor timestamp
  new.id := old.id;
  new.user_id := old.user_id;
  new.server_updated_at := clock_timestamp();
  if new.deleted_at is not null then
    new.payload := null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_nox_entities_lww_before_update on public.nox_entities;
create trigger trg_nox_entities_lww_before_update
  before update on public.nox_entities
  for each row
  execute function public.nox_entities_lww_before_update();

-- Same ownership & server_updated_at guard for nox_budgets
create or replace function public.nox_budgets_stamp()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if tg_op = 'INSERT' and auth.uid() is not null then
    new.user_id := auth.uid();
  elsif tg_op = 'UPDATE' then
    new.user_id := old.user_id;
  end if;
  new.server_updated_at := clock_timestamp();
  return new;
end;
$$;

drop trigger if exists trg_nox_budgets_stamp on public.nox_budgets;
create trigger trg_nox_budgets_stamp
  before insert or update on public.nox_budgets
  for each row
  execute function public.nox_budgets_stamp();

-- 5. Strict Row Level Security (RLS) — each user can ONLY access their own rows
alter table public.nox_budgets enable row level security;
alter table public.nox_budgets force row level security;

alter table public.nox_entities enable row level security;
alter table public.nox_entities force row level security;

-- Revoke anonymous / public access explicitly
revoke all on public.nox_budgets from anon, public;
revoke all on public.nox_entities from anon, public;
grant select, insert, update, delete on public.nox_budgets to authenticated;
grant select, insert, update, delete on public.nox_entities to authenticated;

-- Policies for public.nox_budgets
drop policy if exists "nox_budgets_select_own" on public.nox_budgets;
create policy "nox_budgets_select_own"
  on public.nox_budgets for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "nox_budgets_insert_own" on public.nox_budgets;
create policy "nox_budgets_insert_own"
  on public.nox_budgets for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "nox_budgets_update_own" on public.nox_budgets;
create policy "nox_budgets_update_own"
  on public.nox_budgets for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "nox_budgets_delete_own" on public.nox_budgets;
create policy "nox_budgets_delete_own"
  on public.nox_budgets for delete
  to authenticated
  using (auth.uid() = user_id);

-- Policies for public.nox_entities
drop policy if exists "nox_entities_select_own" on public.nox_entities;
create policy "nox_entities_select_own"
  on public.nox_entities for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "nox_entities_insert_own" on public.nox_entities;
create policy "nox_entities_insert_own"
  on public.nox_entities for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "nox_entities_update_own" on public.nox_entities;
create policy "nox_entities_update_own"
  on public.nox_entities for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "nox_entities_delete_own" on public.nox_entities;
create policy "nox_entities_delete_own"
  on public.nox_entities for delete
  to authenticated
  using (auth.uid() = user_id);
