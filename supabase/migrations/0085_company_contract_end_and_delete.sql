-- 0085: a restaurant ends its contract with a company, or deletes one it never traded with.
--
-- 1. merchant_companies.ended_at / ended_by: set when the RESTAURANT ends the contract
--    (status 'paused', as when the company itself stops using the restaurant). The company
--    cannot switch such a link back on; only the restaurant can.
-- 2. consume_subsidized_voucher: a voucher the employee already paid for stays usable
--    after the contract is paused or ended. One line changes (marked 0085); the rest is
--    the 0080 definition. New subsidized purchases stay blocked by the server.
-- 3. merchant_delete_unused_company: removes a company that has no staff, meals,
--    settlements, vouchers or orders, together with its setup rows. Anything that still
--    points at the company makes the whole call fail and nothing is removed.
--
-- Additive columns and one new function; safe to run before the server deploy.

alter table public.merchant_companies add column if not exists ended_at timestamptz;
alter table public.merchant_companies add column if not exists ended_by uuid references public.app_users(id);

create or replace function public.consume_subsidized_voucher(p_user_id uuid, p_company_id uuid, p_merchant_id uuid, p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare existing meal_transactions%rowtype; v vouchers%rowtype; tx meal_transactions%rowtype; full_split record; settlement_split record;
 candidate_id uuid; candidate_order_id uuid; order_status text; employee_amount int; full_total int; remaining_count int;
 charge_id bigint;  -- 0080
begin
 if p_idempotency_key is null or btrim(p_idempotency_key)='' then raise exception 'INVALID_IDEMPOTENCY_KEY' using errcode='P0001'; end if;
 perform pg_advisory_xact_lock(hashtextextended('voucher-refund-queue:'||p_user_id::text||':'||p_company_id::text||':'||p_merchant_id::text,0));
 perform pg_advisory_xact_lock(1,hashtext(p_idempotency_key));
 select * into existing from meal_transactions where idempotency_key=p_idempotency_key limit 1;
 if found then
  if existing.user_id<>p_user_id or existing.company_id<>p_company_id or existing.merchant_id<>p_merchant_id or existing.pay_type<>'subsidized'
   or existing.tax_type='unclassified' or existing.total_amount is null or existing.settlement_total_amount is null
   or coalesce(existing.flags,'{}'::jsonb) ? 'subsidy_charge'  -- 0080: a charge row is not a meal
  then raise exception 'IDEMPOTENCY_CONFLICT' using errcode='P0001'; end if;
  select count(*) into remaining_count from vouchers vq join payment_orders o on o.id=vq.order_id where vq.user_id=p_user_id and vq.company_id=p_company_id
   and vq.merchant_id=p_merchant_id and vq.status='unused' and o.status='done';
  return jsonb_build_object('id',existing.id,'amount',existing.total_amount,'remaining',remaining_count,'duplicate',true,
   'company_subsidy_amount',existing.company_subsidy_amount,'tax_type',existing.tax_type,'supply_amount',existing.supply_amount,'vat_amount',existing.vat_amount,
   'total_amount',existing.total_amount,'settlement_tax_type',existing.settlement_tax_type,'settlement_supply_amount',existing.settlement_supply_amount,
   'settlement_vat_amount',existing.settlement_vat_amount,'settlement_total_amount',existing.settlement_total_amount);
 end if;
 if not exists(select 1 from merchant_companies where merchant_id=p_merchant_id and company_id=p_company_id and status in ('active','paused') and subsidy_enabled)  -- 0085
  then raise exception 'SUBSIDY_NOT_ACTIVE' using errcode='P0001'; end if;
 select vq.id,vq.order_id into candidate_id,candidate_order_id from vouchers vq join payment_orders o on o.id=vq.order_id
  where vq.user_id=p_user_id and vq.company_id=p_company_id and vq.merchant_id=p_merchant_id and vq.status='unused' and o.status='done'
  order by vq.purchased_at,vq.issue_index,vq.id limit 1;
 if not found then raise exception 'NO_VOUCHER' using errcode='P0001'; end if;
 select status into order_status from payment_orders where id=candidate_order_id for update;
 if order_status<>'done' then raise exception 'NO_VOUCHER' using errcode='P0001'; end if;
 select * into v from vouchers where id=candidate_id and status='unused' for update;
 if not found then raise exception 'NO_VOUCHER' using errcode='P0001'; end if;
 if v.tax_type='unclassified' then raise exception 'TAX_TYPE_UNCLASSIFIED' using errcode='P0001'; end if;
 if v.purchase_price_won is null then raise exception 'INVALID_SUBSIDY_SNAPSHOT' using errcode='P0001'; end if;
 employee_amount:=v.purchase_price_won; full_total:=employee_amount+v.company_subsidy_amount+v.restaurant_subsidy_amount;
 if employee_amount<0 then raise exception 'INVALID_SUBSIDY_SNAPSHOT' using errcode='P0001'; end if;
 select * into full_split from split_tax_inclusive(full_total,v.tax_type);
 -- 0080: was the company already charged when this voucher was bought? Then this meal bills 0.
 select id into charge_id from meal_transactions
  where voucher_id=v.id and kind='spend' and pay_type='subsidized' and coalesce(flags,'{}'::jsonb) ? 'subsidy_charge' limit 1;
 select * into settlement_split from split_tax_inclusive(case when charge_id is null then v.company_subsidy_amount else 0 end,v.tax_type);
 update vouchers set status='used',used_at=now() where id=v.id;
 insert into meal_transactions(user_id,company_id,merchant_id,amount,kind,tx_code,meal_window,flags,idempotency_key,product_name,product_price,pay_type,voucher_id,
  employee_paid_amount,company_subsidy_amount,restaurant_subsidy_amount,tax_type,supply_amount,vat_amount,total_amount,
  settlement_tax_type,settlement_supply_amount,settlement_vat_amount,settlement_total_amount)
 values(p_user_id,p_company_id,p_merchant_id,-full_total,'spend',upper(substr(replace(gen_random_uuid()::text,'-',''),1,10)),'보조금',
  case when charge_id is null then jsonb_build_object('subsidized',true)
   else jsonb_build_object('subsidized',true,'charged_at_purchase',true,'subsidy_charge_transaction_id',charge_id) end,  -- 0080
  p_idempotency_key,'보조금 식권 사용',full_total,'subsidized',v.id,employee_amount,v.company_subsidy_amount,v.restaurant_subsidy_amount,
  v.tax_type,full_split.supply_amount,full_split.vat_amount,full_split.total_amount,v.tax_type,
  settlement_split.supply_amount,settlement_split.vat_amount,settlement_split.total_amount) returning * into tx;
 select count(*) into remaining_count from vouchers vq join payment_orders o on o.id=vq.order_id where vq.user_id=p_user_id and vq.company_id=p_company_id
  and vq.merchant_id=p_merchant_id and vq.status='unused' and o.status='done';
 return jsonb_build_object('id',tx.id,'amount',tx.total_amount,'remaining',remaining_count,'duplicate',false,'voucher_id',v.id,
  'employee_paid_amount',tx.employee_paid_amount,'company_subsidy_amount',tx.company_subsidy_amount,'restaurant_subsidy_amount',tx.restaurant_subsidy_amount,
  'created_at',tx.created_at,'tax_type',tx.tax_type,'supply_amount',tx.supply_amount,'vat_amount',tx.vat_amount,'total_amount',tx.total_amount,
  'settlement_tax_type',tx.settlement_tax_type,'settlement_supply_amount',tx.settlement_supply_amount,'settlement_vat_amount',tx.settlement_vat_amount,
  'settlement_total_amount',tx.settlement_total_amount);
end $$;
revoke all on function public.consume_subsidized_voucher(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.consume_subsidized_voucher(uuid,uuid,uuid,text) to service_role;

create or replace function public.merchant_delete_unused_company(
  p_actor_id uuid, p_merchant_id uuid, p_company_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_name text;
begin
  if p_actor_id is null or p_merchant_id is null or p_company_id is null then
    raise exception 'INVALID_COMPANY' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.app_users
                 where id = p_actor_id and merchant_id = p_merchant_id and role = 'merchant_admin' and status = 'active') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(9, hashtext('company-delete:' || p_company_id::text));
  if not exists (select 1 from public.merchant_companies where merchant_id = p_merchant_id and company_id = p_company_id) then
    raise exception 'COMPANY_NOT_LINKED' using errcode = 'P0001';
  end if;
  -- A company another restaurant also works with is not this restaurant's to delete.
  if exists (select 1 from public.merchant_companies where company_id = p_company_id and merchant_id <> p_merchant_id) then
    raise exception 'COMPANY_HAS_RECORDS' using errcode = 'P0001';
  end if;
  select name into v_name from public.companies where id = p_company_id for update;
  begin
    -- Setup rows only. Staff, meals, orders, vouchers, settlements, invoices and audit
    -- rows are never deleted here: if one exists the company delete below fails.
    delete from public.meal_policies where company_id = p_company_id;
    delete from public.company_invite_codes where company_id = p_company_id;
    delete from public.invites where company_id = p_company_id;
    delete from public.employee_groups where company_id = p_company_id;
    delete from public.company_merchants where company_id = p_company_id;
    delete from public.merchant_companies where company_id = p_company_id;
    delete from public.companies where id = p_company_id;
  exception when foreign_key_violation then
    raise exception 'COMPANY_HAS_RECORDS' using errcode = 'P0001';
  end;
  return jsonb_build_object('deleted', true, 'company_id', p_company_id, 'name', v_name);
end $$;
revoke all on function public.merchant_delete_unused_company(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.merchant_delete_unused_company(uuid,uuid,uuid) to service_role;

notify pgrst, 'reload schema';
