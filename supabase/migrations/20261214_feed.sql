-- The Wanderly feed, people search and public profiles (ported from the Wanderly website).
--
-- Posting is on purpose: a diary entry appears in the feed only when its author posts it
-- (posted_at), and only while it is public. Entries that were already public (for share links) are
-- not posted by this migration. People can be found and opened only once they have posted.
-- Everything that crosses users goes through the SECURITY DEFINER functions below, which return
-- only the listed fields: never emails, trips (IDs, titles, destinations) or other entries.
--
-- Needs 20261211_share_links.sql (visibility "public") and 20261213_places.sql (place).
-- Run once in the Supabase SQL Editor (as the postgres role). Safe to run again.

-- 1. Posting -------------------------------------------------------------------------------------

alter table public.diary_entries add column if not exists posted_at timestamptz;
comment on column public.diary_entries.posted_at is 'When the author posted this public entry to the Wanderly feed; null: not in the feed.';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'diary_entries_posted_public_check') then
    alter table public.diary_entries
      add constraint diary_entries_posted_public_check check (posted_at is null or visibility = 'public');
  end if;
end $$;

-- Making an entry less than public takes it out of the feed, whoever changes it and however.
create or replace function public.unpost_non_public_entry()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.visibility <> 'public' then
    new.posted_at := null;
  end if;
  return new;
end;
$$;
drop trigger if exists diary_entries_unpost on public.diary_entries;
create trigger diary_entries_unpost before insert or update on public.diary_entries
  for each row execute function public.unpost_non_public_entry();

create index if not exists diary_entries_feed_idx on public.diary_entries (posted_at desc, id desc) where posted_at is not null;

-- Usernames are unique, ignoring case. If this fails, two profiles already share a username:
-- rename one of them and run the migration again.
create unique index if not exists profiles_username_unique on public.profiles (lower(username)) where username is not null;

-- 2. Reading across users ------------------------------------------------------------------------

-- Posts, newest first: the feed, or one person's posts with p_author. Signed-in users only.
create or replace function public.feed_posts(p_limit integer, p_before timestamptz, p_author uuid)
returns table (
  id uuid, title text, content text, entry_date date, place jsonb, posted_at timestamptz, mine boolean,
  author_id uuid, author_full_name text, author_username text, author_avatar_path text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in to see the feed.' using errcode = '42501';
  end if;
  return query
    select e.id, e.title, e.content, e.entry_date,
      case when e.place is null then null else jsonb_build_object(
        'name', e.place ->> 'name', 'address', e.place ->> 'address',
        'lat', (e.place ->> 'lat')::numeric, 'lng', (e.place ->> 'lng')::numeric, 'country_code', e.place ->> 'country_code'
      ) end,
      e.posted_at, e.user_id = (select auth.uid()),
      e.user_id, p.full_name, p.username, p.avatar_path
    from public.diary_entries e
    left join public.profiles p on p.id = e.user_id
    where e.posted_at is not null and e.visibility = 'public'
      and (p_before is null or e.posted_at < p_before)
      and (p_author is null or e.user_id = p_author)
    order by e.posted_at desc, e.id desc
    limit least(greatest(coalesce(p_limit, 20), 1), 50);
end;
$$;

-- Photos of posted entries only (storage paths, which the API turns into signed links).
create or replace function public.feed_photos(p_entry_ids uuid[])
returns table (id uuid, entry_id uuid, storage_path text)
language sql
stable
security definer
set search_path = ''
as $$
  select ph.id, ph.entry_id, ph.storage_path
  from public.diary_photos ph
  join public.diary_entries e on e.id = ph.entry_id
  where ph.entry_id = any(p_entry_ids) and e.posted_at is not null and e.visibility = 'public'
    and (select auth.uid()) is not null
  order by ph.sort_order, ph.created_at, ph.id;
$$;

-- People who have posted, matching the text in their name or username (plain text, not a pattern).
create or replace function public.search_people(p_query text)
returns table (id uuid, full_name text, username text, avatar_path text, posts bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.full_name, p.username, p.avatar_path, count(e.id)
  from public.profiles p
  join public.diary_entries e on e.user_id = p.id and e.posted_at is not null and e.visibility = 'public'
  where (select auth.uid()) is not null
    and char_length(p_query) >= 2
    and (strpos(lower(coalesce(p.full_name, '')), lower(p_query)) > 0 or strpos(lower(coalesce(p.username, '')), lower(p_query)) > 0)
  group by p.id
  order by p.full_name nulls last, p.username nulls last
  limit 20;
$$;

-- A person's public profile: only once they have posted, or when it is me. No row otherwise.
create or replace function public.public_person(p_id uuid)
returns table (id uuid, full_name text, username text, avatar_path text, bio text, posts bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select p_id, p.full_name, p.username, p.avatar_path, p.bio,
    (select count(*) from public.diary_entries e where e.user_id = p_id and e.posted_at is not null and e.visibility = 'public')
  from (select p_id) me
  left join public.profiles p on p.id = p_id
  where (select auth.uid()) is not null
    and (p_id = (select auth.uid()) or exists (
      select 1 from public.diary_entries e where e.user_id = p_id and e.posted_at is not null and e.visibility = 'public'
    ));
$$;

revoke execute on function public.feed_posts(integer, timestamptz, uuid), public.feed_photos(uuid[]),
  public.search_people(text), public.public_person(uuid) from public, anon;
grant execute on function public.feed_posts(integer, timestamptz, uuid), public.feed_photos(uuid[]),
  public.search_people(text), public.public_person(uuid) to authenticated;

-- 3. Photos for the feed -------------------------------------------------------------------------
-- Signed-in users may load the profile photo of someone who has posted, and photos of posted
-- entries. Nothing else changes in the private buckets.

create or replace function public.is_feed_author(p_user text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.diary_entries e
    where e.user_id::text = p_user and e.posted_at is not null and e.visibility = 'public'
  );
$$;

create or replace function public.is_posted_photo(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.diary_photos ph
    join public.diary_entries e on e.id = ph.entry_id
    where ph.storage_path = p_name and e.posted_at is not null and e.visibility = 'public'
  );
$$;
revoke execute on function public.is_feed_author(text), public.is_posted_photo(text) from public, anon;
grant execute on function public.is_feed_author(text), public.is_posted_photo(text) to authenticated;

drop policy if exists "feed author avatars read" on storage.objects;
create policy "feed author avatars read" on storage.objects for select to authenticated
  using (bucket_id = 'avatars' and public.is_feed_author((storage.foldername(name))[1]));
drop policy if exists "posted entry photos read" on storage.objects;
create policy "posted entry photos read" on storage.objects for select to authenticated
  using (bucket_id = 'trip-photos' and public.is_posted_photo(name));
