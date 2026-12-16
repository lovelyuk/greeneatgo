-- 0092 A tax invoice per prepaid purchase (선구매 업체 → 세금계산서).
--
-- A prepaid purchase is never part of a monthly settlement (its meals bill 0), so it had no way to a tax
-- invoice. The company asks for one per purchase; the restaurant issues it through Popbill with the same
-- document shape as a settlement invoice. Card-paid purchases cannot ask: the card slip is the evidence and a
-- tax invoice on top of it would report the sale twice.
--
-- Additive only (one new table, three new functions). Run after 0091. Safe to run twice.

create table if not exists public.prepurchase_tax_invoices (
  id uuid primary key,
  batch_id uuid not null unique references public.merchant_company_prepurchase_batches(id),
  company_id uuid not null references public.companies(id),
  merchant_id uuid not null references public.merchants(id),
  invoicer_mgt_key text not null unique check (invoicer_mgt_key ~ '^[A-Za-z0-9_-]{1,24}$'),
  tax_type text not null check (tax_type in ('taxable', 'tax_free')),
  write_date date not null,
  supply_amount int not null check (supply_amount >= 0),
  vat_amount int not null check (vat_amount >= 0),
  total_amount int not null check (total_amount > 0),
  supplier_snapshot jsonb not null,
  recipient_snapshot jsonb not null,
  status text not null default 'requested' check (status in ('requested', 'issuing', 'issued', 'failed')),
  requested_by uuid references public.app_users(id) on delete set null,
  requested_at timestamptz not null default now(),
  issue_attempt_token uuid,
  issue_lease_expires_at timestamptz,
  reconciliation_required_at timestamptz,
  issued_by uuid references public.app_users(id) on delete set null,
  issued_at timestamptz,
  failure_code text,
  failure_message text,
  failed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (supply_amount + vat_amount = total_amount),
  check (tax_type <> 'tax_free' or vat_amount = 0)
);
create index if not exists idx_prepurchase_tax_invoices_merchant on public.prepurchase_tax_invoices(merchant_id, requested_at desc);
create index if not exists idx_prepurchase_tax_invoices_company on public.prepurchase_tax_invoices(company_id, requested_at desc);
alter table public.prepurchase_tax_invoices enable row level security;
revoke all on public.prepurchase_tax_invoices from public, anon, authenticated;
grant select on public.prepurchase_tax_invoices to service_role;

-- 1. The company asks ---------------------------------------------------------------------------------
create or replace function public.company_request_prepurchase_tax_invoice(p_actor_id uuid, p_batch_id uuid)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare u public.app_users%rowtype; b public.merchant_company_prepurchase_batches%rowtype;
  c public.companies%rowtype; m public.merchants%rowtype; inv public.prepurchase_tax_invoices%rowtype;
  v_tax text; v_total int; v_vat int; v_id uuid;
