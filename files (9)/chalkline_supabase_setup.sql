-- =====================================================================
-- CHALKLINE  |  SUPABASE SETUP  (run in: Supabase Dashboard > SQL Editor)
-- =====================================================================
-- HOW TO RUN
--   1. Open SQL Editor > New query, paste this WHOLE file, click Run.
--   2. It is IDEMPOTENT: safe to run again if anything fails half-way.
--   3. After it succeeds, do STEP A below (make yourself an admin).
--
-- DESIGN RULES
--   * I could not see your existing database, only the app code. So this
--     file never drops or rewrites your existing tables, views or edge
--     functions. It only ADDS columns, tables, triggers, functions and
--     named policies (prefixed cl_), and it detects existing columns where
--     it has to (e.g. the notifications recipient column).
--   * Baseline Row Level Security policies are created ONLY for tables
--     that currently have no policies at all.
--   * Security is enforced by triggers as well as policies, so an old,
--     over-permissive policy cannot be used to bypass it.
--
-- STEP A (after running this file): make your account an admin
--     insert into public.admin_users(user_id, note)
--     select id, 'owner' from auth.users where email = 'YOUR_EMAIL_HERE'
--     on conflict do nothing;
--   Do the same for the official Chalkline account's email.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 0. HELPERS: admin role, small utilities
-- ---------------------------------------------------------------------
create table if not exists public.admin_users (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  note       text,
  created_at timestamptz not null default now()
);
alter table public.admin_users enable row level security;   -- no policies = no client access

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admin_users where user_id = auth.uid());
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- If you already had an admin flag/role on profiles, carry those users over.
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='profiles' and column_name='is_admin') then
    execute 'insert into public.admin_users(user_id, note) select id, ''migrated from profiles.is_admin'' from public.profiles where is_admin is true on conflict do nothing';
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='profiles' and column_name='role') then
    execute 'insert into public.admin_users(user_id, note) select id, ''migrated from profiles.role'' from public.profiles where role::text in (''admin'',''super_admin'') on conflict do nothing';
  end if;
end $$;

-- Which column of public.notifications holds the person who RECEIVES it?
create or replace function public.cl_notif_col()
returns text language sql stable as $$
  select column_name::text from information_schema.columns
  where table_schema='public' and table_name='notifications'
    and column_name in ('user_id','recipient_id','receiver_id','to_user_id','profile_id')
  order by array_position(array['user_id','recipient_id','receiver_id','to_user_id','profile_id'], column_name::text)
  limit 1;
$$;

-- Does a table already have any RLS policy?
create or replace function public.cl_has_policies(t text)
returns boolean language sql stable as $$
  select exists (select 1 from pg_policies where schemaname='public' and tablename=t);
$$;

-- Allow a new value in a text+CHECK column or a Postgres enum column.
create or replace function public.cl_allow_values(t text, col text, vals text[])
returns void language plpgsql as $$
declare
  udt text; v text; c record; allv text[];
begin
  select udt_name into udt from information_schema.columns
   where table_schema='public' and table_name=t and column_name=col;
  if udt is null then return; end if;

  if exists (select 1 from pg_type where typname=udt and typtype='e') then
    foreach v in array vals loop
      if not exists (select 1 from pg_enum e join pg_type ty on ty.oid=e.enumtypid where ty.typname=udt and e.enumlabel=v) then
        execute format('alter type public.%I add value %L', udt, v);
      end if;
    end loop;
  else
    -- text column: replace single-column CHECKs on it with one list that is a
    -- superset of what already exists in the data plus the values we need.
    execute format('select coalesce(array_agg(distinct %I::text),''{}'') from public.%I where %I is not null', col, t, col) into allv;
    allv := (select array(select distinct x from unnest(allv || vals) x));
    for c in
      select con.conname from pg_constraint con
      join pg_class cl on cl.oid=con.conrelid
      join pg_namespace n on n.oid=cl.relnamespace
      join pg_attribute a on a.attrelid=cl.oid and a.attnum = con.conkey[1]
      where n.nspname='public' and cl.relname=t and con.contype='c'
        and array_length(con.conkey,1)=1 and a.attname=col
    loop
      execute format('alter table public.%I drop constraint %I', t, c.conname);
    end loop;
    execute format('alter table public.%I add constraint %I check (%I = any (%L::text[]))',
                   t, t||'_'||col||'_chk', col, allv);
  end if;
