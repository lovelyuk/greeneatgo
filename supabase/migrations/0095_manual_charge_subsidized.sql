-- 0095: 식권충전 for an employee of a subsidized company puts COMPANY (subsidy) vouchers.
--
-- Before: a manual charge (0090) always made personal vouchers (pay_type 'voucher',
-- vouchers.company_id null). An employee of a company with an active subsidy contract at
-- this restaurant pays at the counter with consume_subsidized_voucher, which only takes
-- company vouchers, so the personal ones showed in the app but the QR said "no voucher".
--
-- After: when the member is an active employee whose company has an active subsidy
-- contract here (merchant_companies.status 'active' and subsidy_enabled - the same test
-- consume_subsidized_voucher makes), the charge is a subsidized order:
--   pay_type 'subsidized', company_id = the employee's company, the contract's
--   company_subsidy_amount / restaurant_subsidy_amount per voucher (order and vouchers),
--   vouchers.company_id = the company.
--   paid: the employee paid unit x quantity to the restaurant (total_employee_burden = amount).
--   free: the employee paid nothing (total_employee_burden = amount = 0).
-- The vouchers are therefore billed to the company exactly like a bought subsidized
-- voucher: trg_voucher_subsidy_charge (0080) writes one charge row of the company subsidy
-- per voucher at issue, and taking the charge back marks the vouchers 'refunded', so
-- trg_voucher_subsidy_charge_reversal (0080) reverses those charges.
-- Intended use: an employee hands back bought vouchers (the refund reverses their company
-- charge) and the restaurant puts the same number back in.
--
-- Members of ledger companies and individual members keep personal vouchers (unchanged).
-- Additive and safe to run before the server deploy (the server only shows the mode).
-- Safe to run twice.

-- 1. Let a free manual charge be a subsidized order with employee burden 0 -----------------------
do $$
declare def text; inner_expr text;
  marker constant text := '(pay_type = ''subsidized''::text) AND (payment_method = ''MANUAL_FREE''::text)';
