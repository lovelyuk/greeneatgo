import { test, expect } from '@playwright/test';
import { adminLogin, COMPANY_ID, MERCHANT_ID } from './admin-fixture.mjs';

// Company 청구 내역: period + supplier filters applied by 조회, three totals, 결제금액 / 미수금 per month.
const id = (n) => `5555555${n}-5555-4555-8555-555555555555`;
const now = new Date();
const ymAgo = (months) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 15)).toISOString().slice(0, 7);
const row = (n, ym, supplier, tax, payment, paid) => ({
  id: id(n), company_id: COMPANY_ID, merchant_id: MERCHANT_ID, period_ym: ym, period_from: `${ym}-01`, period_to: `${ym}-28`,
  total_amount: 80000, supply_amount: 72727, vat_amount: 7273, settlement_status: 'confirmed', tax_invoice_status: tax,
  payment_status: payment, paid_amount: paid, is_demo: false, supplier_information: { name: supplier },
});

test('company 청구 내역 shows totals, paid and unpaid amounts, and filters on 조회', async ({ page, context }) => {
  const items = [
    row(1, ymAgo(1), '그린잇', 'requested', 'unpaid', 0),
    row(2, ymAgo(3), '그린잇', 'issued', 'paid', 80000),
    row(3, ymAgo(4), '그린잇', 'failed', 'paid', 80000),
    row(4, ymAgo(4), '다른식당', 'issued', 'partially_paid', 30000),
    row(5, ymAgo(14), '그린잇', 'issued', 'paid', 80000),         // older than the default 12 months
  ];
  await adminLogin(page, context, { role: 'company_admin' });
  await page.route('**/api-fixture/company/settlements**', (route) => route.fulfill({ json: { ok: true, data: { items } } }));
  await page.getByRole('navigation', { name: '업체 관리자 메뉴' }).getByRole('button', { name: '청구 내역' }).click();

  const filter = page.getByRole('form', { name: '청구 내역 조회 조건' });
  await expect(filter.getByText('년/월 ~ 월')).toBeVisible();
  await expect(filter.getByRole('button', { name: '조회 기간' })).toBeVisible();
  await expect(filter.getByLabel('업체명').locator('option')).toHaveText(['전체', '그린잇', '다른식당']);
  const table = page.locator('.billing-table');
  await expect(table.locator('thead th')).toHaveText(['정산월', '공급자', '정산금액', '정산', '세금계산서', '결제금액', '미수금', '주요 액션']);
  await expect(table.locator('tbody tr')).toHaveCount(4);
  // The old month tabs are gone from this page.
  await expect(page.getByRole('tablist', { name: '정산월' })).toHaveCount(0);

  const totals = page.getByRole('region', { name: '청구 요약' });
  await expect(totals.locator('.billing-total-all')).toContainText('총 정산금액');
  await expect(totals.locator('.billing-total-all strong')).toHaveText('₩320,000');
  await expect(totals.locator('.billing-total-paid strong')).toHaveText('₩190,000');
  await expect(totals.locator('.billing-total-unpaid strong')).toHaveText('₩130,000');

  const first = table.locator('tbody tr').nth(0).locator('td');
  await expect(first).toHaveText([ymAgo(1), '그린잇', '₩80,000', '정산 확정', '발급 요청', '₩0', '₩80,000', /.+/]);
  await expect(first.nth(6)).toHaveClass(/is-owed/);
  await expect(table.locator('tbody tr').nth(1).locator('td').nth(6)).toHaveText('₩0');
  await expect(table.locator('tbody tr').nth(1).locator('td').nth(6)).not.toHaveClass(/is-owed/);
  await expect(table.locator('tbody tr').nth(1).getByRole('button', { name: '상세 보기', exact: true })).toBeVisible();
  if (process.env.SHOT_DIR) { await page.mouse.move(0, 0); await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/company-billing.png`, fullPage: true }); }

  // The supplier choice applies only when 조회 is pressed.
  await filter.getByLabel('업체명').selectOption({ label: '다른식당' });
  await expect(table.locator('tbody tr')).toHaveCount(4);
  await filter.getByRole('button', { name: '조회', exact: true }).click();
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(table.locator('tbody tr').locator('td').nth(5)).toHaveText('₩30,000');
  await expect(table.locator('tbody tr').locator('td').nth(6)).toHaveText('₩50,000');
  await expect(totals.locator('.billing-total-all strong')).toHaveText('₩80,000');
  await expect(totals.locator('.billing-total-unpaid strong')).toHaveText('₩50,000');
});