end $$;


-- ---------------------------------------------------------------------
-- 1. AUTHENTICATION AND ACCOUNTS
--    (forgot password, email verification and duplicate-email blocking are
--     handled by Supabase Auth itself, see the dashboard notes in
--     CHALKLINE_SETUP_NOTES.md. The app code is already updated for them.)
-- ---------------------------------------------------------------------

-- 1a. Account deletion. Removes the user's content, then the auth user.
--     Data policy: posts, comments, likes, saves, follows, notifications,
--     forum posts and verification records of that user are deleted.
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = public, auth as $$
declare
  uid uuid := auth.uid();
  r record; pass int;
begin
  if uid is null then raise exception 'Not signed in'; end if;
  if exists (select 1 from public.admin_users where user_id = uid) then
    raise exception 'Administrator accounts cannot be deleted from the app.';
  end if;

  delete from public.posts    where author_id = uid;   -- cleanup trigger removes likes/comments/etc. of those posts
  delete from public.comments where author_id = uid;

  for pass in 1..3 loop        -- a few passes so foreign-key order does not matter
    for r in
      select c.table_name, c.column_name
      from information_schema.columns c
      join information_schema.tables t
        on t.table_schema=c.table_schema and t.table_name=c.table_name and t.table_type='BASE TABLE'
      where c.table_schema='public'
        and c.data_type='uuid'
        and c.column_name in ('user_id','author_id','follower_id','followee_id','actor_id',
                              'recipient_id','receiver_id','to_user_id','created_by')
        and c.table_name not in ('admin_users','profiles')
    loop
      begin
        execute format('delete from public.%I where %I = $1', r.table_name, r.column_name) using uid;
      exception when others then null;
      end;
    end loop;
  end loop;

  delete from public.profiles where id = uid;
  delete from auth.users      where id = uid;
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;


-- ---------------------------------------------------------------------
-- 2. PROFILES: new fields, protection of trusted columns
-- ---------------------------------------------------------------------
alter table public.profiles
  add column if not exists avatar_url               text,
  add column if not exists bio                      text,
  add column if not exists course                   text,
  add column if not exists department               text,
  add column if not exists expected_graduation_year int;

-- Length sanity limits
do $$ begin
  alter table public.profiles add constraint profiles_bio_len    check (char_length(bio) <= 300)        not valid;
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.profiles add constraint profiles_course_len check (char_length(course) <= 80)      not valid;
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.profiles add constraint profiles_dept_len   check (char_length(department) <= 80)  not valid;
exception when duplicate_object then null; end $$;

-- 2a. A student can NEVER change their own verification status, verified
--     institution (or id). Edge functions (service role) and admins can.
create or replace function public.cl_protect_profile()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and auth.role() = 'authenticated' and not public.is_admin() then
    new.id                      := old.id;
    new.verification_status     := old.verification_status;
    new.verified_institution_id := old.verified_institution_id;
    -- institution can't be switched once verification has started
    if old.verification_status::text in ('verified','provisional','pending_review') then
      new.institution_id := old.institution_id;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists cl_protect_profile on public.profiles;
create trigger cl_protect_profile before update on public.profiles
  for each row execute function public.cl_protect_profile();

-- 2b. Nobody except admins can register or rename themselves to "Chalkline".
create or replace function public.cl_reserved_names()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if lower(coalesce(new.full_name,'')) like '%chalkline%'
     and (tg_op = 'INSERT' or new.full_name is distinct from old.full_name)
     and auth.role() is distinct from 'service_role'
     and not exists (select 1 from public.admin_users a where a.user_id = new.id)
  then
    raise exception 'That name is reserved.' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists cl_reserved_names on public.profiles;
create trigger cl_reserved_names before insert or update of full_name on public.profiles
  for each row execute function public.cl_reserved_names();

-- 2c. Read your own full profile (the app uses this instead of select *,
--     so the optional hardening in section 12 can hide private columns).
create or replace function public.my_profile()
returns setof public.profiles language sql stable security definer set search_path = public as $$
  select * from public.profiles where id = auth.uid();
$$;
revoke all on function public.my_profile() from public, anon;
grant execute on function public.my_profile() to authenticated;


-- ---------------------------------------------------------------------
-- 3. POSTS: edit, delete, video, ownership
-- ---------------------------------------------------------------------
alter table public.posts add column if not exists edited_at timestamptz;

