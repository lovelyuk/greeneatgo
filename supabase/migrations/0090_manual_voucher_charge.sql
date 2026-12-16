-- 0090: 식권충전 (manual voucher charge by a restaurant admin).
--
-- A restaurant admin puts vouchers into a member's wallet by hand, either paid
-- (money taken by the restaurant in cash or by transfer) or free (service).
-- A charge is an ordinary voucher order that never went through the payment
-- provider: pay_type 'voucher', status 'done', payment_method 'MANUAL_PAID' or
-- 'MANUAL_FREE', no provider_payment_key. Who did it and why sits in
-- provider_response -> 'manual'. Its vouchers are used like any other voucher
-- (consume_voucher is untouched).
--   paid: amount = quantity x unit price, vouchers carry that price.
--   free: amount 0, vouchers carry price 0 (a meal with them is worth 0).
-- Taking a charge back is possible only while every voucher of it is unused:
-- the vouchers become 'refunded' and the order 'canceled'.
--
-- Additive and safe to run before the server deploy. Safe to run twice.

-- 1. Let a free manual charge be a voucher order with amount 0 -----------------------------------
do $$
declare def text; inner_expr text;
begin
  select pg_get_constraintdef(oid) into def from pg_constraint
   where conrelid = 'public.payment_orders'::regclass and conname = 'payment_orders_voucher_columns_check';
  if def is null then raise exception 'payment_orders_voucher_columns_check is missing'; end if;
  if position('MANUAL_FREE' in def) = 0 then
    inner_expr := regexp_replace(def, '^CHECK \((.*)\)$', '\1');
    execute 'alter table public.payment_orders drop constraint payment_orders_voucher_columns_check';
    execute 'alter table public.payment_orders add constraint payment_orders_voucher_columns_check check (('
      || inner_expr || ') or (pay_type = ''voucher'' and payment_method = ''MANUAL_FREE'' and product_id is null'
      || ' and voucher_product_id is not null and voucher_count > 0 and voucher_purchase_price = 0 and amount = 0'
      || ' and company_id is null and point_amount = 0 and total_employee_burden is null'
      || ' and paid_voucher_count = voucher_count and bonus_voucher_count = 0))';
  end if;

  select pg_get_constraintdef(oid) into def from pg_constraint
   where conrelid = 'public.payment_orders'::regclass and conname = 'payment_orders_coupon_pricing_snapshot_check';
  if def is null then raise exception 'payment_orders_coupon_pricing_snapshot_check is missing'; end if;
  if position('MANUAL_FREE' in def) = 0 then
    inner_expr := regexp_replace(def, '^CHECK \((.*)\)$', '\1');
    execute 'alter table public.payment_orders drop constraint payment_orders_coupon_pricing_snapshot_check';
    execute 'alter table public.payment_orders add constraint payment_orders_coupon_pricing_snapshot_check check (('
      || inner_expr || ') or (pay_type = ''voucher'' and payment_method = ''MANUAL_FREE'' and gross_amount = 0 and amount = 0'
      || ' and coupon_id is null and coupon_discount_amount = 0 and coupon_snapshot is null and requested_point_amount = 0))';
  end if;
end $$;

