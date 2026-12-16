-- 0093 Refund of a prepaid purchase the company paid through the payment provider.
--
-- The company asks (선구매 현황 → 환불 요청), the restaurant approves and the provider cancels the payment.
-- Only a purchase with every ticket unused and no tax invoice request can be refunded, in full.
--
-- The provider steps reuse the existing refund_requests machinery untouched (attempt started → provider
-- success → finalize / fail). What is new: the request, the claim for this order kind, and one trigger that
-- keeps the tickets in step with the order (held while the refund runs, removed when it completes, given
-- back when it fails). Additive only. Run after 0092. Safe to run twice.

alter table public.company_prepurchase_orders
  add column if not exists refund_requested_at timestamptz,
  add column if not exists refund_requested_by uuid references public.app_users(id) on delete set null,
  add column if not exists refund_reason text,
  add column if not exists refund_rejected_at timestamptz,
  add column if not exists refund_rejected_reason text,
  add column if not exists refund_hold_at timestamptz,
  add column if not exists refunded_at timestamptz;

-- 1. The company asks (or withdraws) ------------------------------------------------------------------
create or replace function public.company_request_prepurchase_refund(p_actor_id uuid, p_order_id text, p_reason text)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare u public.app_users%rowtype; o public.payment_orders%rowtype; d public.company_prepurchase_orders%rowtype;
  b public.merchant_company_prepurchase_batches%rowtype;
begin
  if p_reason is null or length(btrim(p_reason)) < 2 then raise exception 'REASON_REQUIRED' using errcode = 'P0001'; end if;
  select * into u from public.app_users where id = p_actor_id;
  if not found or u.status <> 'active' or u.role <> 'company_admin' or u.company_id is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select * into o from public.payment_orders
   where order_id = p_order_id and company_id = u.company_id and pay_type = 'prepurchase' for update;
  if not found then raise exception 'ORDER_NOT_FOUND' using errcode = 'P0001'; end if;
  select * into d from public.company_prepurchase_orders where order_id = o.id for update;
  if not found then raise exception 'ORDER_NOT_FOUND' using errcode = 'P0001'; end if;
  if d.refund_requested_at is not null and o.status in ('done', 'refund_processing') then
    return jsonb_build_object('order_id', o.order_id, 'requested_at', d.refund_requested_at, 'idempotent', true);
  end if;
  if o.status <> 'done' or d.batch_id is null then raise exception 'ORDER_NOT_REFUNDABLE' using errcode = 'P0001'; end if;
  select * into b from public.merchant_company_prepurchase_batches where id = d.batch_id for update;
  if not found or b.remaining_quantity <> b.purchase_quantity
     or exists (select 1 from public.merchant_company_prepurchase_consumptions c where c.batch_id = b.id) then
    raise exception 'PREPURCHASE_ALREADY_USED' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.prepurchase_tax_invoices i where i.batch_id = b.id) then
    raise exception 'TAX_INVOICE_EXISTS' using errcode = 'P0001';
  end if;
  update public.company_prepurchase_orders set refund_requested_at = clock_timestamp(), refund_requested_by = u.id,
    refund_reason = left(btrim(p_reason), 200), refund_rejected_at = null, refund_rejected_reason = null
   where order_id = o.id returning * into d;
  return jsonb_build_object('order_id', o.order_id, 'requested_at', d.refund_requested_at, 'idempotent', false);
end $$;

create or replace function public.company_withdraw_prepurchase_refund(p_actor_id uuid, p_order_id text)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare u public.app_users%rowtype; o public.payment_orders%rowtype;
begin
  if p_order_id is null then raise exception 'ORDER_NOT_FOUND' using errcode = 'P0001'; end if;
  select * into u from public.app_users where id = p_actor_id;
  if not found or u.status <> 'active' or u.role <> 'company_admin' or u.company_id is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select * into o from public.payment_orders
   where order_id = p_order_id and company_id = u.company_id and pay_type = 'prepurchase' for update;
  if not found then raise exception 'ORDER_NOT_FOUND' using errcode = 'P0001'; end if;
  if o.status <> 'done' then raise exception 'REFUND_IN_PROGRESS' using errcode = 'P0001'; end if;
  update public.company_prepurchase_orders set refund_requested_at = null, refund_requested_by = null, refund_reason = null
   where order_id = o.id and refund_requested_at is not null;
  return jsonb_build_object('order_id', o.order_id, 'withdrawn', found);
end $$;

