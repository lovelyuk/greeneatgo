import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPaymentPayload, canCompanyDispute, canConfirmAndRequest, canMerchantBeginRevision,
  canMerchantCancelTransaction, canMerchantIssue, canMerchantMarkPaid, canMerchantSend, latestDispute,
  canRefreshInvoiceStatus, fetchAllSettlementSummaries, isBusinessPartyComplete,
  loadSettlementDetails, mapSettlement, openDocumentInNewWindow, paymentFormForSettlement,
  PAYMENT_STATUS_LABELS, replaceSettlementDetail, requireHttpsUrl,
} from '../src/settlementApi.js';

const detail = {
  id: 's-1', company_id: 'c-secret', merchant_id: 'm-secret', period_ym: '2026-07',
  period_from: '2026-07-01', period_to: '2026-07-31', total_amount: 11000,
  supply_amount: 10000, vat_amount: 1000, settlement_status: 'confirmed',
  tax_invoice_status: 'issued', payment_status: 'partially_paid', due_date: '2026-08-10',
  business_information: { name: '현재 회사명', biz_reg_no: '000' },
  supplier_information: { name: '현재 공급자', biz_reg_no: '999', representative_name: '현재 대표', owner_phone: 'private', bank_name: '그린은행', account_number: '123-456', account_holder: '현재 공급자 예금주' },
  tax_invoices: [{ id: 'provider-internal-id', document_type: 'original', write_date: '2026-07-31',
    supplier_snapshot: { name: '이전 공급자', registration_number: '123', representative: '이전 대표' },
    recipient_snapshot: { name: '발행 당시 회사', registration_number: '456', tax_email: 'tax@example.test' },
    nts_confirm_num: 'approval-from-server', issued_at: '2026-08-01T00:00:00Z' }],
  payments: [
    { id: 'payment-secret-1', amount: 4000, depositor_name: '첫 입금자', deposited_at: '2026-08-09T01:00:00Z', memo: '1차' },
    { id: 'payment-secret-2', amount: 3000, depositor_name: '두 번째 입금자', deposited_at: '2026-08-10T01:00:00Z', memo: '2차' },
  ],
  transactions: [
    { id: 'tx-1', created_at: '2026-07-02T03:00:00Z', employee_name: '김직원', employee_no: 'A-1', department: '개발팀', kind: 'spend', pay_type: 'ledger', item: '식대 사용', meal_window: '중식', product_name: '오늘의 메뉴', tx_code: 'TX-1', supply_amount: 10000, vat_amount: 1000, total_amount: 11000, is_demo: true },
  ],
  events: [{ event_type: 'paid', provider_key: 'secret' }],
};

test('maps public supplier information first and preserves every payment without internal identifiers', () => {
  const row = mapSettlement(detail);
  assert.equal(row.period_start, '2026-07-01');
  assert.equal(row.is_demo, false);
  assert.equal(row.supplier.name, '현재 공급자');
  assert.equal(row.supplier.biz_reg_no, '999');
  assert.equal(row.recipient.name, '발행 당시 회사');
  assert.equal(row.invoice.approval_number, 'approval-from-server');
  assert.deepEqual(row.payments, [
    { amount: 4000, depositor_name: '첫 입금자', deposited_at: '2026-08-09T01:00:00Z', memo: '1차' },
    { amount: 3000, depositor_name: '두 번째 입금자', deposited_at: '2026-08-10T01:00:00Z', memo: '2차' },
  ]);
  assert.equal(row.payment.bank_name, '그린은행');
  assert.equal(row.payment.account_number, '123-456');
  assert.equal(row.payment.account_holder, '현재 공급자 예금주');
  assert.equal(row.payment.amount, 7000);
  assert.equal(row.payment.paid_at, '2026-08-10T01:00:00Z');
  assert.deepEqual(row.transactions, [{
    id: 'tx-1', created_at: '2026-07-02T03:00:00Z', employee_name: '김직원', employee_no: 'A-1',
    department: '개발팀', kind: 'spend', pay_type: 'ledger', meal_window: '중식', item: '중식', tx_code: 'TX-1',
    supply_amount: 10000, vat_amount: 1000, total_amount: 11000, is_demo: true,
    cancelled: false, original_transaction_id: null, cancel_reason: '',
  }]);
  assert.equal('company_id' in row, false);
  assert.equal('merchant_id' in row, false);
  assert.equal('id' in row.invoice, false);
  assert.equal('events' in row, false);
});

