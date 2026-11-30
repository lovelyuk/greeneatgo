import { test, expect } from '@playwright/test';
import { adminLogin, adminFixtureData } from './admin-fixture.mjs';

// Restaurant ends a contract, restarts it, or deletes a company it never traded with.
const base = adminFixtureData('merchant_admin')['/admin/merchant/companies'].items[0];
const company = (id, name, extra = {}) => ({ ...base, id: `link-${id}`, company_id: `company-${id}`, invite: null, ...extra,
  company: { ...base.company, id: `company-${id}`, name } });
const items = { items: [
  company('a', '거래중 업체'),
  company('b', '해지한 업체', { status: 'paused', ended_at: '2026-11-30T01:00:00Z' }),
  company('c', '잘못 등록한 업체'),
] };

async function open(page, context) {
  const calls = await adminLogin(page, context, { overrides: { '/admin/merchant/companies': items } });
  await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '업체 정보' }).click();
  return calls;
}
const writes = (calls) => calls.filter((call) => call.method !== 'GET').map((call) => `${call.method} ${call.path}`);

test('ending a contract asks first, then calls the server; cancelling does nothing', async ({ page, context }) => {
  const calls = await open(page, context);
  const row = page.locator('.company-list-page tbody tr').filter({ hasText: '거래중 업체' });
  await expect(row.getByRole('button', { name: '상세' })).toBeVisible();
  const asked = [];
  page.once('dialog', (dialog) => { asked.push(dialog.message()); dialog.dismiss(); });
  await row.getByRole('button', { name: '계약 해지' }).click();
  expect(asked[0]).toContain('거래중 업체');
  expect(asked[0]).toContain('이미 구매한 식권은 계속 쓸 수 있어요');
  expect(writes(calls)).toEqual([]);
  page.once('dialog', (dialog) => dialog.accept());
  await row.getByRole('button', { name: '계약 해지' }).click();
  await expect(page.getByText('거래중 업체와(과)의 계약을 해지했어요.')).toBeVisible();
  expect(writes(calls)).toEqual(['POST /admin/merchant/companies/company-a/terminate']);
});

test('an ended contract is marked, cannot be edited, and can be restarted', async ({ page, context }) => {
  const calls = await open(page, context);
  const row = page.locator('.company-list-page tbody tr').filter({ hasText: '해지한 업체' });
  await expect(row).toContainText('계약 해지');
  await expect(row.getByRole('button', { name: '상세' })).toHaveCount(0);
  await expect(row.getByRole('button', { name: '계약 해지' })).toHaveCount(0);
  page.once('dialog', (dialog) => dialog.accept());
  await row.getByRole('button', { name: '다시 계약' }).click();
  await expect(page.getByText('해지한 업체와(과)의 계약을 다시 시작했어요.')).toBeVisible();
  expect(writes(calls)).toEqual(['POST /admin/merchant/companies/company-b/restore']);
});

test('delete warns it cannot be undone and shows why the server refused', async ({ page, context }) => {
  const calls = await open(page, context);
  await page.route('**/api-fixture/admin/merchant/companies/company-a', (route) => route.request().method() === 'DELETE'
    ? route.fulfill({ status: 409, json: { detail: { code: 'COMPANY_HAS_RECORDS', message: '직원 계정, 식사 기록이(가) 있어 삭제할 수 없어요. 계약 해지를 이용해 주세요' } } })
    : route.fallback());
  const asked = [];
  page.once('dialog', (dialog) => { asked.push(dialog.message()); dialog.accept(); });
  await page.locator('.company-list-page tbody tr').filter({ hasText: '거래중 업체' }).getByRole('button', { name: '삭제' }).click();
  await expect(page.getByText('직원 계정, 식사 기록이(가) 있어 삭제할 수 없어요. 계약 해지를 이용해 주세요')).toBeVisible();
  expect(asked[0]).toContain('되돌릴 수 없어요');
  // An unused company is deleted.
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('.company-list-page tbody tr').filter({ hasText: '잘못 등록한 업체' }).getByRole('button', { name: '삭제' }).click();
  await expect(page.getByText('잘못 등록한 업체을(를) 삭제했어요.')).toBeVisible();
  expect(writes(calls)).toContain('DELETE /admin/merchant/companies/company-c');
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/company-list.png` });
});
