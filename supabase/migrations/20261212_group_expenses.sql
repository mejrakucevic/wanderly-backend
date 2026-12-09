-- Group spending and currencies (ported from the Wanderly website).
--
-- An expense can be in any currency and split between people in the trip. Its rate to the trip
-- currency is frozen when it is saved (fx_*), and amount_in_base is the total in the trip currency.
-- shares holds each person's part: [{ user_id, amount, amount_in_base, percent }]. Rows from before
-- this migration have no currency, payer or shares: they count fully for whoever entered them.
-- A settlement ("Ana paid Marko back") is an expense with is_settlement = true; people in the trip
-- may record payments they made or received, even as viewers.
-- exchange_rates caches rates from Frankfurter. Rows belong to the user whose request fetched them,
-- so nobody can plant a wrong rate for someone else.
--
-- Needs 20261204_trip_members.sql. Run once in the Supabase SQL Editor (as the postgres role).
-- Safe to run again.

-- 1. Expenses ------------------------------------------------------------------------------------

alter table public.expenses add column if not exists currency text;
alter table public.expenses add column if not exists paid_by uuid references auth.users (id) on delete set null;
alter table public.expenses add column if not exists split_type text not null default 'equal';
alter table public.expenses add column if not exists shares jsonb not null default '[]'::jsonb;
alter table public.expenses add column if not exists amount_in_base numeric;
alter table public.expenses add column if not exists fx_base text;
alter table public.expenses add column if not exists fx_rate numeric;
alter table public.expenses add column if not exists fx_rate_date date;
alter table public.expenses add column if not exists fx_source text;
alter table public.expenses add column if not exists is_settlement boolean not null default false;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'expenses_money_check') then
    alter table public.expenses add constraint expenses_money_check check (
      (currency is null or currency ~ '^[A-Z]{3}$')
      and (fx_base is null or fx_base ~ '^[A-Z]{3}$')
      and split_type in ('equal', 'exact', 'percent')
      and jsonb_typeof(shares) = 'array'
      and (amount_in_base is null or amount_in_base >= 0)
      and (fx_rate is null or fx_rate > 0)
      and (fx_source is null or fx_source in ('same', 'frankfurter', 'peg', 'manual'))
    );
  end if;
end $$;
comment on column public.expenses.shares is 'Each person''s part: [{ user_id, amount, amount_in_base, percent }]. Empty: all of it is the payer''s.';
comment on column public.expenses.is_settlement is 'A payment between people in the trip, not spending.';

-- Viewers may record a payment they made or received (paid_by = me, or the one share is mine).
drop policy if exists "members insert own settlements" on public.expenses;
create policy "members insert own settlements" on public.expenses for insert to authenticated
  with check (
    is_settlement
    and user_id = (select auth.uid())
    and public.has_trip_role(trip_id, 'viewer')
    and (paid_by = (select auth.uid()) or shares -> 0 ->> 'user_id' = (select auth.uid())::text)
  );

-- 2. Exchange rates ------------------------------------------------------------------------------

create table if not exists public.exchange_rates (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  base text not null check (base ~ '^[A-Z]{3}$'),
  quote text not null check (quote ~ '^[A-Z]{3}$'),
  -- The day asked for; rate_date is the day the rate is from (the last working day before it).
  date date not null,
  rate numeric not null check (rate > 0),
  rate_date date not null,
  source text not null check (source in ('frankfurter', 'peg')),
  -- Today's rate can still change: it is used for 6 hours. Past rates are final (null).
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (user_id, base, quote, date)
);
comment on table public.exchange_rates is 'Cached exchange rates (Frankfurter), per user.';

alter table public.exchange_rates enable row level security;
revoke all on public.exchange_rates from anon;
grant select, insert, update, delete on public.exchange_rates to authenticated;

drop policy if exists "own select" on public.exchange_rates;
drop policy if exists "own insert" on public.exchange_rates;
drop policy if exists "own update" on public.exchange_rates;
drop policy if exists "own delete" on public.exchange_rates;
create policy "own select" on public.exchange_rates for select to authenticated using (user_id = (select auth.uid()));
create policy "own insert" on public.exchange_rates for insert to authenticated with check (user_id = (select auth.uid()));
create policy "own update" on public.exchange_rates for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own delete" on public.exchange_rates for delete to authenticated using (user_id = (select auth.uid()));