test('failed invoice shows the stored Popbill rejection reason before the generic message', () => {
  const failed = (invoice) => mapSettlement({ ...detail, tax_invoice_status: 'failed', tax_invoices: [{ ...detail.tax_invoices[0], ...invoice }] });
  assert.equal(failed({ failure_reason: '팝빌 거절 [-11000005] 발행기한 초과', failure_message: '세금계산서 처리에 실패했어요' }).invoice.failed_reason,
    '팝빌 거절 [-11000005] 발행기한 초과');
  assert.equal(failed({ failure_message: '세금계산서 처리에 실패했어요' }).invoice.failed_reason, '세금계산서 처리에 실패했어요');
  assert.equal(failed({}).invoice.failed_reason, null);
});

test('transaction meal window is carried and has display priority over product names', () => {
  const row = mapSettlement({ transactions: [
    { id: 'lunch', meal_window: '중식', product_name: '김치찌개', item: '식대 사용' },
    { id: 'dinner', meal_window: 'dinner', product_name: '비빔밥' },
    { id: 'product', item: '샌드위치' },
  ] });

  assert.deepEqual(row.transactions.map(({ meal_window, item }) => ({ meal_window, item })), [
    { meal_window: '중식', item: '중식' },
    { meal_window: '석식', item: '석식' },
    { meal_window: '', item: '샌드위치' },
  ]);
});

test('transaction display never invents a 식대 사용 fallback', () => {
  const row = mapSettlement({ transactions: [
    { id: 'legacy', item: '식대 사용' },
    { id: 'empty' },
  ] });

  assert.deepEqual(row.transactions.map((transaction) => transaction.item), ['-', '-']);
  assert.equal(row.transactions.some((transaction) => transaction.item === '식대 사용'), false);
});

test('does not invent invoice or payment metadata for list rows', () => {
  const row = mapSettlement({ id: 's-2', period_ym: '2026-06', total_amount: 10 });
  assert.equal(row.invoice, null);
  assert.equal(row.supplier.name, '');
  assert.equal(row.payment.amount, 0);
  assert.deepEqual(row.payments, []);
  assert.deepEqual(row.transactions, []);
});

test('replaces a mutated settlement with its refreshed detail without losing business or evidence data', () => {
  const previous = mapSettlement(detail);
  const refreshedDetail = { ...detail, settlement_status: 'sent', updated_at: '2026-08-02T00:00:00Z' };
  const rows = replaceSettlementDetail([previous], refreshedDetail);

  assert.equal(rows[0].settlement_status, 'sent');
  assert.equal(rows[0].updated_at, '2026-08-02T00:00:00Z');
  assert.equal(rows[0].recipient.name, '발행 당시 회사');
  assert.equal(rows[0].recipient.biz_reg_no, '456');
  assert.equal(rows[0].supplier.name, '현재 공급자');
  assert.equal(rows[0].transactions.length, 1);
  assert.equal(rows[0].transactions[0].id, 'tx-1');
});

test('preserves hydrated detail fields when an action refresh returns only a summary', () => {
  const previous = mapSettlement(detail);
  const summary = {
    id: detail.id,
    period_ym: detail.period_ym,
    period_from: detail.period_from,
    period_to: detail.period_to,
    total_amount: detail.total_amount,
    supply_amount: detail.supply_amount,
    vat_amount: detail.vat_amount,
    settlement_status: 'revising',
    tax_invoice_status: detail.tax_invoice_status,
    payment_status: detail.payment_status,
    updated_at: '2026-08-03T00:00:00Z',
  };

  const [row] = replaceSettlementDetail([previous], summary);

  assert.equal(row.settlement_status, 'revising');
  assert.equal(row.updated_at, '2026-08-03T00:00:00Z');
  assert.deepEqual(row.recipient, previous.recipient);
  assert.deepEqual(row.supplier, previous.supplier);
  assert.deepEqual(row.invoice, previous.invoice);
  assert.deepEqual(row.payments, previous.payments);
  assert.deepEqual(row.payment, previous.payment);
  assert.deepEqual(row.transactions, previous.transactions);
});

