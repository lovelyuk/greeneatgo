-- 0091 Prepaid companies buy their meal tickets themselves through the payment provider (선구매 현황 → 식권구매).
--
-- A purchase is a payment order of a new kind, pay_type 'prepurchase': the buyer is the company admin, the
-- price is the contract's unit price (never sent by the client), and the provider's approval turns it into
-- an ordinary prepurchase batch (the same rows the restaurant registers by hand under 업체 정보 → 선구매).
--
-- Existing behaviour is untouched: the three constraints are widened in place from their live definition, and
-- the two payment functions are patched from their live source at one exact anchor each (the migration stops
-- without changing anything when an anchor is not found exactly once). Safe to run twice and before the
-- server deploy.

-- 1. The order kind --------------------------------------------------------------------------------
do $$
declare def text; inner_expr text;
begin
  select pg_get_constraintdef(oid) into def from pg_constraint
   where conrelid = 'public.payment_orders'::regclass and conname = 'payment_orders_pay_type_check';
  if def is null then raise exception 'payment_orders_pay_type_check is missing'; end if;
  if position('prepurchase' in def) = 0 then
    inner_expr := regexp_replace(def, '^CHECK \((.*)\)$', '\1');
    execute 'alter table public.payment_orders drop constraint payment_orders_pay_type_check';
    execute 'alter table public.payment_orders add constraint payment_orders_pay_type_check check (('
      || inner_expr || ') or pay_type = ''prepurchase'')';
  end if;

  select pg_get_constraintdef(oid) into def from pg_constraint
   where conrelid = 'public.payment_orders'::regclass and conname = 'payment_orders_voucher_columns_check';
  if def is null then raise exception 'payment_orders_voucher_columns_check is missing'; end if;
  if position('prepurchase' in def) = 0 then
    inner_expr := regexp_replace(def, '^CHECK \((.*)\)$', '\1');
    execute 'alter table public.payment_orders drop constraint payment_orders_voucher_columns_check';
    execute 'alter table public.payment_orders add constraint payment_orders_voucher_columns_check check (('
      || inner_expr || ') or (pay_type = ''prepurchase'' and product_id is null and voucher_product_id is null'
      || ' and voucher_count is null and voucher_purchase_price is null and amount > 0 and company_id is not null'
      || ' and point_amount = 0 and total_employee_burden is null))';
  end if;

  select pg_get_constraintdef(oid) into def from pg_constraint
   where conrelid = 'public.payment_orders'::regclass and conname = 'payment_orders_refund_snapshot_check';
  if def is null then raise exception 'payment_orders_refund_snapshot_check is missing'; end if;
  if position('prepurchase' in def) = 0 then
    inner_expr := regexp_replace(def, '^CHECK \((.*)\)$', '\1');
    execute 'alter table public.payment_orders drop constraint payment_orders_refund_snapshot_check';
    execute 'alter table public.payment_orders add constraint payment_orders_refund_snapshot_check check (('
      || inner_expr || ') or (pay_type = ''prepurchase'' and paid_voucher_count is null and bonus_voucher_count is null))';
  end if;
end $$;

-- 2. What was ordered -------------------------------------------------------------------------------
create table if not exists public.company_prepurchase_orders (
  order_id uuid primary key references public.payment_orders(id),
  merchant_id uuid not null references public.merchants(id),
  company_id uuid not null references public.companies(id),
  quantity int not null check (quantity > 0),
  unit_price int not null check (unit_price > 0),
  batch_id uuid unique references public.merchant_company_prepurchase_batches(id),
  created_by uuid not null references public.app_users(id),
  created_at timestamptz not null default now()
);
create index if not exists idx_company_prepurchase_orders_company
  on public.company_prepurchase_orders(company_id, created_at desc);
alter table public.company_prepurchase_orders enable row level security;
revoke all on public.company_prepurchase_orders from public, anon, authenticated;
grant select, insert, update on public.company_prepurchase_orders to service_role;

