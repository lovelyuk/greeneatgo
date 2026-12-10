import { expect, test } from '@playwright/test';
import { adminLogin } from './admin-fixture.mjs';

const batch = (id, date, quantity, price, remaining) => ({ id, purchased_at: `${date}T00:00:00Z`, purchase_quantity: quantity, unit_price: price, total_amount: quantity * price, remaining_quantity: remaining, used_quantity: quantity - remaining });
const prepaid = (overrides = {}) => ({
  enabled: true, prepurchase_only: true, low_remaining: 10, total_purchased: 150, total_remaining: 54,
  items: [{ merchant_id: 'm-1', merchant_name: '합성식당', link_status: 'active', purchased_quantity: 150, remaining_quantity: 54,
    batches: [batch('b2', '2026-12-01', 50, 7000, 50), batch('b1', '2026-08-04', 100, 7500, 4)] }],
  ...overrides,
});
const nav = (page) => page.getByRole('navigation', { name: '업체 관리자 메뉴' });
const open = (page, context, data) => adminLogin(page, context, { role: 'company_admin', overrides: data ? { '/admin/company-prepurchase': data } : {} });

test('a postpaid company keeps its menus and has no 선구매 현황', async ({ page, context }) => {
  await open(page, context, { enabled: false, prepurchase_only: false, low_remaining: 10, total_purchased: 0, total_remaining: 0, items: [] });
  for (const name of ['청구 내역', '세금계산서', '사용 내역']) await expect(nav(page).getByRole('button', { name, exact: true })).toBeVisible();
  await expect(nav(page).getByRole('button', { name: '선구매 현황', exact: true })).toHaveCount(0);
});

test('a prepaid-only company sees 선구매 현황 instead of the billing menus', async ({ page, context }) => {
  await open(page, context, prepaid());
  await expect(nav(page).getByRole('button', { name: '선구매 현황', exact: true })).toBeVisible();
  for (const name of ['청구 내역', '세금계산서']) await expect(nav(page).getByRole('button', { name, exact: true })).toHaveCount(0);
  for (const name of ['대시보드', '식당 관리', '회사 정보', '사원 관리', '사용 내역']) await expect(nav(page).getByRole('button', { name, exact: true })).toBeVisible();
  await nav(page).getByRole('button', { name: '선구매 현황', exact: true }).click();
  const summary = page.getByRole('region', { name: '선구매 요약' }).locator('article');
  await expect(summary).toHaveText(['남은 수량54식', '사용한 수량96식', '구매한 수량150식']);
  const table = page.locator('.company-prepurchase-page table');
  await expect(table.locator('thead th')).toHaveText(['구매일', '구매 수량', '단가', '구매 금액', '사용', '남음']);
  await expect(table.locator('tbody tr').nth(0).locator('td')).toHaveText(['2026-12-01', '50식', '₩7,000', '₩350,000', '0식', '50식']);
  await expect(table.locator('tbody tr').nth(1).locator('td')).toHaveText(['2026-08-04', '100식', '₩7,500', '₩750,000', '96식', '4식']);
  // Plenty left: no warning. The company cannot register a purchase here.
  await expect(page.locator('.company-prepurchase-page .alert')).toHaveCount(0);
  await expect(page.locator('.company-prepurchase-page').getByRole('button')).toHaveCount(0);
  if (process.env.SHOT_DIR) { await page.mouse.move(700, 650); await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/prepaid-status.png` }); }
});

test('it warns when few tickets are left and when none are', async ({ page, context }) => {
  const few = prepaid({ total_remaining: 4 });
  few.items[0].remaining_quantity = 4;
  few.items[0].batches = [batch('b1', '2026-08-04', 100, 7500, 4)];
  await open(page, context, few);
  await nav(page).getByRole('button', { name: '선구매 현황', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '남은 식권이 4식이에요' })).toBeVisible();
  if (process.env.SHOT_DIR) { await page.mouse.move(700, 650); await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/prepaid-low.png` }); }
});

test('none left is an error; a company that was billed before keeps the billing menus', async ({ page, context }) => {
  const none = prepaid({ total_remaining: 0, prepurchase_only: false });
  none.items[0].remaining_quantity = 0;
  none.items[0].batches = [batch('b1', '2026-08-04', 100, 7500, 0)];
  await open(page, context, none);
  for (const name of ['선구매 현황', '청구 내역', '세금계산서']) await expect(nav(page).getByRole('button', { name, exact: true })).toBeVisible();
  await nav(page).getByRole('button', { name: '선구매 현황', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: '남은 식권이 없어요' })).toBeVisible();
});
