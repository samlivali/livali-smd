-- Instagram publishing support.
--
-- 1) posts.platform_results: per-platform outcome of publishing, e.g.
--    {"facebook":{"ok":true,"id":"123_456"},"instagram":{"ok":false,"error":"..."}}.
--    posts only has one statuses array and one platform_post_id, so without
--    this a post that reached Facebook but failed on Instagram couldn't be
--    retried without double-posting to Facebook. The publisher skips any
--    platform already marked ok. Written only by the publisher (service
--    role); the frontend just reads it. posts_update lets admin/editor write
--    any column, so the frontend must not send it back -- see postToRow().
--
-- 2) ig-publish: a PRIVATE Storage bucket. Instagram's API only accepts a
--    publicly fetchable image_url, but our images live as base64 in the
--    database. The publisher uploads the JPEG here, hands Instagram a
--    short-lived signed URL, then deletes the object. No storage.objects
--    policies are created, so only service_role can touch it -- the images
--    are never browsable. Limits match Instagram's own (JPEG, 8 MB).
alter table public.posts
  add column platform_results jsonb not null default '{}'::jsonb;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ig-publish', 'ig-publish', false, 8388608, array['image/jpeg'])
on conflict (id) do nothing;