begin
  select pg_get_constraintdef(oid) into def from pg_constraint
   where conrelid = 'public.payment_orders'::regclass and conname = 'payment_orders_voucher_columns_check';
  if def is null then raise exception 'payment_orders_voucher_columns_check is missing'; end if;
  if position(marker in def) = 0 then
    inner_expr := regexp_replace(def, '^CHECK \((.*)\)$', '\1');
    execute 'alter table public.payment_orders drop constraint payment_orders_voucher_columns_check';
    execute 'alter table public.payment_orders add constraint payment_orders_voucher_columns_check check (('
      || inner_expr || ') or (pay_type = ''subsidized'' and payment_method = ''MANUAL_FREE'' and product_id is null'
      || ' and voucher_product_id is not null and voucher_count > 0 and paid_voucher_count = voucher_count and bonus_voucher_count = 0'
      || ' and company_id is not null and company_subsidy_amount >= 0 and restaurant_subsidy_amount >= 0'
      || ' and total_employee_burden = 0 and amount = 0 and point_amount = 0 and voucher_purchase_price = 0))';
  end if;

  select pg_get_constraintdef(oid) into def from pg_constraint
   where conrelid = 'public.payment_orders'::regclass and conname = 'payment_orders_coupon_pricing_snapshot_check';
  if def is null then raise exception 'payment_orders_coupon_pricing_snapshot_check is missing'; end if;
  if position(marker in def) = 0 then
    inner_expr := regexp_replace(def, '^CHECK \((.*)\)$', '\1');
    execute 'alter table public.payment_orders drop constraint payment_orders_coupon_pricing_snapshot_check';
    execute 'alter table public.payment_orders add constraint payment_orders_coupon_pricing_snapshot_check check (('
      || inner_expr || ') or (pay_type = ''subsidized'' and payment_method = ''MANUAL_FREE'' and gross_amount = 0 and amount = 0'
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
  o public.payment_orders%rowtype; contract public.merchant_companies%rowtype; m_name text; v_order_id text;
  v_amount int; v_unit int; v_balance int; v_company uuid; v_memo text;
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
  v_memo := nullif(btrim(coalesce(p_memo, '')), '');

  select * into actor from public.app_users where id = p_actor_id;
  if not found or actor.role <> 'merchant_admin' or actor.status <> 'active' then raise exception 'FORBIDDEN' using errcode = 'P0001'; end if;
  if actor.merchant_id is distinct from p_merchant_id and not exists (
       select 1 from public.merchant_admins where user_id = p_actor_id and merchant_id = p_merchant_id) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select name into m_name from public.merchants where id = p_merchant_id;
  if not found then raise exception 'MERCHANT_NOT_FOUND' using errcode = 'P0001'; end if;

  -- 0095: company vouchers for an employee of a company with an active subsidy contract here.
  select * into member from public.app_users where id = p_user_id;
  if found and member.role = 'employee' and member.company_id is not null then
    select * into contract from public.merchant_companies
     where merchant_id = p_merchant_id and company_id = member.company_id and status = 'active' and subsidy_enabled
     limit 1;
    if found then v_company := member.company_id; end if;
  end if;

  -- Same queue as consuming and refunding the vouchers the charge goes to.
  if v_company is null then
    perform pg_advisory_xact_lock(hashtextextended('voucher-refund-queue:' || p_user_id::text || ':ordinary:' || p_merchant_id::text, 0));
  else
    perform pg_advisory_xact_lock(hashtextextended('voucher-refund-queue:' || p_user_id::text || ':' || v_company::text || ':' || p_merchant_id::text, 0));
  end if;
  select * into o from public.payment_orders where order_id = v_order_id;
  if found then
    if o.user_id <> p_user_id or o.merchant_id <> p_merchant_id or o.voucher_count <> p_quantity or o.amount <> v_amount
       or o.payment_method <> (case when p_kind = 'paid' then 'MANUAL_PAID' else 'MANUAL_FREE' end) then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'P0001';
    end if;
    -- The balance of the wallet the stored charge went to (the contract may have changed since).
    if o.pay_type = 'subsidized' then
      select count(*) into v_balance from public.vouchers v join public.payment_orders po on po.id = v.order_id
       where v.user_id = p_user_id and v.company_id = o.company_id and v.merchant_id = p_merchant_id and v.status = 'unused'
         and po.status = 'done';
    else
      select count(*) into v_balance from public.vouchers v join public.payment_orders po on po.id = v.order_id
       where v.user_id = p_user_id and v.company_id is null and v.merchant_id = p_merchant_id and v.status = 'unused'
         and po.status = 'done' and po.pay_type = 'voucher';
    end if;
    return jsonb_build_object('order_id', o.order_id, 'id', o.id, 'quantity', o.voucher_count, 'amount', o.amount,
      'kind', p_kind, 'balance', v_balance, 'duplicate', true, 'created_at', o.created_at,
      'mode', case when o.pay_type = 'subsidized' then 'company' else 'personal' end, 'company_id', o.company_id,
      'company_subsidy_amount', o.company_subsidy_amount, 'restaurant_subsidy_amount', o.restaurant_subsidy_amount,
      'company_charge_amount', coalesce(o.company_subsidy_amount, 0) * o.voucher_count);
  end if;

  select * into member from public.app_users where id = p_user_id for share;
  if not found or member.status <> 'active' or member.role not in ('customer', 'employee') then
    raise exception 'MEMBER_NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_company is not null and member.company_id is distinct from v_company then
    raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'P0001';   -- moved company between the two reads: retry
  end if;
  select * into product from public.voucher_products where id = p_product_id and merchant_id = p_merchant_id and deleted_at is null;
  if not found then raise exception 'PRODUCT_NOT_FOUND' using errcode = 'P0001'; end if;

  if v_company is null then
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
        'memo', v_memo, 'mode', 'personal')),
      now(), v_amount, 0)
    returning * into o;

    insert into public.vouchers(user_id, merchant_id, product_id, order_id, issue_index, purchase_price, purchase_price_won, purchased_at, tax_type)
    select p_user_id, p_merchant_id, product.id, o.id, n, v_unit, v_unit, o.approved_at, o.tax_type
    from generate_series(1, p_quantity) n;

    select count(*) into v_balance from public.vouchers v join public.payment_orders po on po.id = v.order_id
     where v.user_id = p_user_id and v.company_id is null and v.merchant_id = p_merchant_id and v.status = 'unused'
       and po.status = 'done' and po.pay_type = 'voucher';
  else
    -- Shaped like a bought subsidized order (voucher_products.purchase-subsidized + fulfill_subsidized_order):
    -- employee burden = what the employee paid the restaurant, the contract's subsidies per voucher.
    insert into public.payment_orders(
      order_id, checkout_token, user_id, merchant_id, company_id, merchant_name, product_name, amount, status, pay_type,
      voucher_product_id, voucher_count, voucher_purchase_price, fulfilled_at, paid_voucher_count, bonus_voucher_count,
      company_subsidy_amount, restaurant_subsidy_amount, total_employee_burden, point_amount,
      payment_method, provider_response, approved_at, gross_amount, requested_point_amount)
    values (
      v_order_id, 'manual-' || replace(gen_random_uuid()::text, '-', ''), p_user_id, p_merchant_id, v_company, m_name,
      case when p_kind = 'paid' then '회사 식권 수기 충전' else '회사 식권 무료 지급' end, v_amount, 'done', 'subsidized',
      product.id, p_quantity, v_unit, now(), p_quantity, 0,
      contract.company_subsidy_amount, contract.restaurant_subsidy_amount, v_amount, 0,
      case when p_kind = 'paid' then 'MANUAL_PAID' else 'MANUAL_FREE' end,
      jsonb_build_object('manual', jsonb_build_object('kind', p_kind, 'charged_by', p_actor_id, 'unit_price', v_unit,
        'memo', v_memo, 'mode', 'company', 'company_id', v_company,
        'company_subsidy_amount', contract.company_subsidy_amount, 'restaurant_subsidy_amount', contract.restaurant_subsidy_amount)),
      now(), v_amount, 0)
    returning * into o;

    -- Each insert fires trg_voucher_subsidy_charge: the company is billed its subsidy per voucher (0080).
    insert into public.vouchers(user_id, merchant_id, product_id, order_id, issue_index, purchase_price, purchase_price_won,
                                company_id, company_subsidy_amount, restaurant_subsidy_amount, purchased_at, tax_type)
    select p_user_id, p_merchant_id, product.id, o.id, n, v_unit, v_unit,
           v_company, contract.company_subsidy_amount, contract.restaurant_subsidy_amount, o.approved_at, o.tax_type
    from generate_series(1, p_quantity) n;

    select count(*) into v_balance from public.vouchers v join public.payment_orders po on po.id = v.order_id
     where v.user_id = p_user_id and v.company_id = v_company and v.merchant_id = p_merchant_id and v.status = 'unused'
       and po.status = 'done';
  end if;

  return jsonb_build_object('order_id', o.order_id, 'id', o.id, 'quantity', o.voucher_count, 'amount', o.amount,
    'kind', p_kind, 'balance', v_balance, 'duplicate', false, 'created_at', o.created_at,
    'mode', case when o.pay_type = 'subsidized' then 'company' else 'personal' end, 'company_id', o.company_id,
    'company_subsidy_amount', o.company_subsidy_amount, 'restaurant_subsidy_amount', o.restaurant_subsidy_amount,
    'company_charge_amount', coalesce(o.company_subsidy_amount, 0) * o.voucher_count);