-- 2. The restaurant says no ---------------------------------------------------------------------------
create or replace function public.merchant_reject_prepurchase_refund(p_actor_id uuid, p_merchant_id uuid, p_order_id text, p_reason text)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare o public.payment_orders%rowtype;
begin
  if p_reason is null or length(btrim(p_reason)) < 2 then raise exception 'REASON_REQUIRED' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.app_users u where u.id = p_actor_id and u.status = 'active' and u.role = 'merchant_admin'
      and (u.merchant_id = p_merchant_id or exists (select 1 from public.merchant_admins ma where ma.user_id = u.id and ma.merchant_id = p_merchant_id))) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select * into o from public.payment_orders
   where order_id = p_order_id and merchant_id = p_merchant_id and pay_type = 'prepurchase' for update;
  if not found then raise exception 'ORDER_NOT_FOUND' using errcode = 'P0001'; end if;
  if o.status <> 'done' then raise exception 'REFUND_IN_PROGRESS' using errcode = 'P0001'; end if;
  update public.company_prepurchase_orders set refund_requested_at = null, refund_requested_by = null,
    refund_rejected_at = clock_timestamp(), refund_rejected_reason = left(btrim(p_reason), 200)
   where order_id = o.id and refund_requested_at is not null;
  if not found then raise exception 'REFUND_NOT_REQUESTED' using errcode = 'P0001'; end if;
  return jsonb_build_object('order_id', o.order_id, 'rejected', true);
end $$;

-- 3. The restaurant approves: the claim for this order kind ----------------------------------------------
-- Returns the same shape as claim_purchase_order_refund, so the provider steps that follow are the existing ones.
create or replace function public.claim_company_prepurchase_refund(p_actor_id uuid, p_merchant_id uuid, p_order_id text)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare o public.payment_orders%rowtype; d public.company_prepurchase_orders%rowtype;
  b public.merchant_company_prepurchase_batches%rowtype; r public.refund_requests%rowtype; new_token uuid;
begin
  if p_order_id is null then raise exception 'ORDER_NOT_FOUND' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.app_users u where u.id = p_actor_id and u.status = 'active' and u.role = 'merchant_admin'
      and (u.merchant_id = p_merchant_id or exists (select 1 from public.merchant_admins ma where ma.user_id = u.id and ma.merchant_id = p_merchant_id))) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select * into o from public.payment_orders
   where order_id = p_order_id and merchant_id = p_merchant_id and pay_type = 'prepurchase' for update;
  if not found then raise exception 'ORDER_NOT_FOUND' using errcode = 'P0001'; end if;
  select * into d from public.company_prepurchase_orders where order_id = o.id for update;
  if not found then raise exception 'ORDER_NOT_FOUND' using errcode = 'P0001'; end if;

  -- A refund already under way: never start a second provider cancellation.
  select * into r from public.refund_requests where order_id = o.id
     and status in ('processing', 'provider_in_flight', 'provider_succeeded', 'reconciliation_required', 'completed') for update;
  if found then
    if r.status in ('provider_in_flight', 'reconciliation_required') then
      return jsonb_build_object('refund_request_id', r.id, 'order_id', o.order_id, 'provider_payment_key', o.provider_payment_key,
        'payment_method', o.payment_method, 'refund_amount', r.refund_amount, 'provider_succeeded', false, 'acquired', false,
        'processing_token', null, 'error_code', case when r.status = 'provider_in_flight'
          then 'REFUND_PROVIDER_ATTEMPT_IN_FLIGHT' else 'REFUND_RECONCILIATION_REQUIRED' end, 'duplicate', true);
    elsif r.status = 'processing' and r.lease_expires_at > now() then
      return jsonb_build_object('refund_request_id', r.id, 'order_id', o.order_id, 'provider_payment_key', o.provider_payment_key,
        'payment_method', o.payment_method, 'refund_amount', r.refund_amount, 'provider_succeeded', false, 'acquired', false,
        'processing_token', null, 'error_code', 'REFUND_IN_PROGRESS', 'duplicate', true);
    elsif r.status = 'processing' then
      new_token := gen_random_uuid();
      update public.refund_requests set processing_token = new_token, lease_expires_at = now() + interval '5 minutes', updated_at = now()
       where id = r.id returning * into r;
    end if;
    return jsonb_build_object('refund_request_id', r.id, 'order_id', o.order_id, 'provider_payment_key', o.provider_payment_key,
      'payment_method', o.payment_method, 'refund_amount', r.refund_amount,
      'provider_succeeded', r.status in ('provider_succeeded', 'completed'), 'acquired', r.status = 'processing',
      'processing_token', case when r.status = 'processing' then r.processing_token else null end, 'duplicate', true);
  end if;

  if o.status <> 'done' or d.batch_id is null then raise exception 'ORDER_NOT_REFUNDABLE' using errcode = 'P0001'; end if;
  if d.refund_requested_at is null then raise exception 'REFUND_NOT_REQUESTED' using errcode = 'P0001'; end if;
  if o.provider_payment_key is null or nullif(btrim(coalesce(o.payment_method, '')), '') is null then
    raise exception 'PAYMENT_KEY_MISSING' using errcode = 'P0001';
  end if;
  select * into b from public.merchant_company_prepurchase_batches where id = d.batch_id for update;
  if not found or b.remaining_quantity <> b.purchase_quantity
     or exists (select 1 from public.merchant_company_prepurchase_consumptions c where c.batch_id = b.id) then
    raise exception 'PREPURCHASE_ALREADY_USED' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.prepurchase_tax_invoices i where i.batch_id = b.id) then
    raise exception 'TAX_INVOICE_EXISTS' using errcode = 'P0001';
  end if;
  -- Hold the tickets: nothing can be eaten with them while the money is on its way back.
  update public.merchant_company_prepurchase_batches set remaining_quantity = 0 where id = b.id;
  update public.company_prepurchase_orders set refund_hold_at = clock_timestamp() where order_id = o.id;
  new_token := gen_random_uuid();
  insert into public.refund_requests(order_id, merchant_id, user_id, requested_by, status, refund_amount, point_amount,
    refunded_voucher_count, forfeited_voucher_count, processing_token, lease_expires_at)
  values (o.id, p_merchant_id, o.user_id, p_actor_id, 'processing', o.amount, 0, 0, 0, new_token, now() + interval '5 minutes')
  returning * into r;
  update public.payment_orders set status = 'refund_processing', updated_at = now() where id = o.id;
  return jsonb_build_object('refund_request_id', r.id, 'order_id', o.order_id, 'provider_payment_key', o.provider_payment_key,
    'payment_method', o.payment_method, 'refund_amount', o.amount, 'provider_succeeded', false, 'acquired', true,
    'processing_token', new_token, 'duplicate', false);