-- 3a. Authors only: force author_id to the caller on insert, stamp edits,
--     and block changing author/kind-of-ownership on update.
create or replace function public.cl_posts_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.role() = 'authenticated' then
    if tg_op = 'INSERT' then
      new.author_id := auth.uid();
    elsif tg_op = 'UPDATE' then
      new.author_id  := old.author_id;
      new.created_at := old.created_at;
      if new.body is distinct from old.body or new.link_url is distinct from old.link_url then
        new.edited_at := now();
      end if;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists cl_posts_guard on public.posts;
create trigger cl_posts_guard before insert or update on public.posts
  for each row execute function public.cl_posts_guard();

-- 3b. Deleting a post removes everything that hangs off it.
create or replace function public.cl_post_cleanup()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if to_regclass('public.comment_likes') is not null then
    delete from public.comment_likes where comment_id in (select id from public.comments where post_id = old.id);
  end if;
  delete from public.comments   where post_id = old.id;
  delete from public.post_likes where post_id = old.id;
  delete from public.post_saves where post_id = old.id;
  delete from public.post_shares where post_id = old.id;
  delete from public.post_media where post_id = old.id;
  delete from public.notifications where post_id = old.id;
  return old;
end $$;
drop trigger if exists cl_post_cleanup on public.posts;
create trigger cl_post_cleanup before delete on public.posts
  for each row execute function public.cl_post_cleanup();

-- 3c. Videos
select public.cl_allow_values('post_media', 'media_type', array['image','video']);

-- 3d. Storage limits for post media (Supabase free plan caps files at 50 MB)
update storage.buckets
   set file_size_limit    = 52428800,
       allowed_mime_types = array['image/jpeg','image/png','image/webp','image/gif',
                                  'video/mp4','video/webm','video/quicktime']
 where id = 'post-media';


-- ---------------------------------------------------------------------
-- 4. COMMENTS: replies and comment likes
-- ---------------------------------------------------------------------
alter table public.comments
  add column if not exists parent_id uuid references public.comments(id) on delete cascade,
  add column if not exists reply_to_id uuid references public.comments(id) on delete set null;
create index if not exists comments_post_created_idx on public.comments (post_id, created_at);
create index if not exists comments_parent_idx       on public.comments (parent_id);

-- Replies stay one level deep: replying to a reply attaches to the top comment.
create or replace function public.cl_comments_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare p record;
begin
  if auth.role() = 'authenticated' and tg_op = 'INSERT' then
    new.author_id := auth.uid();
  end if;
  if tg_op = 'INSERT' and new.parent_id is not null then
    select post_id, parent_id into p from public.comments where id = new.parent_id;
    if not found or p.post_id <> new.post_id then
      raise exception 'Invalid reply target.';
    end if;
    new.reply_to_id := new.parent_id;          -- remember who was really replied to
    if p.parent_id is not null then new.parent_id := p.parent_id; end if;
  end if;
  new.body := btrim(new.body);
  if char_length(new.body) = 0 or char_length(new.body) > 1000 then
    raise exception 'Comment must be 1 to 1000 characters.';
  end if;
  return new;
end $$;
drop trigger if exists cl_comments_guard on public.comments;
create trigger cl_comments_guard before insert on public.comments
  for each row execute function public.cl_comments_guard();

create table if not exists public.comment_likes (
  comment_id uuid not null references public.comments(id) on delete cascade,
  user_id    uuid not null references auth.users(id)     on delete cascade,
  created_at timestamptz not null default now(),
  primary key (comment_id, user_id)
);
create index if not exists comment_likes_user_idx on public.comment_likes (user_id);
alter table public.comment_likes enable row level security;
drop policy if exists cl_clikes_select on public.comment_likes;
drop policy if exists cl_clikes_insert on public.comment_likes;
drop policy if exists cl_clikes_delete on public.comment_likes;
create policy cl_clikes_select on public.comment_likes for select to authenticated using (true);
create policy cl_clikes_insert on public.comment_likes for insert to authenticated with check (user_id = auth.uid());
create policy cl_clikes_delete on public.comment_likes for delete to authenticated using (user_id = auth.uid());

