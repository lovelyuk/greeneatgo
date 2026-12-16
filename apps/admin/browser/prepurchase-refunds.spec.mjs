import { expect, test } from '@playwright/test';
import { adminLogin } from './admin-fixture.mjs';

// Refund of a prepaid purchase the company paid through the provider: the company asks, the restaurant approves.
const ORDER = `GE-P-${'a'.repeat(32)}`;
const OTHER = `GE-P-${'b'.repeat(32)}`;
const refund = (extra = {}) => ({ status: null, requested_at: null, reason: null, rejected_reason: null, can_request: true, can_withdraw: false, blocked: null, ...extra });
const batch = (id, date, quantity, remaining, extra = {}) => ({ id, purchased_at: `${date}T03:00:00Z`, purchase_quantity: quantity, unit_price: 7500, total_amount: quantity * 7500,
  remaining_quantity: remaining, used_quantity: quantity - remaining, paid_by: null, order_id: null, refund: null, ...extra });

test('a prepaid company asks for a refund of an unused purchase and can withdraw it', async ({ page, context }) => {
  const state = { calls: [], batches: [
    batch('b3', '2026-12-16', 10, 10, { paid_by: 'card', order_id: ORDER, refund: refund() }),
    batch('b2', '2026-12-10', 20, 15, { paid_by: 'bank', order_id: OTHER, refund: refund({ can_request: false, blocked: 'used' }) }),
    batch('b1', '2026-08-04', 100, 100),
  ] };
  const overview = () => ({ enabled: true, prepurchase_only: true, low_remaining: 10, total_purchased: 130, total_remaining: 125, purchase_available: true, max_purchase_quantity: 1000,
    refunded: [{ merchant_name: '합성식당', quantity: 5, amount: 37500, refunded_at: '2026-12-01T03:00:00Z', reason: '중복 결제' }],
    items: [{ merchant_id: 'm-1', merchant_name: '합성식당', link_status: 'active', unit_price: 7500, can_purchase: true, purchased_quantity: 130, remaining_quantity: 125, batches: state.batches }] });
  await adminLogin(page, context, { role: 'company_admin', overrides: { '/admin/company-prepurchase': overview() } });   // the menu appears for a prepaid company
  await page.route('**/api-fixture/admin/company-prepurchase**', (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api-fixture', '');
    const method = route.request().method();
    if (path.endsWith('/refund-request')) {
      state.calls.push({ method, path, body: method === 'POST' ? route.request().postDataJSON() : null });
      state.batches = state.batches.map((item) => (item.order_id === ORDER ? { ...item, refund: method === 'POST'
        ? refund({ status: 'requested', can_request: false, can_withdraw: true, reason: '수량을 잘못 입력' }) : refund() } : item));
      return route.fulfill({ json: { ok: true, data: { order_id: ORDER } } });
    }
    if (path.includes('/tax-invoices')) return route.fulfill({ json: { ok: true, data: { available: true, items: [] } } });
    return route.fulfill({ json: { ok: true, data: overview() } });
  });
  await page.getByRole('navigation', { name: '업체 관리자 메뉴' }).getByRole('button', { name: '선구매 현황', exact: true }).click();
  const table = page.locator('.company-prepurchase-page table').first();
  await expect(table.locator('thead th')).toHaveText(['구매일', '구매 수량', '단가', '구매 금액', '사용', '남음', '결제 방법', '환불']);
  const rows = table.locator('tbody tr');
  await expect(rows.nth(1).locator('td').nth(7)).toHaveText('사용함 · 환불 불가');
  await expect(rows.nth(2).locator('td').nth(7)).toHaveText('-');                       // registered by the restaurant
  await expect(page.getByRole('heading', { name: '환불 내역' })).toBeVisible();
  await expect(page.locator('.company-prepurchase-page table').nth(1).locator('tbody td')).toHaveText(['2026-12-01', '합성식당', '5식', '₩37,500', '중복 결제']);

  await rows.nth(0).getByRole('button', { name: /환불 요청/ }).click();
  const dialog = page.getByRole('dialog', { name: '환불 요청' });
  await expect(dialog).toContainText('10식');
  await expect(dialog).toContainText('₩75,000');
  await expect(dialog.getByRole('button', { name: '환불 요청', exact: true })).toBeDisabled();
  await dialog.getByLabel('환불 사유').fill('수량을 잘못 입력');
  if (process.env.SHOT_DIR) { await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOT_DIR}/prepaid-refund-company.png` }); }
  await dialog.getByRole('button', { name: '환불 요청', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: '환불을 요청했어요' })).toBeVisible();
  expect(state.calls).toEqual([{ method: 'POST', path: `/admin/company-prepurchase/orders/${ORDER}/refund-request`, body: { reason: '수량을 잘못 입력' } }]);
  await expect(rows.nth(0).locator('td').nth(7)).toContainText('환불 요청됨');
  page.once('dialog', (confirm) => confirm.accept());
  await rows.nth(0).getByRole('button', { name: '요청 취소' }).click();
  await expect(page.getByRole('status').filter({ hasText: '환불 요청을 취소했어요' })).toBeVisible();
  expect(state.calls.at(-1)).toEqual({ method: 'DELETE', path: `/admin/company-prepurchase/orders/${ORDER}/refund-request`, body: null });
  await expect(rows.nth(0).getByRole('button', { name: /환불 요청/ })).toBeVisible();
});

test('the restaurant approves or rejects a prepaid refund request', async ({ page, context }) => {
  const item = (order, extra = {}) => ({ order_id: order, company_name: '선구매상사', quantity: 10, amount: 75000, paid_by: 'card', purchased_at: '2026-12-16T03:00:00Z',
    requested_at: '2026-12-16T05:00:00Z', reason: '수량을 잘못 입력', refunded_at: null, status: 'requested', can_decide: true, can_resume: false, ...extra });
  const state = { posts: [], fail: true, items: [item(ORDER), item(OTHER, { company_name: '다른상사', quantity: 2, amount: 15000, paid_by: 'bank' })] };
  await adminLogin(page, context, { role: 'merchant_admin' });
  await page.route('**/api-fixture/admin/merchant/prepurchase-refunds**', (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api-fixture', '');
    if (route.request().method() === 'POST') {
      state.posts.push({ path, body: route.request().postDataJSON() });
      if (path.endsWith('/reject')) { state.items = state.items.filter((entry) => !path.includes(entry.order_id)); return route.fulfill({ json: { ok: true, data: { rejected: true } } }); }
      if (state.fail) return route.fulfill({ status: 409, json: { detail: { code: 'PREPURCHASE_ALREADY_USED', message: '업체가 이미 식권을 사용해 환불할 수 없어요' } } });
      state.items = state.items.map((entry) => (path.includes(entry.order_id) ? { ...entry, status: 'refunded', can_decide: false, refunded_at: '2026-12-16T06:00:00Z' } : entry));
      return route.fulfill({ json: { ok: true, data: { status: 'refunded', refund_amount: 75000 } } });
    }
    return route.fulfill({ json: { ok: true, data: { available: true, items: state.items } } });
  });
  const nav = page.getByRole('navigation', { name: '식당 관리자 메뉴' });
  await nav.getByRole('button', { name: '업체 정보', exact: true }).click();
  await page.getByRole('button', { name: '선구매', exact: true }).click();
  const panel = page.getByRole('article', { name: '선구매 환불 요청' });
  await expect(panel.locator('thead th')).toHaveText(['처리', '업체명', '구매일', '수량', '금액', '결제 방법', '사유', '상태']);
  const rows = panel.locator('tbody tr');
  await expect(rows.nth(0).locator('td').nth(4)).toHaveText('₩75,000');
  await expect(rows.nth(0).locator('td').nth(6)).toHaveText('수량을 잘못 입력');
  if (process.env.SHOT_DIR) { await page.mouse.move(0, 0); await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOT_DIR}/prepaid-refund-merchant.png`, fullPage: true }); }
  const asked = [];
  page.once('dialog', (confirm) => { asked.push(confirm.message()); confirm.dismiss(); });
  await rows.nth(0).getByRole('button', { name: '선구매상사 환불 승인' }).click();
  expect(asked[0]).toContain('키움페이에서 취소');
  expect(state.posts).toEqual([]);
  page.once('dialog', (confirm) => confirm.accept());
  await rows.nth(0).getByRole('button', { name: '선구매상사 환불 승인' }).click();
  await expect(panel.getByRole('alert')).toContainText('이미 식권을 사용해');
  state.fail = false;
  page.once('dialog', (confirm) => confirm.accept());
  await rows.nth(0).getByRole('button', { name: '선구매상사 환불 승인' }).click();
  await expect(panel.getByRole('status')).toContainText('환불했어요');
  await expect(rows.nth(0).locator('td').nth(7)).toContainText('환불 완료');
  await expect(rows.nth(0).getByRole('button')).toHaveCount(0);
  // reject the other one with a reason
  await rows.nth(1).getByRole('button', { name: '다른상사 환불 거절' }).click();
  const dialog = page.getByRole('dialog', { name: '환불 거절' });
  await expect(dialog.getByRole('button', { name: '거절', exact: true })).toBeDisabled();
  await dialog.getByLabel('거절 사유').fill('이미 식사를 준비했습니다');
  await dialog.getByRole('button', { name: '거절', exact: true }).click();
  await expect(panel.getByRole('status')).toContainText('거절했어요');
  await expect(rows).toHaveCount(1);
  expect(state.posts.at(-1)).toEqual({ path: `/admin/merchant/prepurchase-refunds/${OTHER}/reject`, body: { reason: '이미 식사를 준비했습니다' } });
  expect(state.posts.filter((post) => post.path.endsWith('/approve'))).toHaveLength(2);
});
