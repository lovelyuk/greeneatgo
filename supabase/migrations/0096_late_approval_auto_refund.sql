-- 0096: refund a Kiwoom approval that arrives after the order was already given up.
--
-- Before: when a customer cancels checkout in the app (payment_order_local_abandonments)
-- and the bank transfer still completes a few seconds later, Kiwoom's approval
-- notification reaches an order that is no longer ready. complete_kiwoom_payment_notification
-- (0064) records it in payment_callback_discrepancies(kind 'late_approval') and stops: no
-- voucher, no refund, nothing shown to anyone - the customer's money is simply gone.
--
-- After: the API cancels that provider transaction (Kiwoom cancel, the same call a
-- restaurant refund uses) right after recording it, and keeps the outcome here.
--   * One row per provider transaction (cpid, transaction_id): a transaction is cancelled
--     at most once, whatever discrepancy row, callback resend or admin click reaches it.
--   * claim_late_approval_refund decides under the order lock whether the transaction
--     may be refunded automatically. Only a clearly abandoned order qualifies:
--       order canceled/failed, stopped by the owner / an operator / a reviewed closure
--       or expired before checkout; same amount and method; no approval taken
--       (provider key, approved/fulfilled time, notification inbox), no voucher,
--       no refund request. Anything else becomes 'review_required' (never refunded).
--   * Before the provider call the row is 'provider_in_flight' (Kiwoom has no idempotency
--     key or cancel lookup, so a crash after this point must never be retried blindly).
--     The result is 'succeeded', 'failed' (Kiwoom refused; safe to retry) or
--     'reconciliation_required' (outcome unknown; check the Kiwoom dashboard).
--   * The callback only claims a transaction it has never seen. A platform admin may
--     retry 'failed' / 'review_required' rows (eligibility is evaluated again).
-- Safe to run twice. Table and functions are for service_role only.

create table if not exists public.payment_late_approval_refunds (
  id uuid primary key default gen_random_uuid(),
  discrepancy_id uuid not null unique references public.payment_callback_discrepancies(id),
  order_id uuid not null references public.payment_orders(id),
  user_id uuid,
  cpid text not null,
  transaction_id text not null,
  amount integer not null check (amount > 0),
  payment_method text not null,
  provider_approved_at timestamptz not null,
  status text not null check (status in ('review_required', 'provider_in_flight', 'succeeded', 'failed', 'reconciliation_required')),
  review_reason text,
  last_trigger text not null check (last_trigger in ('callback', 'platform_admin')),
  requested_by uuid,
  processing_token uuid,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  provider_response jsonb,
  failure_code text,
  failure_message text,
  reconciliation_details jsonb,
  attempted_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint payment_late_approval_refunds_transaction_key unique (cpid, transaction_id),
  constraint payment_late_approval_refunds_review_reason check ((status = 'review_required') = (review_reason is not null)),
  constraint payment_late_approval_refunds_in_flight_token check (status <> 'provider_in_flight' or processing_token is not null)
);
create index if not exists payment_late_approval_refunds_order on public.payment_late_approval_refunds(order_id);
create index if not exists payment_late_approval_refunds_user on public.payment_late_approval_refunds(user_id, status);
alter table public.payment_late_approval_refunds enable row level security;
revoke all on public.payment_late_approval_refunds from public, anon, authenticated, service_role;
grant select on public.payment_late_approval_refunds to service_role;