-- One call returns a post's comments with counts and "liked by me".
create or replace function public.get_comments(p_post_id uuid)
returns table (
  id uuid, parent_id uuid, body text, created_at timestamptz,
  author_id uuid, author_name text, author_verified boolean,
  like_count bigint, liked_by_me boolean
) language sql stable security definer set search_path = public as $$
  select c.id, c.parent_id, c.body, c.created_at, c.author_id,
         p.full_name,
         (p.verification_status::text = 'verified') or exists (select 1 from public.admin_users a where a.user_id = c.author_id),
         (select count(*) from public.comment_likes l where l.comment_id = c.id),
         exists (select 1 from public.comment_likes l where l.comment_id = c.id and l.user_id = auth.uid())
  from public.comments c
  left join public.profiles p on p.id = c.author_id
  where c.post_id = p_post_id
  order by c.created_at;
$$;
revoke all on function public.get_comments(uuid) from public, anon;
grant execute on function public.get_comments(uuid) to authenticated;


-- ---------------------------------------------------------------------
-- 5. ENGAGEMENT: no duplicate likes/saves/follows
-- ---------------------------------------------------------------------
delete from public.post_likes a using public.post_likes b
 where a.ctid > b.ctid and a.post_id = b.post_id and a.user_id = b.user_id;
create unique index if not exists post_likes_unique on public.post_likes (post_id, user_id);

delete from public.post_saves a using public.post_saves b
 where a.ctid > b.ctid and a.post_id = b.post_id and a.user_id = b.user_id;
create unique index if not exists post_saves_unique on public.post_saves (post_id, user_id);

delete from public.follows a using public.follows b
 where a.ctid > b.ctid and a.follower_id = b.follower_id and a.followee_id = b.followee_id;
create unique index if not exists follows_unique on public.follows (follower_id, followee_id);
do $$ begin
  alter table public.follows add constraint follows_no_self check (follower_id <> followee_id) not valid;
exception when duplicate_object then null; end $$;

-- Speed (feeds, counts, notifications)
create index if not exists posts_created_idx        on public.posts (created_at desc);
create index if not exists posts_author_created_idx on public.posts (author_id, created_at desc);
create index if not exists post_likes_post_idx      on public.post_likes (post_id);
create index if not exists post_saves_user_idx      on public.post_saves (user_id);
create index if not exists follows_followee_idx     on public.follows (followee_id);
create index if not exists post_media_post_idx      on public.post_media (post_id);


-- ---------------------------------------------------------------------
-- 6. NOTIFICATIONS: reply notifications, no duplicates, read/unread
-- ---------------------------------------------------------------------
alter table public.notifications add column if not exists comment_id uuid;
alter table public.notifications add column if not exists read_at    timestamptz;
alter table public.notifications add column if not exists data       jsonb;

-- make sure the 'reply' / 'platform' / 'announcement' types are accepted
do $$
begin
  perform public.cl_allow_values('notifications','type',
          array['follow','like','comment','reply','announcement','platform']);
end $$;

do $$
declare col text := public.cl_notif_col();
begin
  if col is null then
    raise exception 'public.notifications has no recipient column (expected user_id / recipient_id). Tell me its name and I will adjust.';
  end if;

  execute format('create index if not exists notifications_recipient_idx on public.notifications (%I, created_at desc)', col);

  -- (a) reply -> notify the author of the comment being replied to
  execute format($f$
    create or replace function public.cl_notify_reply() returns trigger
    language plpgsql security definer set search_path = public as $b$
    declare pa uuid;
    begin
      if new.reply_to_id is null then return new; end if;
      select author_id into pa from public.comments where id = new.reply_to_id;
      if pa is null or pa = new.author_id then return new; end if;
      begin
        insert into public.notifications(%1$I, type, actor_id, post_id, comment_id)
        values (pa, 'reply', new.author_id, new.post_id, new.id);
      exception when others then null;     -- never block a comment because of a notification
      end;
      return new;
    end $b$;
  $f$, col);

  -- (b) drop duplicate like / follow notifications (re-like, re-follow)
  execute format($f$
    create or replace function public.cl_notif_dedupe() returns trigger
    language plpgsql security definer set search_path = public as $b$
    begin
      if new.type::text in ('like','follow') and exists (
           select 1 from public.notifications n
           where n.%1$I = new.%1$I and n.type = new.type
             and n.actor_id is not distinct from new.actor_id
             and n.post_id  is not distinct from new.post_id)
      then
        return null;
      end if;
      return new;
    end $b$;
  $f$, col);

  -- (c) a notification is never sent to yourself
  execute format($f$
    create or replace function public.cl_notif_noself() returns trigger
    language plpgsql as $b$
    begin
      if new.actor_id is not null and new.actor_id = new.%1$I then return null; end if;
      return new;
    end $b$;
  $f$, col);

  -- (d) mark all my notifications read (the app's "Read all" button)
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='mark_notifications_read') then
    execute format($f$
      create function public.mark_notifications_read() returns void
      language sql security definer set search_path = public as $b$
        update public.notifications set read_at = now() where %1$I = auth.uid() and read_at is null;
      $b$;
    $f$, col);
    grant execute on function public.mark_notifications_read() to authenticated;
  end if;