begin
  if p_batch_id is null then raise exception 'PREPURCHASE_BATCH_NOT_FOUND' using errcode = 'P0001'; end if;
  select * into u from public.app_users where id = p_actor_id;
  if not found or u.status <> 'active' or u.role <> 'company_admin' or u.company_id is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select * into b from public.merchant_company_prepurchase_batches
   where id = p_batch_id and company_id = u.company_id for update;
  if not found then raise exception 'PREPURCHASE_BATCH_NOT_FOUND' using errcode = 'P0001'; end if;
  select * into inv from public.prepurchase_tax_invoices where batch_id = b.id;
  if found then
    return jsonb_build_object('id', inv.id, 'status', inv.status, 'idempotent', true);
  end if;
  -- A purchase paid by card already has its card slip.
  if exists (select 1 from public.company_prepurchase_orders o join public.payment_orders p on p.id = o.order_id
              where o.batch_id = b.id and upper(coalesce(p.payment_method, '')) <> 'BANK') then
    raise exception 'CARD_PAYMENT_NO_TAX_INVOICE' using errcode = 'P0001';
  end if;
  select tax_type into v_tax from public.merchant_companies where merchant_id = b.merchant_id and company_id = b.company_id;
  if v_tax is null or v_tax not in ('taxable', 'tax_free') then
    raise exception 'TAX_TYPE_UNCLASSIFIED' using errcode = 'P0001';
  end if;
  select * into c from public.companies where id = b.company_id;
  select * into m from public.merchants where id = b.merchant_id;
  if nullif(btrim(c.biz_reg_no),'') is null or nullif(btrim(c.name),'') is null or nullif(btrim(c.representative_name),'') is null
    or nullif(btrim(c.address),'') is null or nullif(btrim(c.business_type),'') is null or nullif(btrim(c.business_item),'') is null
    or nullif(btrim(c.tax_invoice_email),'') is null or nullif(btrim(c.contact_name),'') is null or nullif(btrim(c.contact_phone),'') is null
    then raise exception 'BUSINESS_PROFILE_INCOMPLETE' using errcode = 'P0001'; end if;
  if nullif(btrim(m.biz_reg_no),'') is null or nullif(btrim(m.name),'') is null or nullif(btrim(m.representative_name),'') is null
    or nullif(btrim(m.address),'') is null or nullif(btrim(m.business_type),'') is null or nullif(btrim(m.business_item),'') is null
    or nullif(btrim(m.tax_invoice_email),'') is null or nullif(btrim(m.owner_phone),'') is null
    then raise exception 'SUPPLIER_PROFILE_INCOMPLETE' using errcode = 'P0001'; end if;
  if b.total_amount <= 0 or b.total_amount > 2000000000 then
    raise exception 'PREPURCHASE_AMOUNT_INVALID' using errcode = 'P0001';
  end if;
  v_total := b.total_amount::int;
  -- The purchase price includes VAT (the same split as a settlement).
  v_vat := case when v_tax = 'taxable' then v_total - round(v_total / 1.1)::int else 0 end;
  v_id := gen_random_uuid();
  insert into public.prepurchase_tax_invoices(id, batch_id, company_id, merchant_id, invoicer_mgt_key, tax_type, write_date,
    supply_amount, vat_amount, total_amount, supplier_snapshot, recipient_snapshot, requested_by)
  values (v_id, b.id, b.company_id, b.merchant_id, public.popbill_management_key(v_id), v_tax,
    (b.purchased_at at time zone 'Asia/Seoul')::date, v_total - v_vat, v_vat, v_total,
    jsonb_build_object('registration_number',m.biz_reg_no,'name',m.name,'representative',m.representative_name,'address',m.address,
      'business_type',m.business_type,'business_item',m.business_item,'tax_email',m.tax_invoice_email,'contact_phone',m.owner_phone),
    jsonb_build_object('registration_number',c.biz_reg_no,'name',c.name,'representative',c.representative_name,'address',c.address,
      'business_type',c.business_type,'business_item',c.business_item,'tax_email',c.tax_invoice_email,'contact_name',c.contact_name,'contact_phone',c.contact_phone),
    u.id)
  returning * into inv;
  return jsonb_build_object('id', inv.id, 'status', inv.status, 'idempotent', false);
end $$;
revoke all on function public.company_request_prepurchase_tax_invoice(uuid, uuid) from public, anon, authenticated;
grant execute on function public.company_request_prepurchase_tax_invoice(uuid, uuid) to service_role;

-- 2. The restaurant takes the one attempt to issue -------------------------------------------------------
create or replace function public.merchant_claim_prepurchase_tax_invoice_issue(p_actor_id uuid, p_merchant_id uuid, p_invoice_id uuid)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare inv public.prepurchase_tax_invoices%rowtype; tok uuid; v_now timestamptz := clock_timestamp();
begin
  if p_invoice_id is null then raise exception 'TAX_INVOICE_NOT_FOUND' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.app_users u where u.id = p_actor_id and u.status = 'active' and u.role = 'merchant_admin'
      and (u.merchant_id = p_merchant_id or exists (select 1 from public.merchant_admins ma where ma.user_id = u.id and ma.merchant_id = p_merchant_id))) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select * into inv from public.prepurchase_tax_invoices where id = p_invoice_id and merchant_id = p_merchant_id for update;
  if not found then raise exception 'TAX_INVOICE_NOT_FOUND' using errcode = 'P0001'; end if;
  if inv.status = 'issued' then
    return jsonb_build_object('action', 'already_issued', 'tax_invoice', to_jsonb(inv), 'attempt_token', null);
  end if;
  if inv.status = 'issuing' then
    -- An attempt that may still be talking to the provider is left alone.
    if inv.issue_lease_expires_at is not null and inv.issue_lease_expires_at > v_now then
      raise exception 'ISSUE_ATTEMPT_CONFLICT' using errcode = 'P0001';
    end if;
    -- An earlier attempt did not report back: its outcome is checked with the provider before anything is sent again.
    return jsonb_build_object('action', 'reconcile', 'tax_invoice', to_jsonb(inv), 'attempt_token', inv.issue_attempt_token);
  end if;
  tok := gen_random_uuid();
  update public.prepurchase_tax_invoices set status = 'issuing', issue_attempt_token = tok,
    issue_lease_expires_at = v_now + interval '5 minutes', reconciliation_required_at = null,
    failure_code = null, failure_message = null, failed_at = null, updated_at = v_now
   where id = inv.id returning * into inv;
  return jsonb_build_object('action', 'issue', 'tax_invoice', to_jsonb(inv), 'attempt_token', tok);