test('action eligibility exactly follows explicit review and payment lifecycle', () => {
  const sent = { settlement_status: 'sent', tax_invoice_status: 'not_requested' };
  assert.equal(canConfirmAndRequest(sent), true);
  assert.equal(canCompanyDispute(sent), true);
  assert.equal(canConfirmAndRequest({ settlement_status: 'draft', tax_invoice_status: 'not_requested' }), false);
  assert.equal(canCompanyDispute({ settlement_status: 'revising', tax_invoice_status: 'not_requested' }), false);
  assert.equal(canMerchantSend({ settlement_status: 'draft', tax_invoice_status: 'not_requested' }), true);
  assert.equal(canMerchantSend({ settlement_status: 'revising', tax_invoice_status: 'not_requested' }), true);
  assert.equal(canMerchantSend(sent), false);
  assert.equal(canMerchantSend({ settlement_status: 'draft', tax_invoice_status: 'not_requested', is_demo: true }), false);
  assert.equal(canConfirmAndRequest({ settlement_status: 'sent', tax_invoice_status: 'not_requested', is_demo: true }), false);
  assert.equal(canCompanyDispute({ settlement_status: 'sent', tax_invoice_status: 'not_requested', is_demo: true }), false);
  assert.equal(canMerchantBeginRevision({ settlement_status: 'disputed', tax_invoice_status: 'not_requested' }), true);
  assert.equal(canMerchantBeginRevision({ settlement_status: 'sent', tax_invoice_status: 'not_requested' }), false);
  assert.equal(canMerchantBeginRevision({ settlement_status: 'disputed', tax_invoice_status: 'not_requested', is_demo: true }), false);
  for (const [settlement_status, tax_invoice_status] of [
    ['confirmed', 'requested'], ['confirmed', 'failed'],
  ]) assert.equal(canMerchantIssue({ settlement_status, tax_invoice_status }), true);
  assert.equal(canMerchantIssue({ settlement_status: 'sent', tax_invoice_status: 'not_requested' }), false);
  assert.equal(canMerchantIssue({ settlement_status: 'sent', tax_invoice_status: 'failed' }), false);
  assert.equal(canMerchantIssue({ settlement_status: 'finalized', tax_invoice_status: 'failed' }), false);
  assert.equal(canMerchantIssue({ settlement_status: 'confirmed', tax_invoice_status: 'issued' }), false);
  assert.equal(canMerchantIssue({ settlement_status: 'confirmed', tax_invoice_status: 'requested', is_demo: true }), false);
  assert.equal(canMerchantMarkPaid({ settlement_status: 'confirmed', tax_invoice_status: 'nts_accepted', payment_status: 'unpaid' }), true);
  assert.equal(canMerchantMarkPaid({ settlement_status: 'completed', tax_invoice_status: 'issued', payment_status: 'paid' }), true);
  assert.equal(canMerchantMarkPaid({ settlement_status: 'sent', tax_invoice_status: 'issued', payment_status: 'unpaid' }), false);
  assert.equal(canMerchantMarkPaid({ settlement_status: 'disputed', tax_invoice_status: 'issued', payment_status: 'unpaid' }), false);
  assert.equal(canMerchantMarkPaid({ settlement_status: 'cancelled', tax_invoice_status: 'issued', payment_status: 'unpaid' }), false);
  assert.equal(canMerchantMarkPaid({ settlement_status: 'confirmed', tax_invoice_status: 'issued', is_demo: true }), false);
  assert.equal(canRefreshInvoiceStatus({ tax_invoice_status: 'issuing' }), true);
  assert.equal(canRefreshInvoiceStatus({ tax_invoice_status: 'requested' }), false);
  assert.equal(canRefreshInvoiceStatus({ tax_invoice_status: 'issued', is_demo: true }), false);
});

test('payment labels cover the live backend enum and optional unpaid compatibility value', () => {
  assert.deepEqual(Object.keys(PAYMENT_STATUS_LABELS).sort(),
    ['matching', 'overpaid', 'paid', 'partially_paid', 'unmatched', 'unpaid']);
  for (const value of ['matching', 'partially_paid', 'paid', 'overpaid', 'unmatched', 'unpaid']) {
    assert.match(PAYMENT_STATUS_LABELS[value], /[가-힣]/);
  }
});

test('business party completeness is a production-safe validation helper', () => {
  const complete = Object.fromEntries(['biz_reg_no', 'name', 'representative_name', 'address', 'business_type', 'business_item', 'tax_invoice_email', 'contact_name', 'contact_phone'].map((key) => [key, key]));
  assert.equal(isBusinessPartyComplete(complete), true);
  assert.equal(isBusinessPartyComplete({ ...complete, address: ' ' }), false);
});

test('loads every list page and rejects duplicate ids or a reached hard cap', async () => {
  const calls = [];
  const rows = await fetchAllSettlementSummaries(async ({ limit, offset }) => {
    calls.push([limit, offset]);
    return { items: Array.from({ length: offset === 0 ? 100 : 3 }, (_, index) => ({ id: `s-${offset + index}` })) };
  });
  assert.equal(rows.length, 103);
  assert.deepEqual(calls, [[100, 0], [100, 100]]);
  await assert.rejects(() => fetchAllSettlementSummaries(async ({ offset }) => ({ items: offset ? [{ id: 'same' }] : Array.from({ length: 100 }, (_, i) => ({ id: i ? `s-${i}` : 'same' })) })), /duplicate/i);
  await assert.rejects(() => fetchAllSettlementSummaries(async ({ offset }) => ({ items: Array.from({ length: 100 }, (_, i) => ({ id: `${offset}-${i}` })) }), { maxPages: 2 }), /limit/i);
});

