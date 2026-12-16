import { expect, test } from '@playwright/test';
import { adminLogin } from './admin-fixture.mjs';

// A tax invoice per prepaid purchase: the company asks (never for a card purchase), the restaurant issues.
const B = (n) => `3333333${n}-3333-4333-8333-333333333333`;
const INV = '44444444-4444-4444-8444-444444444444';
const invoice = (extra = {}) => ({ id: INV, status: 'requested', tax_type: 'taxable', write_date: '2026-12-01', supply_amount: 681818, vat_amount: 68182, total_amount: 750000,
  requested_at: '2026-12-16T03:00:00+00:00', issued_at: null, failure_message: null, ...extra });
const purchase = (n, extra = {}) => ({ batch_id: B(n), merchant_name: '합성식당', purchased_at: '2026-11-30T16:30:00+00:00', quantity: 100, unit_price: 7500, total_amount: 750000,
  paid_by: null, invoice: null, can_request: true, ...extra });
const prepaidOnly = { enabled: true, prepurchase_only: true, low_remaining: 10, total_purchased: 105, total_remaining: 105, items: [], purchase_available: false };

test('a prepaid company asks for a tax invoice per purchase, but not for a card purchase', async ({ page, context }) => {
  const state = { posts: [], items: [
    purchase(1),
    purchase(2, { quantity: 2, total_amount: 15000, purchased_at: '2026-12-10T03:00:00+00:00', paid_by: 'card', can_request: false }),
    purchase(3, { quantity: 3, total_amount: 22500, purchased_at: '2026-12-11T03:00:00+00:00', paid_by: 'bank', can_request: false,
      invoice: invoice({ id: 'i3', status: 'issued', total_amount: 22500, supply_amount: 20455, vat_amount: 2045, write_date: '2026-12-11', issued_at: '2026-12-12T03:00:00+00:00' }) }),
  ] };
  await adminLogin(page, context, { role: 'company_admin', overrides: { '/admin/company-prepurchase': prepaidOnly } });
  await page.route('**/api-fixture/admin/company-prepurchase/tax-invoices**', (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api-fixture', '');
    if (route.request().method() === 'POST') {
      state.posts.push(path);
      state.items = state.items.map((item) => (path.includes(item.batch_id) ? { ...item, can_request: false, invoice: invoice() } : item));
      return route.fulfill({ json: { ok: true, data: { id: INV, status: 'requested' } } });
    }
    return route.fulfill({ json: { ok: true, data: { available: true, items: state.items } } });
  });
  const nav = page.getByRole('navigation', { name: '업체 관리자 메뉴' });
  await expect(nav.getByRole('button', { name: '청구 내역', exact: true })).toHaveCount(0);
  await nav.getByRole('button', { name: '세금계산서', exact: true }).click();
  const panel = page.getByRole('article', { name: '선구매 세금계산서' });
  await expect(panel.locator('thead th')).toHaveText(['구매일', '식당', '수량', '구매 금액', '결제 방법', '세금계산서', '작성일자', '처리']);
  const rows = panel.locator('tbody tr');
  await expect(rows).toHaveCount(3);
  // 16:30 UTC on Nov 30 is Dec 1 in Korea.
  await expect(rows.nth(0).locator('td')).toHaveText(['2026-12-01', '합성식당', '100식', '₩750,000', '식당 등록', '미요청', '-', '세금계산서 요청']);
  await expect(rows.nth(1).locator('td').nth(4)).toHaveText('카드 결제');
  await expect(rows.nth(1).locator('td').nth(5)).toHaveText('카드 전표');
  await expect(rows.nth(1).getByRole('button')).toHaveCount(0);
  await expect(rows.nth(2).locator('td').nth(5)).toHaveText('발행 완료');
  await expect(rows.nth(2).getByRole('button')).toHaveText(['보기', 'PDF']);
  // The monthly (settlement) invoice list is not shown to a company that is never billed monthly.
  await expect(page.getByText('수신 전용')).toHaveCount(0);
  if (process.env.SHOT_DIR) { await page.mouse.move(0, 0); await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOT_DIR}/prepaid-invoice-company.png` }); }

  const asked = [];
  page.once('dialog', (dialog) => { asked.push(dialog.message()); dialog.dismiss(); });
  await rows.nth(0).getByRole('button', { name: '세금계산서 요청' }).click();
  expect(asked[0]).toContain('100식');
  expect(state.posts).toEqual([]);
  page.once('dialog', (dialog) => dialog.accept());
  await rows.nth(0).getByRole('button', { name: '세금계산서 요청' }).click();
  await expect(page.getByRole('status').filter({ hasText: '세금계산서를 요청했어요' })).toBeVisible();
  expect(state.posts).toEqual([`/admin/company-prepurchase/tax-invoices/${B(1)}/request`]);
  await expect(rows.nth(0).locator('td').nth(5)).toHaveText('발급 요청');
  await expect(rows.nth(0).locator('td').nth(6)).toHaveText('2026-12-01');
  await expect(rows.nth(0).getByRole('button')).toHaveCount(0);
});

test('the restaurant issues a requested prepaid tax invoice and sees a refusal reason', async ({ page, context }) => {
  const state = { posts: [], fail: true, items: [
    { ...invoice(), company_name: '선구매상사', purchased_at: '2026-11-30T16:30:00+00:00', quantity: 100, unit_price: 7500, can_issue: true },
  ] };
  await adminLogin(page, context, { role: 'merchant_admin' });
  await page.route('**/api-fixture/admin/merchant/prepurchase-tax-invoices**', (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api-fixture', '');
    if (route.request().method() === 'POST') {
      state.posts.push(path);
      if (state.fail) {
        state.items = state.items.map((item) => ({ ...item, status: 'failed', failure_message: '팝빌 거절 [-11001021] 사업자번호 오류' }));
        return route.fulfill({ status: 422, json: { detail: { code: 'POPBILL_ISSUE_REJECTED', message: '세금계산서 발행이 거절됐어요' } } });
      }
      state.items = state.items.map((item) => ({ ...item, status: 'issued', failure_message: null, can_issue: false }));
      return route.fulfill({ json: { ok: true, data: { id: INV, status: 'issued', reconciled: false } } });
    }
    return route.fulfill({ json: { ok: true, data: { available: true, items: state.items } } });
  });
  await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '세금계산서', exact: true }).click();
  const panel = page.getByRole('article', { name: '선구매 세금계산서 요청' });
  await expect(panel.locator('thead th')).toHaveText(['처리', '업체명', '구매일', '수량', '공급가액', '세액', '합계', '작성일자', '상태']);
  const row = panel.locator('tbody tr').first();
  await expect(row.locator('td').nth(1)).toHaveText('선구매상사');
  await expect(row.locator('td').nth(4)).toHaveText('₩681,818');
  await expect(row.locator('td').nth(5)).toHaveText('₩68,182');
  await expect(row.locator('td').nth(8)).toHaveText('발급 요청');
  if (process.env.SHOT_DIR) { await page.mouse.move(0, 0); await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOT_DIR}/prepaid-invoice-merchant.png`, fullPage: true }); }
  const asked = [];
  page.once('dialog', (dialog) => { asked.push(dialog.message()); dialog.accept(); });
  await row.getByRole('button', { name: '선구매상사 선구매 세금계산서 발행' }).click();
  expect(asked[0]).toContain('국세청으로 전송');
  await expect(panel.getByRole('alert')).toContainText('발행이 거절됐어요');
  await expect(row.locator('td').nth(8)).toContainText('발행 실패');
  await expect(row.locator('td').nth(8)).toContainText('-11001021');
  state.fail = false;
  page.once('dialog', (dialog) => dialog.accept());
  await row.getByRole('button', { name: '선구매상사 선구매 세금계산서 발행' }).click();
  await expect(panel.getByRole('status')).toContainText('세금계산서를 발행했어요');
  await expect(row.locator('td').nth(8)).toHaveText('발행 완료');
  await expect(row.getByRole('button')).toHaveText(['보기', 'PDF']);
  expect(state.posts).toEqual([`/admin/merchant/prepurchase-tax-invoices/${INV}/issue`, `/admin/merchant/prepurchase-tax-invoices/${INV}/issue`]);
});
