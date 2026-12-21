-- ==========================================================================
-- عهدة — migration 003: roles on an advance, and approval on a purchase
-- Run once in the SQL editor after 002.
-- ==========================================================================

-- Who holds the advance and who reviews it. Free text so a name is enough
-- when the other person has no account yet.
alter table public.advances add column if not exists holder text not null default '';
alter table public.advances add column if not exists approver text not null default '';

-- A purchase can be waiting for approval, approved, or rejected. Null means
-- nobody has looked at it yet.
alter table public.purchases add column if not exists approved_at timestamptz;
alter table public.purchases add column if not exists approved_by text;
alter table public.purchases add column if not exists approval_note text;
alter table public.purchases add column if not exists approval_state text;