end $$;
revoke all on function public.merchant_claim_prepurchase_tax_invoice_issue(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.merchant_claim_prepurchase_tax_invoice_issue(uuid, uuid, uuid) to service_role;

-- 3. ... and records how it ended ----------------------------------------------------------------------
create or replace function public.merchant_finalize_prepurchase_tax_invoice_issue(
  p_actor_id uuid, p_merchant_id uuid, p_invoice_id uuid, p_attempt_token uuid, p_outcome text,
  p_failure_code text default null, p_failure_message text default null
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare inv public.prepurchase_tax_invoices%rowtype; v_now timestamptz := clock_timestamp();
begin
  if p_outcome is null or p_outcome not in ('success', 'rejected', 'not_sent', 'reconciliation_required') then
    raise exception 'INVALID_ISSUE_OUTCOME' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.app_users u where u.id = p_actor_id and u.status = 'active' and u.role = 'merchant_admin'
      and (u.merchant_id = p_merchant_id or exists (select 1 from public.merchant_admins ma where ma.user_id = u.id and ma.merchant_id = p_merchant_id))) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select * into inv from public.prepurchase_tax_invoices where id = p_invoice_id and merchant_id = p_merchant_id for update;
  if not found then raise exception 'TAX_INVOICE_NOT_FOUND' using errcode = 'P0001'; end if;
  if inv.status <> 'issuing' or p_attempt_token is null or inv.issue_attempt_token is distinct from p_attempt_token then
    raise exception 'ISSUE_ATTEMPT_CONFLICT' using errcode = 'P0001';
  end if;
  if p_outcome = 'success' then
    update public.prepurchase_tax_invoices set status = 'issued', issued_by = p_actor_id, issued_at = v_now,
      issue_attempt_token = null, issue_lease_expires_at = null, reconciliation_required_at = null, updated_at = v_now
     where id = inv.id returning * into inv;
  elsif p_outcome = 'rejected' then
    update public.prepurchase_tax_invoices set status = 'failed', failure_code = left(coalesce(p_failure_code, 'POPBILL_ISSUE_REJECTED'), 80),
      failure_message = left(p_failure_message, 300), failed_at = v_now,
      issue_attempt_token = null, issue_lease_expires_at = null, updated_at = v_now
     where id = inv.id returning * into inv;
  elsif p_outcome = 'not_sent' then
    -- The provider has no document under this key: the request is open again.
    update public.prepurchase_tax_invoices set status = 'requested', issue_attempt_token = null, issue_lease_expires_at = null,
      reconciliation_required_at = null, updated_at = v_now
     where id = inv.id returning * into inv;
  else
    update public.prepurchase_tax_invoices set reconciliation_required_at = v_now, updated_at = v_now
     where id = inv.id returning * into inv;
  end if;
  return jsonb_build_object('id', inv.id, 'status', inv.status);
end $$;
revoke all on function public.merchant_finalize_prepurchase_tax_invoice_issue(uuid, uuid, uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.merchant_finalize_prepurchase_tax_invoice_issue(uuid, uuid, uuid, uuid, text, text, text) to service_role;

notify pgrst, 'reload schema';