create or replace function public.claim_late_approval_refund(
  p_discrepancy_id uuid, p_trigger text, p_actor_id uuid, p_expected_cpid text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  d public.payment_callback_discrepancies%rowtype;
  o public.payment_orders%rowtype;
  r public.payment_late_approval_refunds%rowtype;
  v_found boolean;
  v_reason text;
  v_token uuid;
begin
  if p_trigger is null or p_trigger not in ('callback', 'platform_admin') then
    raise exception 'LATE_APPROVAL_TRIGGER_INVALID';
  end if;
  if p_trigger = 'platform_admin' and p_actor_id is null then
    raise exception 'LATE_APPROVAL_ACTOR_REQUIRED';
  end if;
  select * into d from public.payment_callback_discrepancies where id = p_discrepancy_id;
  if not found then raise exception 'LATE_APPROVAL_NOT_FOUND'; end if;
  if d.kind <> 'late_approval' or d.order_id is null then
    return jsonb_build_object('acquired', false, 'status', 'not_late_approval');
  end if;
  -- One provider transaction, one cancellation: serialize every caller on it.
  perform pg_advisory_xact_lock(hashtextextended('late-approval-refund:' || d.cpid || ':' || d.transaction_id, 0));
  select * into o from public.payment_orders where id = d.order_id for update;
  v_found := found;
  select * into r from public.payment_late_approval_refunds
   where cpid = d.cpid and transaction_id = d.transaction_id for update;
  if found and (r.status in ('provider_in_flight', 'succeeded', 'reconciliation_required') or p_trigger = 'callback') then
    return jsonb_build_object('acquired', false, 'id', r.id, 'status', r.status, 'review_reason', r.review_reason);
  end if;

  v_reason := case
    when p_expected_cpid is null or d.cpid <> p_expected_cpid then 'CPID_MISMATCH'
    when not v_found then 'ORDER_NOT_FOUND'
    when o.status not in ('canceled', 'failed') then 'ORDER_NOT_CANCELED'
    when o.amount is distinct from d.amount or d.amount <= 0 then 'AMOUNT_MISMATCH'
    when coalesce(o.requested_payment_method, 'TOTAL') = 'BANK' and d.payment_method <> 'BANK' then 'PAYMENT_METHOD_MISMATCH'
    when d.payment_method like '%CANCEL' then 'PAYMENT_METHOD_MISMATCH'
    when o.provider_payment_key is not null or o.approved_at is not null or o.fulfilled_at is not null
      or exists(select 1 from public.payment_notification_inbox i where i.order_id = o.id) then 'ORDER_HAS_APPROVAL'
    when exists(select 1 from public.vouchers v where v.order_id = o.id) then 'VOUCHERS_ISSUED'
    when exists(select 1 from public.refund_requests q where q.order_id = o.id) then 'ORDER_HAS_REFUND'
    when not (
      exists(select 1 from public.payment_order_local_abandonments a where a.order_id = o.id and a.amount = o.amount)
      or exists(select 1 from public.payment_order_operator_local_stops s where s.order_id = o.id and s.amount = o.amount)
      or exists(select 1 from public.payment_order_closures c where c.order_id = o.id and c.outcome = o.status)
      or (o.status = 'canceled' and o.pay_type = 'subsidized' and o.checkout_started_at is null)
    ) then 'ORDER_STOP_UNPROVEN'
    else null
  end;

  if v_reason is not null then
    insert into public.payment_late_approval_refunds as t(
      discrepancy_id, order_id, user_id, cpid, transaction_id, amount, payment_method, provider_approved_at,
      status, review_reason, last_trigger, requested_by)
    values (d.id, d.order_id, o.user_id, d.cpid, d.transaction_id, d.amount, d.payment_method, d.received_at,
      'review_required', v_reason, p_trigger, p_actor_id)
    on conflict (cpid, transaction_id) do update set
      status = 'review_required', review_reason = excluded.review_reason, last_trigger = excluded.last_trigger,
      requested_by = excluded.requested_by, processing_token = null, updated_at = now()
    returning * into r;
    return jsonb_build_object('acquired', false, 'id', r.id, 'status', r.status, 'review_reason', r.review_reason);
  end if;

  v_token := gen_random_uuid();
  insert into public.payment_late_approval_refunds as t(
    discrepancy_id, order_id, user_id, cpid, transaction_id, amount, payment_method, provider_approved_at,
    status, last_trigger, requested_by, processing_token, attempt_count, attempted_at)
  values (d.id, d.order_id, o.user_id, d.cpid, d.transaction_id, d.amount, d.payment_method, d.received_at,
    'provider_in_flight', p_trigger, p_actor_id, v_token, 1, now())
  on conflict (cpid, transaction_id) do update set
    status = 'provider_in_flight', review_reason = null, last_trigger = excluded.last_trigger,
    requested_by = excluded.requested_by, processing_token = excluded.processing_token,
    attempt_count = t.attempt_count + 1, attempted_at = now(), failure_code = null, failure_message = null,
    reconciliation_details = null, provider_response = null, updated_at = now()
  returning * into r;
  return jsonb_build_object('acquired', true, 'id', r.id, 'status', r.status, 'processing_token', r.processing_token,
    'transaction_id', r.transaction_id, 'amount', r.amount, 'payment_method', r.payment_method,
    'order_id', o.order_id, 'attempt_count', r.attempt_count);
end $$;
revoke all on function public.claim_late_approval_refund(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.claim_late_approval_refund(uuid, text, uuid, text) to service_role;

create or replace function public.record_late_approval_refund_result(
  p_refund_id uuid, p_processing_token uuid, p_outcome text, p_provider_response jsonb,
  p_failure_code text, p_failure_message text, p_reconciliation_details jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare r public.payment_late_approval_refunds%rowtype;
begin
  if p_outcome is null or p_outcome not in ('succeeded', 'failed', 'reconciliation_required') then
    raise exception 'LATE_APPROVAL_OUTCOME_INVALID';
  end if;
  update public.payment_late_approval_refunds set
    status = p_outcome,
    provider_response = p_provider_response,
    failure_code = case when p_outcome = 'succeeded' then null else left(p_failure_code, 120) end,
    failure_message = case when p_outcome = 'succeeded' then null else left(p_failure_message, 500) end,
    reconciliation_details = case when p_outcome = 'reconciliation_required' then p_reconciliation_details end,
    completed_at = case when p_outcome = 'succeeded' then now() end,
    processing_token = null,
    updated_at = now()
  where id = p_refund_id and processing_token = p_processing_token and status = 'provider_in_flight'
  returning * into r;
  if not found then raise exception 'LATE_APPROVAL_REFUND_STATE_CONFLICT'; end if;
  return jsonb_build_object('id', r.id, 'status', r.status, 'failure_code', r.failure_code,
    'failure_message', r.failure_message, 'completed_at', r.completed_at);
end $$;
revoke all on function public.record_late_approval_refund_result(uuid, uuid, text, jsonb, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_late_approval_refund_result(uuid, uuid, text, jsonb, text, text, jsonb) to service_role;

notify pgrst, 'reload schema';
