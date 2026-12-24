-- 0100: a FREE manual charge (식권충전 · 무료) of a subsidized employee no longer bills the company.
--
-- Free is used to exchange old vouchers for app vouchers; the subsidy of the old ones is billed
-- outside the app, so billing it again here was wrong (user decision 2026-12-24, replaces the free part of D-29).
-- The vouchers are still company vouchers (the app's company QR), with a company and restaurant subsidy of 0:
-- trg_voucher_subsidy_charge (0080) writes no charge row for them and the meal eaten with one is worth 0.
-- Paid charges and bought vouchers are unchanged. Only the lines marked 0100, and the two subsidy
-- variables used by the company branch, differ from 0095. Safe to run twice.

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
  v_company_subsidy int := 0; v_restaurant_subsidy int := 0;  -- 0100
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
    if found then
      v_company := member.company_id;
      -- 0100: only a paid charge bills the company. A free one (old voucher exchange, service) bills nobody.
      if p_kind = 'paid' then
        v_company_subsidy := contract.company_subsidy_amount; v_restaurant_subsidy := contract.restaurant_subsidy_amount;
      end if;
    end if;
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
      v_company_subsidy, v_restaurant_subsidy, v_amount, 0,
      case when p_kind = 'paid' then 'MANUAL_PAID' else 'MANUAL_FREE' end,
      jsonb_build_object('manual', jsonb_build_object('kind', p_kind, 'charged_by', p_actor_id, 'unit_price', v_unit,
        'memo', v_memo, 'mode', 'company', 'company_id', v_company,
        'company_subsidy_amount', v_company_subsidy, 'restaurant_subsidy_amount', v_restaurant_subsidy)),
      now(), v_amount, 0)
    returning * into o;

    -- Each insert fires trg_voucher_subsidy_charge (0080): it bills the subsidy per voucher, and nothing when that is 0 (0100).
    insert into public.vouchers(user_id, merchant_id, product_id, order_id, issue_index, purchase_price, purchase_price_won,
                                company_id, company_subsidy_amount, restaurant_subsidy_amount, purchased_at, tax_type)
    select p_user_id, p_merchant_id, product.id, o.id, n, v_unit, v_unit,
           v_company, v_company_subsidy, v_restaurant_subsidy, o.approved_at, o.tax_type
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

notify pgrst, 'reload schema';
