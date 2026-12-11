-- Diary photos in trip folders.
--
-- Since 20261210_trip_photos.sql, diary photos are stored at "<trip id>/<user id>/<file>" in the
-- trip-photos bucket. The hosted table still had its original rule (diary_photos_check) that every
-- path starts with "<user id>/", so adding a photo to an entry failed with "The record does not
-- satisfy the database rules". The new rule accepts both: old "<user id>/..." paths, and
-- "<trip id>/<user id>/<file>" where the user folder is the photo's own user. Storage policies and
-- the API already check that the trip is the entry's trip and that you are in it.
--
-- Run once in the Supabase SQL Editor (as the postgres role). Safe to run again.

alter table public.diary_photos drop constraint if exists diary_photos_check;
alter table public.diary_photos drop constraint if exists diary_photos_storage_path_check;
alter table public.diary_photos add constraint diary_photos_storage_path_check check (
  storage_path like user_id::text || '/%'
  or storage_path ~ ('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/' || user_id::text || '/[^/]+$')
);
