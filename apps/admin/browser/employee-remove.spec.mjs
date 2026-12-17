import { test, expect } from '@playwright/test';
import { adminLogin } from './admin-fixture.mjs';

// 사원 관리 > 직원 관리 창의 「사원 삭제」.
const employees = { items: [
  { id: 'aaaaaaaa-0000-4000-8000-000000000001', display_name: '김테스트', employee_no: 'T1', phone: '01000000001', department: '개발팀', status: 'active', point_balance: 0, created_at: '2026-11-01T00:00:00Z' },
  { id: 'aaaaaaaa-0000-4000-8000-000000000002', display_name: '이포인트', employee_no: 'T2', phone: '01000000002', department: '개발팀', status: 'active', point_balance: 3000, created_at: '2026-11-01T00:00:00Z' },
], migration_required: false };

async function open(page, context) {
  const calls = await adminLogin(page, context, { role: 'company_admin', overrides: { '/admin/employees': employees } });
  await page.route('**/api-fixture/admin/employees/aaaaaaaa-*', (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    calls.push({ method: 'DELETE', path: new URL(route.request().url()).pathname.replace('/api-fixture', '') });
    return route.fulfill({ json: { ok: true, data: { removed: true }, error: null } });
  });
  await page.getByRole('button', { name: '사원 관리' }).first().click();
  return calls;
}
const deletes = (calls) => calls.filter((call) => call.method === 'DELETE').map((call) => call.path);

test('사원 삭제 asks first, explains what happens, then removes the member', async ({ page, context }) => {
  const calls = await open(page, context);
  await page.getByRole('button', { name: '김테스트 관리' }).click();
  const remove = page.getByRole('button', { name: '사원 삭제' });
  await expect(remove).toBeEnabled();
  const asked = [];
  page.once('dialog', (dialog) => { asked.push(dialog.message()); dialog.dismiss(); });
  await remove.click();
  expect(asked[0]).toContain('김테스트님을 사원에서 삭제할까요?');
  expect(asked[0]).toContain('개인 회원으로 남고');
  expect(deletes(calls)).toEqual([]);
  page.once('dialog', (dialog) => dialog.accept());
  await remove.click();
  await expect(page.getByText('김테스트님을 사원에서 삭제했어요.')).toBeVisible();
  expect(deletes(calls)).toEqual(['/admin/employees/aaaaaaaa-0000-4000-8000-000000000001']);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/employee-removed.png` });
});

test('a member with company points cannot be removed until the points are settled', async ({ page, context }) => {
  const calls = await open(page, context);
  await page.getByRole('button', { name: '이포인트 관리' }).click();
  await expect(page.getByRole('button', { name: '사원 삭제' })).toBeDisabled();
  await expect(page.getByText('남은 포인트를 0으로 조정한 뒤 삭제할 수 있어요.')).toBeVisible();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/employee-remove-points.png` });
  expect(deletes(calls)).toEqual([]);
});