-- 3. Create an order --------------------------------------------------------------------------------
create or replace function public.create_company_prepurchase_order(
  p_actor_id uuid, p_merchant_id uuid, p_quantity int, p_method text, p_order_id text, p_checkout_token text
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare u public.app_users%rowtype; c public.merchant_companies%rowtype; m public.merchants%rowtype;
  o public.payment_orders%rowtype; v_amount bigint;
begin
  if p_quantity is null or p_quantity < 1 or p_quantity > 1000 then
    raise exception 'INVALID_QUANTITY' using errcode = 'P0001';
  end if;
  if p_method is null or p_method not in ('TOTAL', 'BANK') then
    raise exception 'INVALID_PAYMENT_METHOD' using errcode = 'P0001';
  end if;
  if p_order_id is null or p_order_id !~ '^GE-P-[0-9a-f]{32}$'
     or p_checkout_token is null or length(p_checkout_token) < 32 then
    raise exception 'INVALID_ORDER_KEYS' using errcode = 'P0001';
  end if;
  select * into u from public.app_users where id = p_actor_id;
  if not found or u.status <> 'active' or u.role <> 'company_admin' or u.company_id is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select * into c from public.merchant_companies
   where merchant_id = p_merchant_id and company_id = u.company_id for share;
  if not found or c.status <> 'active' or c.ended_at is not null or not c.prepurchase_enabled then
    raise exception 'PREPURCHASE_CONTRACT_NOT_FOUND' using errcode = 'P0001';
  end if;
  if c.unit_price is null or c.unit_price <= 0 then
    raise exception 'PREPURCHASE_PRICE_NOT_SET' using errcode = 'P0001';
  end if;
  if c.tax_type not in ('taxable', 'tax_free') then
    raise exception 'TAX_TYPE_UNCLASSIFIED' using errcode = 'P0001';
  end if;
  v_amount := p_quantity::bigint * c.unit_price::bigint;
  if v_amount > 100000000 then raise exception 'AMOUNT_TOO_LARGE' using errcode = 'P0001'; end if;
  select * into m from public.merchants where id = p_merchant_id;
  if not found then raise exception 'PREPURCHASE_CONTRACT_NOT_FOUND' using errcode = 'P0001'; end if;

  insert into public.payment_orders(order_id, checkout_token, user_id, merchant_id, company_id, merchant_name,
    product_name, amount, status, pay_type, requested_payment_method, tax_type)
  values (p_order_id, p_checkout_token, u.id, p_merchant_id, u.company_id, m.name,
    '선구매 식권 ' || p_quantity || '식', v_amount::int, 'ready', 'prepurchase', p_method, c.tax_type)
  returning * into o;
  insert into public.company_prepurchase_orders(order_id, merchant_id, company_id, quantity, unit_price, created_by)
  values (o.id, p_merchant_id, u.company_id, p_quantity, c.unit_price, u.id);
  return jsonb_build_object('order_id', o.order_id, 'checkout_token', o.checkout_token, 'amount', o.amount,
    'quantity', p_quantity, 'unit_price', c.unit_price, 'payment_method', p_method, 'merchant_name', m.name);
end $$;
revoke all on function public.create_company_prepurchase_order(uuid, uuid, int, text, text, text) from public, anon, authenticated;
grant execute on function public.create_company_prepurchase_order(uuid, uuid, int, text, text, text) to service_role;

-- 4. Approval turns the order into a batch ------------------------------------------------------------
create or replace function public.fulfill_company_prepurchase_order(
  p_order_id uuid, p_provider_transaction_id text, p_payment_method text, p_payload jsonb, p_approved_at timestamptz
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare o public.payment_orders%rowtype; d public.company_prepurchase_orders%rowtype;
  b public.merchant_company_prepurchase_batches%rowtype; v_now timestamptz := clock_timestamp();
begin
  select * into o from public.payment_orders where id = p_order_id for update;
  if not found or o.pay_type <> 'prepurchase' or o.status <> 'ready' then
    raise exception 'ORDER_NOT_FULFILLABLE' using errcode = 'P0001';
  end if;
  select * into d from public.company_prepurchase_orders where order_id = o.id for update;
  if not found or d.batch_id is not null or d.quantity::bigint * d.unit_price::bigint <> o.amount then
    raise exception 'ORDER_NOT_FULFILLABLE' using errcode = 'P0001';
  end if;
  update public.payment_orders set status = 'done', provider_payment_key = p_provider_transaction_id,
    payment_method = p_payment_method, provider_response = p_payload, approved_at = p_approved_at,
    fulfilled_at = v_now, updated_at = v_now
   where id = o.id and status = 'ready' returning * into o;
  if not found then raise exception 'ORDER_NOT_FULFILLABLE' using errcode = 'P0001'; end if;
  -- The money is in: the tickets are credited even when the contract was paused or ended meanwhile.
  insert into public.merchant_company_prepurchase_batches(merchant_id, company_id, purchase_quantity, unit_price,
    total_amount, remaining_quantity, purchased_at, actor_id, idempotency_key)
  values (d.merchant_id, d.company_id, d.quantity, d.unit_price, d.quantity::bigint * d.unit_price::bigint,
    d.quantity, coalesce(p_approved_at, v_now), d.created_by, 'pg-order:' || o.order_id)
  returning * into b;
  update public.company_prepurchase_orders set batch_id = b.id where order_id = o.id;
  return jsonb_build_object('order_id', o.order_id, 'status', 'done', 'tax_type', o.tax_type,
    'batch_id', b.id, 'quantity', d.quantity);
end $$;
revoke all on function public.fulfill_company_prepurchase_order(uuid, text, text, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.fulfill_company_prepurchase_order(uuid, text, text, jsonb, timestamptz) to service_role;

-- 5. Teach the two payment functions the new kind, from their live source -------------------------------
do $$
declare src text; anchor text; patched text; hits int;
begin
  -- 5a. the checkout admits the new kind
  select pg_get_functiondef(p.oid) into src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'admit_payment_checkout';
  if src is null then raise exception 'admit_payment_checkout is missing'; end if;
  if position('''prepurchase''' in src) = 0 then
    anchor := 'o.pay_type not in (''direct'',''voucher'',''subsidized'')';
    hits := (length(src) - length(replace(src, anchor, ''))) / length(anchor);
    if hits <> 1 then raise exception 'admit_payment_checkout: anchor found % times', hits; end if;
    patched := replace(src, anchor, 'o.pay_type not in (''direct'',''voucher'',''subsidized'',''prepurchase'')');
    execute patched;
  end if;

  -- 5b. the approval fulfils the new kind
  select pg_get_functiondef(p.oid) into src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'complete_kiwoom_payment_notification_original';
  if src is null then raise exception 'complete_kiwoom_payment_notification_original is missing'; end if;
  if position('fulfill_company_prepurchase_order' in src) = 0 then
    anchor := 'elsif o.pay_type=''direct'' then';
    hits := (length(src) - length(replace(src, anchor, ''))) / length(anchor);
    if hits <> 1 then raise exception 'complete_kiwoom_payment_notification_original: anchor found % times', hits; end if;
    patched := replace(src, anchor,
      'elsif o.pay_type=''prepurchase'' then' || chr(10)
      || '  v_result:=public.fulfill_company_prepurchase_order(o.id,p_provider_transaction_id,p_payment_method,p_payload,v_approved_at);' || chr(10)
      || ' ' || anchor);
    execute patched;
  end if;
end $$;

notify pgrst, 'reload schema';
