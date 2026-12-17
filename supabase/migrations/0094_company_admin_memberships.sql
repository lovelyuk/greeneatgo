-- 0094 One company-admin login for several companies (e.g. branch offices billed separately).
--
-- A company admin still works in ONE company at a time (app_users.company_id, which every screen and
-- function already reads). What is new: the list of companies the same login may work in, and a switch.
--   * An invitation to a second company, accepted by a login that already is a company admin, adds that
--     company to the list instead of being refused.
--   * 업체 전환 changes app_users.company_id to another company on the list.
-- Additive only: one table, two functions. Safe to run twice. Safe to run before the server deploy.

create table if not exists public.company_admin_memberships (
  user_id uuid not null references public.app_users(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, company_id)
);
alter table public.company_admin_memberships enable row level security;
revoke all on table public.company_admin_memberships from public, anon, authenticated;
grant select, insert, update, delete on table public.company_admin_memberships to service_role;

-- Accept an invitation to another company with a login that already is a company admin.
-- The caller has already checked that the login's e-mail is the invited e-mail.
create or replace function public.company_admin_join_company(p_user_id uuid, p_invite_id uuid)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare u public.app_users%rowtype; i public.invites%rowtype;
begin
  if p_invite_id is null then raise exception 'INVITE_NOT_FOUND' using errcode = 'P0001'; end if;
  select * into u from public.app_users where id = p_user_id for update;
  if not found or u.role <> 'company_admin' or u.status <> 'active' or u.company_id is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select * into i from public.invites where id = p_invite_id for update;
  if not found or i.role <> 'company_admin' or i.company_id is null then raise exception 'INVITE_NOT_FOUND' using errcode = 'P0001'; end if;
  if i.status <> 'pending' then raise exception 'INVITE_NOT_PENDING' using errcode = 'P0001'; end if;
  if i.expires_at < now() then raise exception 'INVITE_EXPIRED' using errcode = 'P0001'; end if;
  -- The company the login works in now stays on its list.
  insert into public.company_admin_memberships(user_id, company_id) values (u.id, u.company_id) on conflict do nothing;
  insert into public.company_admin_memberships(user_id, company_id) values (u.id, i.company_id) on conflict do nothing;
  update public.invites set status = 'accepted', accepted_at = now() where id = i.id;
  update public.companies set status = 'active' where id = i.company_id and status = 'invited';
  return jsonb_build_object('company_id', i.company_id, 'current_company_id', u.company_id);
end $$;

-- Work in another company on the list.
create or replace function public.company_admin_switch_company(p_user_id uuid, p_company_id uuid)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare u public.app_users%rowtype;
begin
  if p_company_id is null then raise exception 'COMPANY_REQUIRED' using errcode = 'P0001'; end if;
  select * into u from public.app_users where id = p_user_id for update;
  if not found or u.role <> 'company_admin' or u.status <> 'active' then raise exception 'FORBIDDEN' using errcode = 'P0001'; end if;
  if u.company_id = p_company_id then return jsonb_build_object('company_id', p_company_id, 'changed', false); end if;
  if not exists (select 1 from public.company_admin_memberships m where m.user_id = u.id and m.company_id = p_company_id) then
    raise exception 'NOT_A_MEMBER' using errcode = 'P0001';
  end if;
  update public.app_users set company_id = p_company_id where id = u.id;
  return jsonb_build_object('company_id', p_company_id, 'changed', true);
end $$;

revoke all on function public.company_admin_join_company(uuid, uuid) from public, anon, authenticated;
revoke all on function public.company_admin_switch_company(uuid, uuid) from public, anon, authenticated;
grant execute on function public.company_admin_join_company(uuid, uuid) to service_role;
grant execute on function public.company_admin_switch_company(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
