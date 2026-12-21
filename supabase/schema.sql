-- ==========================================================================
-- عهدة — schema for Supabase (single user, multiple devices)
-- Paste this whole file into the Supabase SQL editor and run it once.
-- ==========================================================================

-- Money is numeric, never float. The advance total is never stored: it is
-- always sum(purchases.price), so two devices can never fight over a counter.

create table if not exists public.advances (
  id          uuid primary key,
  owner_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  no          text not null,
  amount      numeric(12,2) not null check (amount >= 0),
  recipient   text not null default '',
  project     text not null default '',
  opened_at   timestamptz not null,
  closed_at   timestamptz,
  closed_by   text,
  holder      text not null default '',
  approver    text not null default '',
  deleted_at  timestamptz,
  updated_at  timestamptz not null default now(),
  client_id   text not null default ''
);

create table if not exists public.purchases (
  id          uuid primary key,
  owner_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  advance_id  uuid not null references public.advances(id) on delete cascade,
  name        text not null,
  price       numeric(12,2) not null check (price > 0),
  category    text not null default 'أخرى',
  created_at  timestamptz not null,
  photo       text,
  approved_at timestamptz,
  approved_by text,
  approval_note text,
  approval_state text,
  deleted_at  timestamptz,
  updated_at  timestamptz not null default now(),
  client_id   text not null default ''
);

create index if not exists advances_owner_updated_idx  on public.advances  (owner_id, updated_at desc);
create index if not exists advances_owner_opened_idx   on public.advances  (owner_id, opened_at desc);
create index if not exists purchases_owner_updated_idx on public.purchases (owner_id, updated_at desc);
create index if not exists purchases_advance_idx       on public.purchases (advance_id);

-- updated_at is set from the server clock on every write. Device clocks are
-- never trusted for merge decisions.
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists advances_touch on public.advances;
create trigger advances_touch before insert or update on public.advances
  for each row execute function public.set_updated_at();

drop trigger if exists purchases_touch on public.purchases;
create trigger purchases_touch before insert or update on public.purchases
  for each row execute function public.set_updated_at();

-- Row level security: every row belongs to the signed-in account.
alter table public.advances  enable row level security;
alter table public.purchases enable row level security;

drop policy if exists advances_select on public.advances;
create policy advances_select on public.advances for select using (owner_id = auth.uid());

drop policy if exists advances_insert on public.advances;
create policy advances_insert on public.advances for insert with check (owner_id = auth.uid());

drop policy if exists advances_update on public.advances;
create policy advances_update on public.advances for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists advances_delete on public.advances;
create policy advances_delete on public.advances for delete using (owner_id = auth.uid());

drop policy if exists purchases_select on public.purchases;
create policy purchases_select on public.purchases for select using (owner_id = auth.uid());

drop policy if exists purchases_insert on public.purchases;
create policy purchases_insert on public.purchases for insert with check (owner_id = auth.uid());

drop policy if exists purchases_update on public.purchases;
create policy purchases_update on public.purchases for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists purchases_delete on public.purchases;
create policy purchases_delete on public.purchases for delete using (owner_id = auth.uid());

-- ---------------------------------------------------------------------------
-- API access for the signed-in role. The project was created with "Grant API
-- access to new tables automatically" off, so these are explicit: the app talks
-- to PostgREST as `authenticated`, and `anon` gets nothing.
-- ---------------------------------------------------------------------------
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.advances  to authenticated;
grant select, insert, update, delete on public.purchases to authenticated;
revoke all on public.advances  from anon;
revoke all on public.purchases from anon;