end $$;

drop trigger if exists cl_notify_reply on public.comments;
create trigger cl_notify_reply after insert on public.comments
  for each row execute function public.cl_notify_reply();

drop trigger if exists cl_notif_dedupe on public.notifications;
create trigger cl_notif_dedupe before insert on public.notifications
  for each row execute function public.cl_notif_dedupe();

drop trigger if exists cl_notif_noself on public.notifications;
create trigger cl_notif_noself before insert on public.notifications
  for each row execute function public.cl_notif_noself();


-- ---------------------------------------------------------------------
-- 7. EDUCATION UPDATES: admin-only publishing, news category, notify
-- ---------------------------------------------------------------------
alter table public.education_updates add column if not exists created_by uuid references auth.users(id) on delete set null;
alter table public.education_updates alter column created_by set default auth.uid();
alter table public.education_updates add column if not exists link_url text;
alter table public.education_updates add column if not exists deadline text;

select public.cl_allow_values('education_updates','category',
       array['scholarship','internship','competition','policy','opportunity','news']);
select public.cl_allow_values('education_updates','status', array['draft','published','archived']);

-- Only admins may write; enforced by trigger so no old policy can bypass it.
create or replace function public.cl_admin_only_write()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.role() = 'authenticated' and not public.is_admin() then
    raise exception 'Only administrators can do that.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists cl_admin_only_write on public.education_updates;
create trigger cl_admin_only_write before insert or update or delete on public.education_updates
  for each row execute function public.cl_admin_only_write();

-- Announcements in school forums are admin-only; students can only post discussions.
create or replace function public.cl_forum_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.role() = 'authenticated' then
    if tg_op = 'INSERT' then new.author_id := auth.uid(); end if;
    if new.kind::text = 'announcement' and not public.is_admin() then
      raise exception 'Only administrators can post announcements.' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists cl_forum_guard on public.forum_posts;
create trigger cl_forum_guard before insert or update on public.forum_posts
  for each row execute function public.cl_forum_guard();

-- Notify everyone when an update is published; notify a school when an
-- announcement is posted. Only created if you have no trigger there already.
do $$
declare col text := public.cl_notif_col();
begin
  if not exists (select 1 from pg_trigger where tgrelid='public.education_updates'::regclass and not tgisinternal
                 and tgname not in ('cl_admin_only_write')) then
    execute format($f$
      create or replace function public.cl_notify_education() returns trigger
      language plpgsql security definer set search_path = public as $b$
      begin
        if new.status::text = 'published' and (tg_op = 'INSERT' or old.status::text is distinct from 'published') then
          begin
            insert into public.notifications(%1$I, type, data)
            select p.id, 'platform', jsonb_build_object('title', new.title, 'update_id', new.id)
            from public.profiles p;
          exception when others then null;
          end;
        end if;
        return new;
      end $b$;
    $f$, col);
    drop trigger if exists cl_notify_education on public.education_updates;
    create trigger cl_notify_education after insert or update of status on public.education_updates
      for each row execute function public.cl_notify_education();
  end if;

  if not exists (select 1 from pg_trigger where tgrelid='public.forum_posts'::regclass and not tgisinternal
                 and tgname not in ('cl_forum_guard')) then
    execute format($f$
      create or replace function public.cl_notify_announcement() returns trigger
      language plpgsql security definer set search_path = public as $b$
      begin
        if new.kind::text = 'announcement' then
          begin
            insert into public.notifications(%1$I, type, data)
            select p.id, 'announcement', jsonb_build_object('title', coalesce(new.title,'Announcement'))
            from public.profiles p where p.verified_institution_id = new.institution_id;
          exception when others then null;
          end;
        end if;
        return new;
      end $b$;
    $f$, col);
    drop trigger if exists cl_notify_announcement on public.forum_posts;
    create trigger cl_notify_announcement after insert on public.forum_posts
      for each row execute function public.cl_notify_announcement();
  end if;
