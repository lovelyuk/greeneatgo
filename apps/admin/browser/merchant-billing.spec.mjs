import { test, expect } from '@playwright/test';
import { adminLogin, COMPANY_ID, MERCHANT_ID } from './admin-fixture.mjs';

// Restaurant 매출 정산 list: the same layout as the company 청구 내역 list, filtered by company.
const id = (n) => `6666666${n}-5555-4555-8555-555555555555`;
const now = new Date();
const ymAgo = (months) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 15)).toISOString().slice(0, 7);
const row = (n, ym, company, settlement, tax, payment, paid) => ({
  id: id(n), company_id: COMPANY_ID, merchant_id: MERCHANT_ID, period_ym: ym, period_from: `${ym}-01`, period_to: `${ym}-28`,
  total_amount: 80000, supply_amount: 72727, vat_amount: 7273, settlement_status: settlement, tax_invoice_status: tax,
  payment_status: payment, paid_amount: paid, is_demo: false, business_information: { name: company },
});

test('restaurant 매출 정산 lists settlements with filters, totals and paid / unpaid amounts', async ({ page, context }) => {
  const items = [
    row(1, ymAgo(1), '가나상사', 'draft', 'not_requested', 'unpaid', 0),
    row(2, ymAgo(2), '가나상사', 'confirmed', 'issued', 'partially_paid', 30000),
    row(3, ymAgo(3), '다라물산', 'confirmed', 'issued', 'paid', 80000),
    row(4, ymAgo(14), '가나상사', 'confirmed', 'issued', 'paid', 80000),      // older than the default 12 months
  ];
  await adminLogin(page, context, { role: 'merchant_admin' });
  await page.route('**/api-fixture/admin/merchant/settlements**', (route) => route.fulfill({ json: { ok: true, data: { items } } }));
  await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '매출 정산' }).click();

  const filter = page.getByRole('form', { name: '매출 정산 조회 조건' });
  await expect(filter.getByRole('button', { name: '조회 기간' })).toBeVisible();
  await expect(filter.getByLabel('업체명').locator('option')).toHaveText(['전체', '가나상사', '다라물산']);
  const table = page.locator('.billing-table');
  await expect(table.locator('thead th')).toHaveText(['정산월', '업체명', '정산금액', '정산', '세금계산서', '결제금액', '미수금', '주요 액션']);
  await expect(table.locator('tbody tr')).toHaveCount(3);
  await expect(page.getByRole('tablist', { name: '정산월' })).toHaveCount(0);      // the month tabs are gone

  const totals = page.getByRole('region', { name: '정산 요약' });
  await expect(totals.locator('.billing-total-all strong')).toHaveText('₩240,000');
  await expect(totals.locator('.billing-total-paid strong')).toHaveText('₩110,000');
  await expect(totals.locator('.billing-total-unpaid strong')).toHaveText('₩130,000');
  await expect(totals.locator('.billing-total-unpaid')).toContainText('아직 입금되지 않은 금액');

  const rows = table.locator('tbody tr');
  await expect(rows.nth(0).locator('td').nth(1)).toHaveText('가나상사');
  await expect(rows.nth(0).locator('td').nth(6)).toHaveText('₩80,000');
  // The restaurant's own next step stays on the row button.
  await expect(rows.nth(0).getByRole('button', { name: '업체에 정산서 발송', exact: true })).toBeVisible();
  await expect(rows.nth(1).locator('td').nth(5)).toHaveText('₩30,000');
  await expect(rows.nth(1).locator('td').nth(6)).toHaveText('₩50,000');
  await expect(rows.nth(1).locator('td').nth(6)).toHaveClass(/is-owed/);
  await expect(rows.nth(2).locator('td').nth(6)).not.toHaveClass(/is-owed/);
  if (process.env.SHOT_DIR) { await page.mouse.move(0, 0); await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/merchant-billing.png`, fullPage: true }); }

  await filter.getByLabel('업체명').selectOption({ label: '다라물산' });
  await expect(rows).toHaveCount(3);                                       // applies on 조회 only
  await filter.getByRole('button', { name: '조회', exact: true }).click();
  await expect(rows).toHaveCount(1);
  await expect(totals.locator('.billing-total-all strong')).toHaveText('₩80,000');
  await expect(totals.locator('.billing-total-unpaid strong')).toHaveText('₩0');
});