end $$;

-- 4. The tickets follow the order ----------------------------------------------------------------------
create or replace function public.sync_company_prepurchase_refund() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
declare d public.company_prepurchase_orders%rowtype; v_batch uuid;
begin
  select * into d from public.company_prepurchase_orders where order_id = new.id for update;
  if not found or d.refund_hold_at is null or d.batch_id is null then return new; end if;
  if new.status = 'refunded' then
    -- Refund completed: the held tickets go. The order and this row keep the history.
    v_batch := d.batch_id;
    update public.company_prepurchase_orders set batch_id = null, refunded_at = clock_timestamp(), refund_hold_at = null
     where order_id = new.id;
    delete from public.merchant_company_prepurchase_batches where id = v_batch;
  elsif new.status = 'done' then
    -- Refund failed at the provider: the tickets are usable again and the request stays open for another try.
    update public.merchant_company_prepurchase_batches set remaining_quantity = purchase_quantity where id = d.batch_id;
    update public.company_prepurchase_orders set refund_hold_at = null where order_id = new.id;
  end if;
  return new;
end $$;
drop trigger if exists trg_company_prepurchase_refund_sync on public.payment_orders;
create trigger trg_company_prepurchase_refund_sync
  after update of status on public.payment_orders
  for each row when (new.pay_type = 'prepurchase' and old.status = 'refund_processing' and new.status in ('refunded', 'done'))
  execute function public.sync_company_prepurchase_refund();

-- 5. No tax invoice for a purchase that is being refunded -------------------------------------------------
do $$
declare src text; anchor text; hits int;
begin
  select pg_get_functiondef(p.oid) into src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'company_request_prepurchase_tax_invoice';
  if src is null then raise exception 'company_request_prepurchase_tax_invoice is missing (run 0092 first)'; end if;
  if position('REFUND_REQUESTED' in src) = 0 then
    anchor := '  -- A purchase paid by card already has its card slip.';
    hits := (length(src) - length(replace(src, anchor, ''))) / length(anchor);
    if hits <> 1 then raise exception 'company_request_prepurchase_tax_invoice: anchor found % times', hits; end if;
    execute replace(src, anchor,
      '  if exists (select 1 from public.company_prepurchase_orders o where o.batch_id = b.id' || chr(10)
      || '              and (o.refund_requested_at is not null or o.refund_hold_at is not null)) then' || chr(10)
      || '    raise exception ''REFUND_REQUESTED'' using errcode = ''P0001'';' || chr(10)
      || '  end if;' || chr(10) || anchor);
  end if;
end $$;

revoke all on function public.company_request_prepurchase_refund(uuid, text, text) from public, anon, authenticated;
revoke all on function public.company_withdraw_prepurchase_refund(uuid, text) from public, anon, authenticated;
revoke all on function public.merchant_reject_prepurchase_refund(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.claim_company_prepurchase_refund(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.sync_company_prepurchase_refund() from public, anon, authenticated;
grant execute on function public.company_request_prepurchase_refund(uuid, text, text) to service_role;
grant execute on function public.company_withdraw_prepurchase_refund(uuid, text) to service_role;
grant execute on function public.merchant_reject_prepurchase_refund(uuid, uuid, text, text) to service_role;
grant execute on function public.claim_company_prepurchase_refund(uuid, uuid, text) to service_role;

notify pgrst, 'reload schema';