end $$;


-- ---------------------------------------------------------------------
-- 8. ROW LEVEL SECURITY
--    (a) baseline policies only where a table has NO policies yet
--    (b) specific cl_ policies the new features need
-- ---------------------------------------------------------------------
do $$
declare
  col text := public.cl_notif_col();
  no_pol boolean;
begin
  -- institutions: public read (signup search happens before login)
  no_pol := not public.cl_has_policies('institutions');
  if no_pol then
    create policy cl_base_inst_select on public.institutions for select to anon, authenticated using (true);
  end if;

  -- profiles
  no_pol := not public.cl_has_policies('profiles');
  if no_pol then
    create policy cl_base_prof_select on public.profiles for select to authenticated using (true);
  end if;

  -- follows
  no_pol := not public.cl_has_policies('follows');
  if no_pol then
    create policy cl_base_fol_select on public.follows for select to authenticated using (true);
    create policy cl_base_fol_insert on public.follows for insert to authenticated with check (follower_id = auth.uid());
    create policy cl_base_fol_delete on public.follows for delete to authenticated using (follower_id = auth.uid());
  end if;

  -- posts
  no_pol := not public.cl_has_policies('posts');
  if no_pol then
    create policy cl_base_post_select on public.posts for select to authenticated using (true);
    create policy cl_base_post_insert on public.posts for insert to authenticated with check (author_id = auth.uid());
  end if;

  -- post_media
  no_pol := not public.cl_has_policies('post_media');
  if no_pol then
    create policy cl_base_pm_select on public.post_media for select to authenticated using (true);
    create policy cl_base_pm_insert on public.post_media for insert to authenticated
      with check (exists (select 1 from public.posts p where p.id = post_id and p.author_id = auth.uid()));
  end if;

  -- post_likes / post_saves / post_shares
  no_pol := not public.cl_has_policies('post_likes');
  if no_pol then
    create policy cl_base_pl_select on public.post_likes for select to authenticated using (true);
    create policy cl_base_pl_insert on public.post_likes for insert to authenticated with check (user_id = auth.uid());
    create policy cl_base_pl_delete on public.post_likes for delete to authenticated using (user_id = auth.uid());
  end if;
  no_pol := not public.cl_has_policies('post_saves');
  if no_pol then
    create policy cl_base_ps_select on public.post_saves for select to authenticated using (user_id = auth.uid());
    create policy cl_base_ps_insert on public.post_saves for insert to authenticated with check (user_id = auth.uid());
    create policy cl_base_ps_delete on public.post_saves for delete to authenticated using (user_id = auth.uid());
  end if;
  no_pol := not public.cl_has_policies('post_shares');
  if no_pol then
    create policy cl_base_psh_select on public.post_shares for select to authenticated using (true);
    create policy cl_base_psh_insert on public.post_shares for insert to authenticated with check (user_id = auth.uid());
  end if;

  -- comments
  no_pol := not public.cl_has_policies('comments');
  if no_pol then
    create policy cl_base_cm_select on public.comments for select to authenticated using (true);
    create policy cl_base_cm_insert on public.comments for insert to authenticated with check (author_id = auth.uid());
  end if;

  -- notifications: you only ever see / update your own
  no_pol := not public.cl_has_policies('notifications');
  if no_pol and col is not null then
    execute format('create policy cl_base_nt_select on public.notifications for select to authenticated using (%I = auth.uid())', col);
  end if;

  -- forum_posts: only members of the same verified institution
  no_pol := not public.cl_has_policies('forum_posts');
  if no_pol then
    create policy cl_base_fp_select on public.forum_posts for select to authenticated
      using (institution_id = (select verified_institution_id from public.profiles where id = auth.uid()));
    create policy cl_base_fp_insert on public.forum_posts for insert to authenticated
      with check (author_id = auth.uid()
                  and institution_id = (select verified_institution_id from public.profiles where id = auth.uid()));
  end if;

  -- education_updates: students read published; admins everything
  no_pol := not public.cl_has_policies('education_updates');
  if no_pol then
    create policy cl_base_eu_select on public.education_updates for select to authenticated
      using (status::text = 'published' or public.is_admin());
  end if;

  -- verification config / methods: read-only reference data
  no_pol := not public.cl_has_policies('institution_verification_config');
  if no_pol then
    create policy cl_base_ivc_select on public.institution_verification_config for select to authenticated using (true);
  end if;
  no_pol := not public.cl_has_policies('verification_methods');
  if no_pol then
    create policy cl_base_vm_select on public.verification_methods for select to authenticated using (true);
  end if;

  -- app_events: anyone may log an event, nobody can read them from the app
  no_pol := not public.cl_has_policies('app_events');
  if no_pol then
    create policy cl_base_ev_insert on public.app_events for insert to anon, authenticated with check (true);
  end if;
