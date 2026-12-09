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
// The three actions live in the 업체 상세 popup; the row only opens it.
async function detail(page, name) {
  const row = page.locator('.company-list-page tbody tr').filter({ hasText: name });
  await expect(row.getByRole('button', { name: /계약 해지|다시 계약|삭제/ })).toHaveCount(0);
  await row.getByRole('button', { name: '상세' }).click();
  await expect(page.getByRole('heading', { name: '업체 상세' })).toBeVisible();
  return page.getByRole('region', { name: '계약 관리' });
}

test('ending a contract asks first, then calls the server; cancelling does nothing', async ({ page, context }) => {
  const calls = await open(page, context);
  const manage = await detail(page, '거래중 업체');
  await expect(manage.getByRole('button', { name: '다시 계약' })).toHaveCount(0);
  const asked = [];
  page.once('dialog', (dialog) => { asked.push(dialog.message()); dialog.dismiss(); });
  await manage.getByRole('button', { name: '계약 해지' }).click();
  expect(asked[0]).toContain('거래중 업체');
  expect(asked[0]).toContain('이미 구매한 식권은 계속 쓸 수 있어요');
  expect(writes(calls)).toEqual([]);
  await expect(page.getByRole('heading', { name: '업체 상세' })).toBeVisible(); // cancelled: the popup stays
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/company-detail-active.png` });
  page.once('dialog', (dialog) => dialog.accept());
  await manage.getByRole('button', { name: '계약 해지' }).click();
  await expect(page.getByText('거래중 업체와(과)의 계약을 해지했어요.')).toBeVisible();
  await expect(page.getByRole('heading', { name: '업체 상세' })).toHaveCount(0); // done: the popup closes
  expect(writes(calls)).toEqual(['POST /admin/merchant/companies/company-a/terminate']);
});

test('an ended contract is marked, cannot be edited, and can be restarted', async ({ page, context }) => {
  const calls = await open(page, context);
  await expect(page.locator('.company-list-page tbody tr').filter({ hasText: '해지한 업체' })).toContainText('계약 해지');
  const manage = await detail(page, '해지한 업체');
  // Contract terms are read-only while the contract is ended.
  await expect(page.getByRole('status').filter({ hasText: '계약이 해지된 업체예요' })).toBeVisible();
  await expect(page.getByLabel('단가')).toBeDisabled();
  await expect(page.getByRole('button', { name: '저장' })).toBeDisabled();
  await expect(manage.getByRole('button', { name: '계약 해지' })).toHaveCount(0);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/company-detail-ended.png` });
  page.once('dialog', (dialog) => dialog.accept());
  await manage.getByRole('button', { name: '다시 계약' }).click();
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
  let manage = await detail(page, '거래중 업체');
  await manage.getByRole('button', { name: '삭제' }).click();
  // The refusal is shown inside the popup, which stays open.
  await expect(manage.getByRole('alert')).toHaveText('직원 계정, 식사 기록이(가) 있어 삭제할 수 없어요. 계약 해지를 이용해 주세요');
  expect(asked[0]).toContain('되돌릴 수 없어요');
  await page.getByRole('button', { name: '닫기', exact: true }).last().click();
  // An unused company is deleted, and the old refusal is not carried into its popup.
  manage = await detail(page, '잘못 등록한 업체');
  await expect(manage.getByRole('alert')).toHaveCount(0);
  page.once('dialog', (dialog) => dialog.accept());
  await manage.getByRole('button', { name: '삭제' }).click();
  await expect(page.getByText('잘못 등록한 업체을(를) 삭제했어요.')).toBeVisible();
  expect(writes(calls)).toContain('DELETE /admin/merchant/companies/company-c');
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/company-list.png` });
});
