-- ==========================================================================
-- عهدة — migration 002: receipt photos, who closed an advance, and top-ups
-- Run once in the SQL editor after schema.sql.
-- ==========================================================================

-- A receipt photo, already shrunk on the phone before it is stored.
alter table public.purchases add column if not exists photo text;

-- Who closed the advance, kept with the moment it was closed.
alter table public.advances add column if not exists closed_by text;

-- Money added to an advance after it was opened. The advance total is the
-- original amount plus these rows, never a stored number.
create table if not exists public.topups (
  id          uuid primary key,
  owner_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  advance_id  uuid not null references public.advances(id) on delete cascade,
  amount      numeric(12,2) not null check (amount > 0),
  note        text not null default '',
  created_at  timestamptz not null,
  deleted_at  timestamptz,
  updated_at  timestamptz not null default now(),
  client_id   text not null default ''
);

create index if not exists topups_advance_idx on public.topups (advance_id);
create index if not exists topups_owner_updated_idx on public.topups (owner_id, updated_at desc);

drop trigger if exists topups_touch on public.topups;
create trigger topups_touch before insert or update on public.topups
  for each row execute function public.set_updated_at();

alter table public.topups enable row level security;

drop policy if exists topups_select on public.topups;
create policy topups_select on public.topups for select using (owner_id = auth.uid());
drop policy if exists topups_insert on public.topups;
create policy topups_insert on public.topups for insert with check (owner_id = auth.uid());
drop policy if exists topups_update on public.topups;
create policy topups_update on public.topups for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists topups_delete on public.topups;
create policy topups_delete on public.topups for delete using (owner_id = auth.uid());

grant select, insert, update, delete on public.topups to authenticated;
revoke all on public.topups from anon;