-- 2. Charge ------------------------------------------------------------------------------------
create or replace function public.merchant_manual_voucher_charge(
  p_actor_id uuid, p_merchant_id uuid, p_user_id uuid, p_product_id uuid,
  p_quantity int, p_kind text, p_unit_price int, p_memo text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare
  actor public.app_users%rowtype; member public.app_users%rowtype; product public.voucher_products%rowtype;
  o public.payment_orders%rowtype; m_name text; v_order_id text; v_amount int; v_unit int; v_balance int;
begin
  if p_quantity is null or p_quantity < 1 or p_quantity > 100 then
    raise exception 'INVALID_QUANTITY' using errcode = 'P0001';
  end if;
  if p_kind is null or p_kind not in ('paid', 'free') then raise exception 'INVALID_CHARGE_KIND' using errcode = 'P0001'; end if;
  if p_kind = 'paid' and (p_unit_price is null or p_unit_price < 1 or p_unit_price > 1000000) then
    raise exception 'INVALID_UNIT_PRICE' using errcode = 'P0001';
  end if;
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then raise exception 'INVALID_IDEMPOTENCY_KEY' using errcode = 'P0001'; end if;
  v_unit := case when p_kind = 'paid' then p_unit_price else 0 end;
  v_amount := v_unit * p_quantity;
  v_order_id := 'GE-M-' || upper(substr(md5(p_merchant_id::text || ':' || p_idempotency_key), 1, 20));

  select * into actor from public.app_users where id = p_actor_id;
  if not found or actor.role <> 'merchant_admin' or actor.status <> 'active' then raise exception 'FORBIDDEN' using errcode = 'P0001'; end if;
  if actor.merchant_id is distinct from p_merchant_id and not exists (
       select 1 from public.merchant_admins where user_id = p_actor_id and merchant_id = p_merchant_id) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select name into m_name from public.merchants where id = p_merchant_id;
  if not found then raise exception 'MERCHANT_NOT_FOUND' using errcode = 'P0001'; end if;

  -- Same queue as consuming and refunding this member's ordinary vouchers at this restaurant.
  perform pg_advisory_xact_lock(hashtextextended('voucher-refund-queue:' || p_user_id::text || ':ordinary:' || p_merchant_id::text, 0));
  select * into o from public.payment_orders where order_id = v_order_id;
  if found then
    if o.user_id <> p_user_id or o.merchant_id <> p_merchant_id or o.voucher_count <> p_quantity or o.amount <> v_amount
       or o.payment_method <> (case when p_kind = 'paid' then 'MANUAL_PAID' else 'MANUAL_FREE' end) then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'P0001';
    end if;
    select count(*) into v_balance from public.vouchers v join public.payment_orders po on po.id = v.order_id
     where v.user_id = p_user_id and v.company_id is null and v.merchant_id = p_merchant_id and v.status = 'unused'
       and po.status = 'done' and po.pay_type = 'voucher';
    return jsonb_build_object('order_id', o.order_id, 'id', o.id, 'quantity', o.voucher_count, 'amount', o.amount,
      'kind', p_kind, 'balance', v_balance, 'duplicate', true, 'created_at', o.created_at);
  end if;

  select * into member from public.app_users where id = p_user_id for share;
  if not found or member.status <> 'active' or member.role not in ('customer', 'employee') then
    raise exception 'MEMBER_NOT_FOUND' using errcode = 'P0001';
  end if;
  select * into product from public.voucher_products where id = p_product_id and merchant_id = p_merchant_id and deleted_at is null;
  if not found then raise exception 'PRODUCT_NOT_FOUND' using errcode = 'P0001'; end if;

  insert into public.payment_orders(
    order_id, checkout_token, user_id, merchant_id, merchant_name, product_name, amount, status, pay_type,
    voucher_product_id, voucher_count, voucher_purchase_price, fulfilled_at, paid_voucher_count, bonus_voucher_count,
    payment_method, provider_response, approved_at, gross_amount, requested_point_amount)
  values (
    v_order_id, 'manual-' || replace(gen_random_uuid()::text, '-', ''), p_user_id, p_merchant_id, m_name,
    case when p_kind = 'paid' then '식권 수기 충전' else '식권 무료 지급' end, v_amount, 'done', 'voucher',
    product.id, p_quantity, v_unit, now(), p_quantity, 0,
    case when p_kind = 'paid' then 'MANUAL_PAID' else 'MANUAL_FREE' end,
    jsonb_build_object('manual', jsonb_build_object('kind', p_kind, 'charged_by', p_actor_id, 'unit_price', v_unit,
      'memo', nullif(btrim(coalesce(p_memo, '')), ''))),
    now(), v_amount, 0)
  returning * into o;

  insert into public.vouchers(user_id, merchant_id, product_id, order_id, issue_index, purchase_price, purchase_price_won, purchased_at, tax_type)
  select p_user_id, p_merchant_id, product.id, o.id, n, v_unit, v_unit, o.approved_at, o.tax_type
  from generate_series(1, p_quantity) n;

  select count(*) into v_balance from public.vouchers v join public.payment_orders po on po.id = v.order_id
   where v.user_id = p_user_id and v.company_id is null and v.merchant_id = p_merchant_id and v.status = 'unused'
     and po.status = 'done' and po.pay_type = 'voucher';
  return jsonb_build_object('order_id', o.order_id, 'id', o.id, 'quantity', o.voucher_count, 'amount', o.amount,
    'kind', p_kind, 'balance', v_balance, 'duplicate', false, 'created_at', o.created_at);
end $$;
revoke all on function public.merchant_manual_voucher_charge(uuid, uuid, uuid, uuid, int, text, int, text, text) from public, anon, authenticated;
grant execute on function public.merchant_manual_voucher_charge(uuid, uuid, uuid, uuid, int, text, int, text, text) to service_role;

-- 3. Take a charge back (only while none of its vouchers was used) -------------------------------
create or replace function public.merchant_revoke_manual_voucher_charge(
  p_actor_id uuid, p_merchant_id uuid, p_order_id text, p_reason text
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare actor public.app_users%rowtype; o public.payment_orders%rowtype; v_used int; v_balance int;
begin
  if p_reason is null or char_length(btrim(p_reason)) < 2 then raise exception 'REASON_REQUIRED' using errcode = 'P0001'; end if;
  select * into actor from public.app_users where id = p_actor_id;
  if not found or actor.role <> 'merchant_admin' or actor.status <> 'active' then raise exception 'FORBIDDEN' using errcode = 'P0001'; end if;
  if actor.merchant_id is distinct from p_merchant_id and not exists (
       select 1 from public.merchant_admins where user_id = p_actor_id and merchant_id = p_merchant_id) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select * into o from public.payment_orders where order_id = p_order_id and merchant_id = p_merchant_id;
  if not found or o.payment_method is null or o.payment_method not in ('MANUAL_PAID', 'MANUAL_FREE') then
    raise exception 'MANUAL_CHARGE_NOT_FOUND' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('voucher-refund-queue:' || o.user_id::text || ':ordinary:' || o.merchant_id::text, 0));
  select * into o from public.payment_orders where id = o.id for update;
  if o.status = 'canceled' then
    return jsonb_build_object('order_id', o.order_id, 'revoked', true, 'duplicate', true);
  end if;
  if o.status <> 'done' then raise exception 'MANUAL_CHARGE_NOT_FOUND' using errcode = 'P0001'; end if;
  select count(*) into v_used from public.vouchers where order_id = o.id and status <> 'unused';
  if v_used > 0 then raise exception 'MANUAL_CHARGE_ALREADY_USED' using errcode = 'P0001'; end if;

  update public.vouchers set status = 'refunded' where order_id = o.id and status = 'unused';
  update public.payment_orders set status = 'canceled', updated_at = now(),
    provider_response = coalesce(provider_response, '{}'::jsonb) || jsonb_build_object('manual_revoked',
      jsonb_build_object('revoked_by', p_actor_id, 'revoked_at', now(), 'reason', btrim(p_reason)))
   where id = o.id;
  select count(*) into v_balance from public.vouchers v join public.payment_orders po on po.id = v.order_id
   where v.user_id = o.user_id and v.company_id is null and v.merchant_id = o.merchant_id and v.status = 'unused'
     and po.status = 'done' and po.pay_type = 'voucher';
  return jsonb_build_object('order_id', o.order_id, 'revoked', true, 'duplicate', false, 'balance', v_balance);
end $$;
revoke all on function public.merchant_revoke_manual_voucher_charge(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.merchant_revoke_manual_voucher_charge(uuid, uuid, text, text) to service_role;

notify pgrst, 'reload schema';