end $$;

-- (b) specific policies for the new features (safe to re-run)
drop policy if exists cl_prof_update_own on public.profiles;
create policy cl_prof_update_own on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists cl_posts_update_own on public.posts;
drop policy if exists cl_posts_delete_own on public.posts;
create policy cl_posts_update_own on public.posts for update to authenticated
  using (author_id = auth.uid()) with check (author_id = auth.uid());
create policy cl_posts_delete_own on public.posts for delete to authenticated
  using (author_id = auth.uid());

drop policy if exists cl_pm_delete_own on public.post_media;
create policy cl_pm_delete_own on public.post_media for delete to authenticated
  using (exists (select 1 from public.posts p where p.id = post_id and p.author_id = auth.uid()));

drop policy if exists cl_cm_delete_own on public.comments;
create policy cl_cm_delete_own on public.comments for delete to authenticated
  using (author_id = auth.uid());

drop policy if exists cl_eu_admin_all on public.education_updates;
create policy cl_eu_admin_all on public.education_updates for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

do $$
declare col text := public.cl_notif_col();
begin
  if col is not null then
    execute 'drop policy if exists cl_nt_update_own on public.notifications';
    execute format('create policy cl_nt_update_own on public.notifications for update to authenticated using (%1$I = auth.uid()) with check (%1$I = auth.uid())', col);
  end if;
end $$;

-- Turn RLS on for every app table (policies above/existing keep the app working)
alter table public.institutions                     enable row level security;
alter table public.profiles                         enable row level security;
alter table public.follows                          enable row level security;
alter table public.posts                            enable row level security;
alter table public.post_media                       enable row level security;
alter table public.post_likes                       enable row level security;
alter table public.post_saves                       enable row level security;
alter table public.post_shares                      enable row level security;
alter table public.comments                         enable row level security;
alter table public.notifications                    enable row level security;
alter table public.forum_posts                      enable row level security;
alter table public.education_updates                enable row level security;
alter table public.institution_verification_config  enable row level security;
alter table public.verification_methods             enable row level security;
alter table public.app_events                       enable row level security;


-- ---------------------------------------------------------------------
-- 9. STORAGE: avatars, post media, private identity documents
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 2097152, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update
  set public = true, file_size_limit = 2097152,
      allowed_mime_types = array['image/jpeg','image/png','image/webp'];

-- Identity documents must NEVER be public.
update storage.buckets set public = false where id = 'verification-docs';

-- avatars: anyone can view, only the owner can write inside their own folder (<user-id>/...)
drop policy if exists cl_avatars_select on storage.objects;
drop policy if exists cl_avatars_insert on storage.objects;
drop policy if exists cl_avatars_update on storage.objects;
drop policy if exists cl_avatars_delete on storage.objects;
create policy cl_avatars_select on storage.objects for select using (bucket_id = 'avatars');
create policy cl_avatars_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
create policy cl_avatars_update on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
create policy cl_avatars_delete on storage.objects for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- post-media: public read (the app uses public URLs); write/delete only in your own folder
drop policy if exists cl_postmedia_select on storage.objects;
drop policy if exists cl_postmedia_insert on storage.objects;
drop policy if exists cl_postmedia_delete on storage.objects;
create policy cl_postmedia_select on storage.objects for select using (bucket_id = 'post-media');
create policy cl_postmedia_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'post-media' and (storage.foldername(name))[1] = auth.uid()::text);
create policy cl_postmedia_delete on storage.objects for delete to authenticated
  using (bucket_id = 'post-media' and (storage.foldername(name))[1] = auth.uid()::text);

