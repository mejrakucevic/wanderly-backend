-- Database rules against contradictory data, as a safety net behind the API's own checks.
--
-- Until now nothing in the database stopped a trip that ends before it starts, a negative or
-- absurd budget, a blank title, or a currency that isn't three capital letters. The API refuses
-- these, but the database is the last line: a bug or another client must not be able to save them.
--
-- Every rule is added NOT VALID: it applies to every new or changed row, but existing rows are not
-- checked, so this can't fail on old data. To see whether any old row breaks a rule, run the query
-- at the end of the file; when it returns nothing you may also run
--   alter table public.trips validate constraint trips_dates_check;  (and so on)
--
-- Run once in the Supabase SQL Editor (as the postgres role). Safe to run again.

do $$
declare
  rule record;
begin
  for rule in
    select * from (values
      ('trips', 'trips_dates_check', 'end_date >= start_date'),
      ('trips', 'trips_budget_check', 'budget >= 0 and budget <= 100000000'),
      ('trips', 'trips_title_check', 'char_length(btrim(title)) between 1 and 150'),
      ('trips', 'trips_destination_check', 'char_length(btrim(destination)) between 1 and 200'),
      ('trips', 'trips_currency_check', 'currency ~ ''^[A-Z]{3}$'''),
      ('trip_activities', 'trip_activities_title_check', 'char_length(btrim(title)) between 1 and 150'),
      ('diary_entries', 'diary_entries_title_check', 'char_length(btrim(title)) between 1 and 150'),
      ('expenses', 'expenses_title_check', 'char_length(btrim(title)) between 1 and 150')
    ) as rules(tbl, name, expression)
  loop
    if not exists (select 1 from pg_constraint where conname = rule.name and conrelid = format('public.%I', rule.tbl)::regclass) then
      execute format('alter table public.%I add constraint %I check (%s) not valid', rule.tbl, rule.name, rule.expression);
    end if;
  end loop;
end $$;

-- Old rows that break a rule (empty result = all fine):
-- select 'trip' as kind, id from public.trips
--   where end_date < start_date or budget < 0 or budget > 100000000 or btrim(title) = '' or btrim(destination) = '' or currency !~ '^[A-Z]{3}$'
-- union all select 'plan item', id from public.trip_activities where btrim(title) = ''
-- union all select 'diary entry', id from public.diary_entries where btrim(title) = ''
-- union all select 'expense', id from public.expenses where btrim(title) = '';
