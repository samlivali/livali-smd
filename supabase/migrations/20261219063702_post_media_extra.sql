-- Multiple attachments per post.
--
-- The first attachment stays in media_data_url / media_type / media_name, so
-- everything that already reads those columns (the publisher, the 48h expiry,
-- list thumbnails) keeps working untouched. Attachments 2..N live here as
-- [{ "dataUrl": "data:...", "type": "image"|"video", "name": "..." }].
--
-- Written by admin/editor through the existing posts_update policy; clients
-- cannot change it (they only have the approve/change-request RPCs).
alter table public.posts
  add column media_extra jsonb not null default '[]'::jsonb;