test('loads details in bounded batches and preserves successes with failure metadata', async () => {
  let active = 0; let maxActive = 0;
  const summaries = Array.from({ length: 23 }, (_, index) => ({ id: `s-${index}` }));
  const result = await loadSettlementDetails(summaries, async (item) => {
    active += 1; maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 1));
    active -= 1;
    if (item.id === 's-7') throw new Error('404');
    return { ...item, total_amount: 1 };
  }, { batchSize: 10 });
  assert.equal(maxActive, 10);
  assert.equal(result.rows.length, 22);
  assert.deepEqual(result.failures.map((failure) => failure.id), ['s-7']);
});

test('document popup is opened synchronously, navigated only to HTTPS, and closed on failure', async () => {
  let resolved = false;
  const handle = { opener: {}, closed: false, location: { replace(url) { this.url = url; } }, close() { this.closed = true; } };
  const open = () => { assert.equal(resolved, false); return handle; };
  await openDocumentInNewWindow(open, async () => { resolved = true; return 'https://example.test/doc'; });
  assert.equal(handle.opener, null);
  assert.equal(handle.location.url, 'https://example.test/doc');
  const failed = { opener: {}, closed: false, location: {}, close() { this.closed = true; } };
  await assert.rejects(() => openDocumentInNewWindow(() => failed, async () => 'http://bad.test'), /안전하지 않은/);
  assert.equal(failed.closed, true);
  await assert.rejects(() => openDocumentInNewWindow(() => null, async () => { throw new Error('must not load'); }), /팝업/);
});

test('document URLs must be valid HTTPS URLs', () => {
  assert.equal(requireHttpsUrl('https://example.test/doc'), 'https://example.test/doc');
  assert.throws(() => requireHttpsUrl('http://example.test/doc'), /안전하지 않은/);
  assert.throws(() => requireHttpsUrl('javascript:alert(1)'), /안전하지 않은/);
  assert.throws(() => requireHttpsUrl('not a url'), /올바르지/);
});

test('payment form defaults to remaining amount and payload exactly matches backend schema', () => {
  const form = paymentFormForSettlement(mapSettlement(detail), new Date('2026-08-11T03:04:00Z'));
  assert.equal(form.amount, '4000');
  assert.equal(form.depositor_name, '발행 당시 회사');
  assert.match(form.deposited_at, /^2026-08-11T\d{2}:04$/);
  const payload = buildPaymentPayload({ ...form, depositor_name: ' 입금자 ', memo: ' 메모 ' }, 'key-1');
  assert.deepEqual(payload, {
    amount: 4000, depositor_name: '입금자', deposited_at: new Date(form.deposited_at).toISOString(), memo: '메모', idempotency_key: 'key-1',
  });
  assert.throws(() => buildPaymentPayload({ ...form, amount: '1.5' }, 'key'), /입금액/);
  assert.throws(() => buildPaymentPayload({ ...form, depositor_name: ' ' }, 'key'), /입금자/);
});

test('latest dispute reason comes from the event log; other events and blank reasons are ignored', () => {
  assert.equal(latestDispute(undefined), null);
  assert.equal(latestDispute([{ event_type: 'merchant_sent', payload: { reason: 'x' } }, { event_type: 'company_disputed', payload: { reason: '  ' } }]), null);
  const events = [
    { event_type: 'company_disputed', payload: { reason: '첫 번째 이의' }, created_at: '2026-11-01T01:00:00Z' },
    { event_type: 'merchant_revision_started', payload: {}, created_at: '2026-11-02T01:00:00Z' },
    { event_type: 'company_disputed', payload: { reason: ' 15일은 식사하지 않았어요 ' }, created_at: '2026-11-03T01:00:00Z' },
  ];
  assert.deepEqual(latestDispute(events), { reason: '15일은 식사하지 않았어요', at: '2026-11-03T01:00:00Z', count: 2 });
  assert.deepEqual(mapSettlement({ id: 's', events }).dispute.reason, '15일은 식사하지 않았어요');
  assert.equal(mapSettlement({ id: 's' }).dispute, null);
});