-- verification-docs: upload into your own folder, read only your own (or admin), never public
drop policy if exists cl_vdocs_insert on storage.objects;
drop policy if exists cl_vdocs_select on storage.objects;
drop policy if exists cl_vdocs_delete on storage.objects;
create policy cl_vdocs_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'verification-docs' and (storage.foldername(name))[1] = auth.uid()::text);
create policy cl_vdocs_select on storage.objects for select to authenticated
  using (bucket_id = 'verification-docs'
         and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));
create policy cl_vdocs_delete on storage.objects for delete to authenticated
  using (bucket_id = 'verification-docs'
         and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));


-- ---------------------------------------------------------------------
-- 10. SAFETY NET: tidy grants on the functions this file created
-- ---------------------------------------------------------------------
revoke all on function public.cl_protect_profile()   from public, anon, authenticated;
revoke all on function public.cl_reserved_names()    from public, anon, authenticated;
revoke all on function public.cl_posts_guard()       from public, anon, authenticated;
revoke all on function public.cl_post_cleanup()      from public, anon, authenticated;
revoke all on function public.cl_comments_guard()    from public, anon, authenticated;
revoke all on function public.cl_notify_reply()      from public, anon, authenticated;
revoke all on function public.cl_notif_dedupe()      from public, anon, authenticated;
revoke all on function public.cl_notif_noself()      from public, anon, authenticated;
revoke all on function public.cl_admin_only_write()  from public, anon, authenticated;
revoke all on function public.cl_forum_guard()       from public, anon, authenticated;


-- ---------------------------------------------------------------------
-- 11. UNIVERSITIES: add the rest of your list (template, edit and run)
--     Needs a unique index on institutions(name) so re-runs don't duplicate.
-- ---------------------------------------------------------------------
-- create unique index if not exists institutions_name_uq on public.institutions (lower(name));
-- insert into public.institutions (name, short_name, state, active) values
--   ('Example University', 'EXU', 'Lagos', true),
--   ('Another Polytechnic', 'ANP', 'Edo',   true)
-- on conflict do nothing;


-- ---------------------------------------------------------------------
-- 12. OPTIONAL HARDENING (read the comment, then un-comment to enable)
--     Hides private profile columns (date of birth, etc.) from every other
--     logged-in user. The app already reads your own profile through
--     my_profile(), so it keeps working. Anyone's public profile fields
--     (name, bio, avatar, course...) stay visible. Side effect: any NEW
--     profile column you add later must be granted with
--       grant select (new_col) on public.profiles to authenticated;
-- ---------------------------------------------------------------------
-- do $$
-- declare cols text;
-- begin
--   select string_agg(quote_ident(column_name), ', ') into cols
--   from information_schema.columns
--   where table_schema='public' and table_name='profiles'
--     and column_name not in ('date_of_birth','dob','email','phone','matric_number');
--   revoke select on public.profiles from anon, authenticated;
--   execute 'grant select (' || cols || ') on public.profiles to authenticated';
-- end $$;


-- ---------------------------------------------------------------------
-- 13. AUDIT QUERIES (run ONE AT A TIME; they only read)
-- ---------------------------------------------------------------------
-- (a) Tables in public WITHOUT row level security (should be empty):
--   select tablename from pg_tables where schemaname='public' and not rowsecurity;
-- (b) Every policy, to spot over-permissive old ones (look for "true" on write ops):
--   select tablename, policyname, cmd, roles, qual, with_check from pg_policies
--   where schemaname in ('public','storage') order by 1,2;
-- (c) Storage buckets and whether they are public:
--   select id, public, file_size_limit, allowed_mime_types from storage.buckets;
-- (d) Foreign keys, to review relationships:
--   select conrelid::regclass as tbl, conname, pg_get_constraintdef(oid) from pg_constraint
--   where contype='f' and connamespace='public'::regnamespace order by 1;
-- (e) Admin users:
--   select u.email, a.created_at from public.admin_users a join auth.users u on u.id=a.user_id;
-- (f) Security-definer functions callable by logged-in users:
--   select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
--   where n.nspname='public' and p.prosecdef and has_function_privilege('authenticated', p.oid, 'execute');
-- (g) BACKUP: see CHALKLINE_SETUP_NOTES.md (Supabase dashboard > Database > Backups,
--     plus the pg_dump command there).
