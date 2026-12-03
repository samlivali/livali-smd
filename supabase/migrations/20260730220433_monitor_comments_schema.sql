-- Schema for full-account monitoring: not just posts scheduled through this
-- app, but everything on the connected Facebook Page / Instagram account
-- (organic content posted directly via Facebook's own app has no row in
-- our own `posts` table at all, hence a separate "discovered from the
-- platform" concept). Populated by the sync-platform-activity cron
-- function; read-only for the frontend (no insert/update/delete grants to
-- authenticated -- all writes go through service_role).

alter table public.posts add column platform_post_id text;

create table public.platform_posts (
  id text primary key,
  client_id text not null references public.clients(id) on delete cascade,
  platform text not null check (platform in ('facebook', 'instagram')),
  message text,
  permalink_url text,
  thumbnail_url text,
  created_time timestamptz,
  like_count integer not null default 0,
  comments_count integer not null default 0,
  share_count integer not null default 0,
  is_own_post boolean not null default false,
  synced_at timestamptz not null default now()
);
create index platform_posts_client_id_idx on public.platform_posts (client_id);

create table public.comments (
  id text primary key,
  platform_post_id text not null references public.platform_posts(id) on delete cascade,
  client_id text not null references public.clients(id) on delete cascade,
  platform text not null check (platform in ('facebook', 'instagram')),
  author_name text,
  message text,
  created_time timestamptz,
  replied boolean not null default false,
  our_reply_text text,
  our_reply_at timestamptz,
  synced_at timestamptz not null default now()
);
create index comments_client_id_idx on public.comments (client_id);
create index comments_platform_post_id_idx on public.comments (platform_post_id);

alter table public.platform_posts enable row level security;
alter table public.comments enable row level security;

-- Read-only from the frontend's perspective -- no insert/update/delete
-- grants to authenticated at all. Writes come from service_role (the
-- sync cron and reply-to-comment).
grant select on public.platform_posts, public.comments to authenticated;

create policy platform_posts_select on public.platform_posts for select to authenticated
  using ( (auth.jwt() ->> 'user_role') in ('admin', 'editor')
          or client_id = (auth.jwt() ->> 'client_id') );

create policy comments_select on public.comments for select to authenticated
  using ( (auth.jwt() ->> 'user_role') in ('admin', 'editor')
          or client_id = (auth.jwt() ->> 'client_id') );