test('a meal can be cancelled only as a live ledger spend of a draft or revising settlement', () => {
  const spend = { id: 1, kind: 'spend', pay_type: 'ledger', cancelled: false };
  const revising = { settlement_status: 'revising', tax_invoice_status: 'not_requested' };
  assert.equal(canMerchantCancelTransaction(revising, spend), true);
  assert.equal(canMerchantCancelTransaction({ ...revising, settlement_status: 'draft' }, spend), true);
  for (const status of ['sent', 'disputed', 'confirmed', 'completed']) {
    assert.equal(canMerchantCancelTransaction({ ...revising, settlement_status: status }, spend), false);
  }
  assert.equal(canMerchantCancelTransaction({ ...revising, tax_invoice_status: 'requested' }, spend), false);
  assert.equal(canMerchantCancelTransaction({ ...revising, is_demo: true }, spend), false);
  assert.equal(canMerchantCancelTransaction(revising, { ...spend, cancelled: true }), false);
  assert.equal(canMerchantCancelTransaction(revising, { ...spend, kind: 'cancel' }), false);
  assert.equal(canMerchantCancelTransaction(revising, { ...spend, pay_type: 'subsidized' }), false);
  assert.equal(canMerchantCancelTransaction(revising, undefined), false);
  const mapped = mapSettlement({ transactions: [
    { id: 1, kind: 'spend', pay_type: 'ledger', cancelled: true, total_amount: 8800 },
    { id: 2, kind: 'cancel', pay_type: 'ledger', original_transaction_id: 1, cancel_reason: ' 중복 결제 ', total_amount: -8800 },
  ] }).transactions;
  assert.deepEqual(mapped.map(({ cancelled, original_transaction_id, cancel_reason }) => [cancelled, original_transaction_id, cancel_reason]),
    [[true, null, ''], [false, 1, '중복 결제']]);
});

test('billing overview: month range and supplier filter, paid and unpaid totals', async () => {
  const { billingOverview, settlementPaid, mapSettlement: map } = await import('../src/settlementApi.js');
  const row = (id, ym, name, extra = {}) => map({ id, period_ym: ym, total_amount: 80000, supplier_information: { name }, ...extra });
  const rows = [
    row('a', '2026-09', '그린잇', { paid_amount: 0 }),
    row('b', '2026-07', '그린잇', { paid_amount: 80000, payment_status: 'paid' }),
    row('c', '2026-06', '그린잇', { paid_amount: 30000, payment_status: 'partially_paid' }),
    row('d', '2026-06', '다른식당', { paid_amount: 80000 }),
    row('e', '2026-05', '그린잇', { paid_amount: 80000 }),
    row('f', '2026-08', '그린잇', { paid_amount: 0, is_demo: true }),
  ];
  const all = billingOverview(rows, { from: '2026-06', to: '2026-09' });
  assert.deepEqual(all.rows.map((item) => item.id), ['a', 'b', 'c', 'd', 'f']);
  assert.deepEqual(all.totals, { total: 320000, paid: 190000, unpaid: 130000 });       // the demo row is listed, not added
  const one = billingOverview(rows, { from: '2026-06', to: '2026-09', supplier: '그린잇' });
  assert.deepEqual(one.rows.map((item) => item.id), ['a', 'b', 'c', 'f']);
  assert.deepEqual(one.totals, { total: 240000, paid: 110000, unpaid: 130000 });
  assert.deepEqual(settlementPaid(rows[2]), { paid: 30000, unpaid: 50000 });
  // The restaurant list filters by the company billed, not by the supplier.
  const billed = [map({ id: 'm1', period_ym: '2026-09', total_amount: 50000, paid_amount: 20000, business_information: { name: '가나상사' } }),
    map({ id: 'm2', period_ym: '2026-09', total_amount: 70000, paid_amount: 70000, business_information: { name: '다라물산' } })];
  const byCompany = billingOverview(billed, { from: '2026-09', to: '2026-09', supplier: '가나상사', nameOf: (item) => item.recipient?.name });
  assert.deepEqual(byCompany.rows.map((item) => item.id), ['m1']);
  assert.deepEqual(byCompany.totals, { total: 50000, paid: 20000, unpaid: 30000 });
  // An older server sends no paid_amount: a paid settlement counts in full, others as unpaid.
  assert.deepEqual(settlementPaid(row('g', '2026-04', '그린잇', { payment_status: 'paid' })), { paid: 80000, unpaid: 0 });
  assert.deepEqual(settlementPaid(row('h', '2026-04', '그린잇')), { paid: 0, unpaid: 80000 });
  // A detail carries the payments themselves; overpayment never shows a negative 미수금.
  assert.deepEqual(settlementPaid(map({ id: 'i', total_amount: 80000, payments: [{ amount: 50000 }, { amount: 40000 }] })), { paid: 90000, unpaid: 0 });
});
