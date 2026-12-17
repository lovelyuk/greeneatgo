-- Operator accounts without e-mail delivery: the forgotten-password step sends a 6-digit
-- code by SMS to the mobile number the operator registered, instead of a mailed link.
--
-- Additive and safe to run again: one new column on app_users, two new columns on
-- password_reset_requests, two new functions. The mailed-link functions of 0087 are left as they are.
-- Run after 0087. Safe to run before the server deploy (nothing reads the new parts until then).

-- The operator's own mobile number, used only for password recovery.
-- (app_users.phone is the app login number and is unique per company, so an admin who is
--  also an employee of the same company could not hold the same number there twice.)
alter table public.app_users add column if not exists admin_phone text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'app_users_admin_phone_format_check') then
    alter table public.app_users add constraint app_users_admin_phone_format_check
      check (admin_phone is null or admin_phone ~ '^01[016789][0-9]{7,8}$');
  end if;
end $$;

alter table public.password_reset_requests add column if not exists channel text not null default 'link';
alter table public.password_reset_requests add column if not exists attempts integer not null default 0;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'password_reset_requests_channel_check') then
    alter table public.password_reset_requests add constraint password_reset_requests_channel_check
      check (channel in ('link', 'sms'));
  end if;
end $$;

-- Start a reset by SMS code for the operator account that logs in with this e-mail AND has
-- this mobile number on file.
-- 'sent'      a code was stored under p_request_id; the caller texts it to the returned number.
-- 'ignored'   no such active operator account, no number on file, or the number differs.
--             The caller answers the same way as for 'sent'.
-- 'throttled' asked again within a minute, or more than 5 times in 24 hours (links and codes together).
-- Only a keyed hash of the code is stored (the key stays on the API server).
create or replace function public.password_reset_sms_begin(
  p_email text, p_phone text, p_request_id uuid, p_code_hash text, p_ttl_minutes integer default 10)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid; who public.app_users%rowtype; recent integer; latest timestamptz;
  digits text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
begin
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then raise exception 'INVALID_TOKEN' using errcode = 'P0001'; end if;
  if p_request_id is null then raise exception 'INVALID_REQUEST' using errcode = 'P0001'; end if;
  if p_ttl_minutes is null or p_ttl_minutes < 3 or p_ttl_minutes > 30 then raise exception 'INVALID_TTL' using errcode = 'P0001'; end if;
  select u.id into uid from auth.users u
   where lower(u.email) = lower(btrim(coalesce(p_email, ''))) order by u.created_at limit 1;
  if uid is null then return jsonb_build_object('status', 'ignored'); end if;
  select * into who from public.app_users where id = uid for update;
  if not found or who.status <> 'active' or who.role not in ('merchant_admin', 'company_admin', 'platform_admin')
     or who.admin_phone is null or who.admin_phone <> digits then
    return jsonb_build_object('status', 'ignored');
  end if;
  select count(*), max(created_at) into recent, latest from public.password_reset_requests
   where user_id = uid and created_at > now() - interval '24 hours';
  if recent >= 5 or (latest is not null and latest > now() - interval '60 seconds') then
    return jsonb_build_object('status', 'throttled');
  end if;
  -- Earlier links and codes stop working but stay as rows: they are what the daily limit counts.
  update public.password_reset_requests set expires_at = now()
   where user_id = uid and used_at is null and expires_at > now();
  delete from public.password_reset_requests where created_at < now() - interval '30 days';
  insert into public.password_reset_requests(id, user_id, token_hash, expires_at, channel)
  values (p_request_id, uid, p_code_hash, now() + make_interval(mins => p_ttl_minutes), 'sms');
  return jsonb_build_object('status', 'sent', 'user_id', uid, 'phone', who.admin_phone);
end $$;

-- Take the code for one password change. A wrong code counts as an attempt and the fifth
-- wrong one ends the request. Every refusal answers 'invalid', so the answer never tells
-- whether the request existed. A claim that was never finished can be taken again after two minutes.
create or replace function public.password_reset_sms_claim(p_request_id uuid, p_code_hash text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.password_reset_requests%rowtype; who public.app_users%rowtype;
begin
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then raise exception 'INVALID_TOKEN' using errcode = 'P0001'; end if;
  select * into r from public.password_reset_requests where id = p_request_id and channel = 'sms' for update;
  if not found or r.used_at is not null or r.expires_at <= now() or r.attempts >= 5
     or (r.claimed_at is not null and r.claimed_at > now() - interval '2 minutes') then
    return jsonb_build_object('status', 'invalid');
  end if;
  if r.token_hash <> p_code_hash then
    update public.password_reset_requests set attempts = attempts + 1 where id = r.id;
    return jsonb_build_object('status', 'invalid');
  end if;
  select * into who from public.app_users where id = r.user_id;
  if not found or who.status <> 'active' or who.role not in ('merchant_admin', 'company_admin', 'platform_admin') then
    return jsonb_build_object('status', 'invalid');
  end if;
  update public.password_reset_requests set claimed_at = now() where id = r.id;
  return jsonb_build_object('status', 'claimed', 'user_id', r.user_id);
end $$;

revoke all on function public.password_reset_sms_begin(text, text, uuid, text, integer) from public, anon, authenticated;
revoke all on function public.password_reset_sms_claim(uuid, text) from public, anon, authenticated;
grant execute on function public.password_reset_sms_begin(text, text, uuid, text, integer) to service_role;
grant execute on function public.password_reset_sms_claim(uuid, text) to service_role;

notify pgrst, 'reload schema';
