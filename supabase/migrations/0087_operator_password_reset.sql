-- Password reset for operator accounts (식당관리자 · 회사관리자 · 플랫폼 관리자).
-- The login screen had no way back in after a forgotten password.
--
-- Adds one table and three functions; no existing data or function changes.
-- The API (service role) is the only caller. The link in the mail carries a random
-- token; only its SHA-256 is stored here, so a database read never yields a usable link.

create table if not exists public.password_reset_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.app_users(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  claimed_at timestamptz,
  used_at timestamptz
);
create index if not exists idx_password_reset_requests_user on public.password_reset_requests(user_id, created_at desc);
alter table public.password_reset_requests enable row level security;
revoke all on table public.password_reset_requests from public, anon, authenticated;
grant select, insert, update, delete on table public.password_reset_requests to service_role;

-- Start a reset for the account that logs in with this e-mail.
-- 'sent'      a new link was stored; the caller mails it to the returned address.
-- 'ignored'   no such operator account, or it is not active. The caller answers the same
--             way as for 'sent', so the screen never reveals which addresses have accounts.
-- 'throttled' asked again within a minute, or more than 5 times in 24 hours.
-- A new link replaces any earlier unused link of the same account.
create or replace function public.password_reset_begin(p_email text, p_token_hash text, p_ttl_minutes integer default 30)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid; mail text; who public.app_users%rowtype; recent integer; latest timestamptz;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then raise exception 'INVALID_TOKEN' using errcode = 'P0001'; end if;
  if p_ttl_minutes is null or p_ttl_minutes < 5 or p_ttl_minutes > 120 then raise exception 'INVALID_TTL' using errcode = 'P0001'; end if;
  select u.id, u.email into uid, mail from auth.users u
   where lower(u.email) = lower(btrim(coalesce(p_email, ''))) order by u.created_at limit 1;
  if uid is null then return jsonb_build_object('status', 'ignored'); end if;
  select * into who from public.app_users where id = uid for update;
  if not found or who.status <> 'active' or who.role not in ('merchant_admin', 'company_admin', 'platform_admin') then
    return jsonb_build_object('status', 'ignored');
  end if;
  select count(*), max(created_at) into recent, latest from public.password_reset_requests
   where user_id = uid and created_at > now() - interval '24 hours';
  if recent >= 5 or (latest is not null and latest > now() - interval '60 seconds') then
    return jsonb_build_object('status', 'throttled');
  end if;
  -- Earlier links stop working but stay as rows: they are what the daily limit counts.
  update public.password_reset_requests set expires_at = now()
   where user_id = uid and used_at is null and expires_at > now();
  delete from public.password_reset_requests where created_at < now() - interval '30 days';
  insert into public.password_reset_requests(user_id, token_hash, expires_at)
  values (uid, p_token_hash, now() + make_interval(mins => p_ttl_minutes));
  return jsonb_build_object('status', 'sent', 'user_id', uid, 'email', mail);
end $$;

-- Take the link for one password change. Only one caller gets it: a second click, an
-- expired link or a wrong token all answer 'invalid'. A claim that was never finished
-- (the server stopped half way) can be taken again after two minutes.
create or replace function public.password_reset_claim(p_token_hash text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.password_reset_requests%rowtype; who public.app_users%rowtype;
begin
  select * into r from public.password_reset_requests where token_hash = p_token_hash for update;
  if not found or r.used_at is not null or r.expires_at <= now()
     or (r.claimed_at is not null and r.claimed_at > now() - interval '2 minutes') then
    return jsonb_build_object('status', 'invalid');
  end if;
  select * into who from public.app_users where id = r.user_id;
  if not found or who.status <> 'active' or who.role not in ('merchant_admin', 'company_admin', 'platform_admin') then
    return jsonb_build_object('status', 'invalid');
  end if;
  update public.password_reset_requests set claimed_at = now() where id = r.id;
  return jsonb_build_object('status', 'claimed', 'user_id', r.user_id);
end $$;

-- Close the claim: p_done = true after the password was changed (the link is spent),
-- false when the change failed (the link works again until it expires).
create or replace function public.password_reset_finish(p_token_hash text, p_done boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare n integer;
begin
  if p_done then
    update public.password_reset_requests set used_at = now() where token_hash = p_token_hash and used_at is null;
  else
    update public.password_reset_requests set claimed_at = null where token_hash = p_token_hash and used_at is null;
  end if;
  get diagnostics n = row_count;
  return jsonb_build_object('updated', n);
end $$;

revoke all on function public.password_reset_begin(text, text, integer) from public, anon, authenticated;
revoke all on function public.password_reset_claim(text) from public, anon, authenticated;
revoke all on function public.password_reset_finish(text, boolean) from public, anon, authenticated;
grant execute on function public.password_reset_begin(text, text, integer) to service_role;
grant execute on function public.password_reset_claim(text) to service_role;
grant execute on function public.password_reset_finish(text, boolean) to service_role;

notify pgrst, 'reload schema';
