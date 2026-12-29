-- 0101: the company subsidy is billed for bonus vouchers too (user decision 2026-12-29).
--
-- A 10+1 bank transfer purchase bills 11 x 1,500 = 16,500 instead of 15,000. The bonus voucher now carries the
-- contract's company subsidy, so trg_voucher_subsidy_charge (0080) writes its charge row at purchase and the
-- refund trigger takes it back. The restaurant subsidy and the employee's price of a bonus voucher stay 0.
-- Only the line marked 0101 differs from the function in use. Vouchers already issued are NOT changed.
-- Safe to run twice.

CREATE OR REPLACE FUNCTION public.fulfill_subsidized_order(p_order_id uuid, p_provider_payment_key text, p_payment_method text, p_provider_response jsonb, p_approved_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare o payment_orders%rowtype; first_voucher vouchers%rowtype; u app_users%rowtype;
 duplicate boolean; legacy boolean; i int; paid_price int; burden_remainder int;
begin
 select * into o from payment_orders where id=p_order_id for update;
 if not found then raise exception 'ORDER_NOT_FOUND' using errcode='P0001'; end if;
 legacy:=coalesce(o.voucher_product_id is null and o.voucher_count=1 and o.paid_voucher_count=1 and o.bonus_voucher_count=0,false);
 if o.pay_type<>'subsidized' or o.company_id is null or (o.voucher_product_id is null and not legacy)
  or o.paid_voucher_count<=0 or o.bonus_voucher_count<0 or o.voucher_count<>o.paid_voucher_count+o.bonus_voucher_count
  or o.total_employee_burden<=0 then raise exception 'NOT_SUBSIDIZED_ORDER' using errcode='P0001'; end if;
 if o.tax_type='unclassified' then raise exception 'TAX_TYPE_UNCLASSIFIED' using errcode='P0001'; end if;
 if o.tax_review_required then raise exception 'TAX_REVIEW_REQUIRED' using errcode='P0001'; end if;
 if o.amount>0 and (p_provider_payment_key is null or btrim(p_provider_payment_key)='') then raise exception 'PAYMENT_KEY_REQUIRED' using errcode='P0001'; end if;
 if o.amount>0 and o.checkout_started_at is null and not legacy then raise exception 'CHECKOUT_NOT_STARTED' using errcode='P0001'; end if;
 if o.amount=0 and p_provider_payment_key is not null then raise exception 'POINT_ONLY_PAYMENT_KEY_FORBIDDEN' using errcode='P0001'; end if;
 if o.status not in ('ready','done') then raise exception 'ORDER_NOT_FULFILLABLE' using errcode='P0001'; end if;
 if o.provider_payment_key is not null and o.provider_payment_key<>p_provider_payment_key then raise exception 'PAYMENT_KEY_MISMATCH' using errcode='P0001'; end if;
 duplicate:=o.fulfilled_at is not null;
 if not duplicate and o.point_amount>0 then
  select * into u from app_users where id=o.user_id for update;
  if not o.point_reserved or u.point_reserved<o.point_amount or u.point_balance<o.point_amount then raise exception 'POINT_RESERVATION_CONFLICT' using errcode='P0001'; end if;
  update app_users set point_balance=point_balance-o.point_amount,point_reserved=point_reserved-o.point_amount where id=u.id returning * into u;
 end if;
 update payment_orders set status='done',provider_payment_key=coalesce(provider_payment_key,p_provider_payment_key),payment_method=coalesce(p_payment_method,payment_method),
  provider_response=coalesce(p_provider_response,provider_response),approved_at=coalesce(approved_at,p_approved_at,now()),
  fulfilled_at=coalesce(fulfilled_at,now()),point_reserved=false,updated_at=now() where id=o.id returning * into o;
 if legacy then
  insert into vouchers(user_id,merchant_id,product_id,order_id,issue_index,purchase_price,purchase_price_won,company_id,company_subsidy_amount,restaurant_subsidy_amount,pg_transaction_id,purchased_at,tax_type)
  values(o.user_id,o.merchant_id,null,o.id,1,o.voucher_purchase_price,o.total_employee_burden,o.company_id,o.company_subsidy_amount,o.restaurant_subsidy_amount,o.provider_payment_key,coalesce(o.approved_at,now()),o.tax_type)
  on conflict(order_id,issue_index) do nothing;
 else
  paid_price:=floor(o.total_employee_burden::numeric/o.paid_voucher_count)::int;
  burden_remainder:=o.total_employee_burden-(paid_price*o.paid_voucher_count);
  for i in 1..o.voucher_count loop
   insert into vouchers(user_id,merchant_id,product_id,order_id,issue_index,purchase_price,purchase_price_won,company_id,company_subsidy_amount,restaurant_subsidy_amount,pg_transaction_id,purchased_at,tax_type)
   values(o.user_id,o.merchant_id,o.voucher_product_id,o.id,i,
    case when i<=o.paid_voucher_count then paid_price+case when i<=burden_remainder then 1 else 0 end else 0 end,
    case when i<=o.paid_voucher_count then paid_price+case when i<=burden_remainder then 1 else 0 end else 0 end,
    o.company_id,o.company_subsidy_amount,  -- 0101: bonus vouchers too
    case when i<=o.paid_voucher_count then o.restaurant_subsidy_amount else 0 end,o.provider_payment_key,coalesce(o.approved_at,now()),o.tax_type)
   on conflict(order_id,issue_index) do nothing;
  end loop;
 end if;
 select * into first_voucher from vouchers where order_id=o.id order by issue_index limit 1;
 if first_voucher.tax_type is distinct from o.tax_type then raise exception 'VOUCHER_TAX_SNAPSHOT_CONFLICT' using errcode='P0001'; end if;
 if not duplicate and o.point_amount>0 then
  insert into point_transactions(user_id,company_id,type,amount,balance_after,reason,processed_by,related_voucher_id,related_order_id)
  values(o.user_id,o.company_id,'use',-o.point_amount,u.point_balance,'보조금 식권 구매',o.user_id,first_voucher.id,o.id);
 end if;
 return jsonb_build_object('order_id',o.order_id,'status','done','issued_count',o.voucher_count,'voucher_id',first_voucher.id,
  'duplicate',duplicate,'point_amount',o.point_amount,'card_amount',o.amount,'tax_type',o.tax_type);
end $function$;

revoke all on function public.fulfill_subsidized_order(uuid, text, text, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.fulfill_subsidized_order(uuid, text, text, jsonb, timestamptz) to service_role;

notify pgrst, 'reload schema';