end $$;
revoke all on function public.merchant_manual_voucher_charge(uuid, uuid, uuid, uuid, int, text, int, text, text) from public, anon, authenticated;
grant execute on function public.merchant_manual_voucher_charge(uuid, uuid, uuid, uuid, int, text, int, text, text) to service_role;

-- 3. Take a charge back (only while none of its vouchers was used) -------------------------------
--    Company vouchers turning 'refunded' fire trg_voucher_subsidy_charge_reversal (0080): the
--    company charge of each voucher is reversed.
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
  if o.pay_type = 'subsidized' then
    perform pg_advisory_xact_lock(hashtextextended('voucher-refund-queue:' || o.user_id::text || ':' || o.company_id::text || ':' || o.merchant_id::text, 0));
  else
    perform pg_advisory_xact_lock(hashtextextended('voucher-refund-queue:' || o.user_id::text || ':ordinary:' || o.merchant_id::text, 0));
  end if;
  select * into o from public.payment_orders where id = o.id for update;
  if o.status = 'canceled' then
    return jsonb_build_object('order_id', o.order_id, 'revoked', true, 'duplicate', true,
      'mode', case when o.pay_type = 'subsidized' then 'company' else 'personal' end);
  end if;
  if o.status <> 'done' then raise exception 'MANUAL_CHARGE_NOT_FOUND' using errcode = 'P0001'; end if;
  select count(*) into v_used from public.vouchers where order_id = o.id and status <> 'unused';
  if v_used > 0 then raise exception 'MANUAL_CHARGE_ALREADY_USED' using errcode = 'P0001'; end if;

  update public.vouchers set status = 'refunded' where order_id = o.id and status = 'unused';
  update public.payment_orders set status = 'canceled', updated_at = now(),
    provider_response = coalesce(provider_response, '{}'::jsonb) || jsonb_build_object('manual_revoked',
      jsonb_build_object('revoked_by', p_actor_id, 'revoked_at', now(), 'reason', btrim(p_reason)))
   where id = o.id;
  if o.pay_type = 'subsidized' then
    select count(*) into v_balance from public.vouchers v join public.payment_orders po on po.id = v.order_id
     where v.user_id = o.user_id and v.company_id = o.company_id and v.merchant_id = o.merchant_id and v.status = 'unused'
       and po.status = 'done';
  else
    select count(*) into v_balance from public.vouchers v join public.payment_orders po on po.id = v.order_id
     where v.user_id = o.user_id and v.company_id is null and v.merchant_id = o.merchant_id and v.status = 'unused'
       and po.status = 'done' and po.pay_type = 'voucher';
  end if;
  return jsonb_build_object('order_id', o.order_id, 'revoked', true, 'duplicate', false, 'balance', v_balance,
    'mode', case when o.pay_type = 'subsidized' then 'company' else 'personal' end);
end $$;
revoke all on function public.merchant_revoke_manual_voucher_charge(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.merchant_revoke_manual_voucher_charge(uuid, uuid, text, text) to service_role;

notify pgrst, 'reload schema';
