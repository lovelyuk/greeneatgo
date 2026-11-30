import { test, expect } from '@playwright/test';
import { adminLogin } from './admin-fixture.mjs';

// Bulk registration offers two forms: the basic one and one with a 팀 column.
test('bulk registration dialog downloads the basic form and the department/team form', async ({ page, context }) => {
  await adminLogin(page, context, { role: 'company_admin' });
  const requested = [];
  await page.route('**/api-fixture/admin/employees/template**', (route) => {
    requested.push(new URL(route.request().url()).search);
    return route.fulfill({ status: 200, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: 'xlsx' });
  });
  await page.getByRole('navigation', { name: '업체 관리자 메뉴' }).getByRole('button', { name: '사원 관리' }).click();
  await page.getByRole('button', { name: '직원 일괄등록' }).click();
  const dialog = page.getByRole('dialog', { name: '직원 일괄등록' });
  await expect(dialog).toContainText('부서 · 이름 · 사번 · 전화번호');
  await expect(dialog).toContainText('부서 · 팀 · 이름 · 사번 · 전화번호');

  let download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '기본 양식 다운로드' }).click();
  expect((await download).suggestedFilename()).toBe('직원_일괄등록_양식.xlsx');
  download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '부서·팀 양식 다운로드' }).click();
  expect((await download).suggestedFilename()).toBe('직원_일괄등록_양식_부서팀.xlsx');
  expect(requested).toEqual(['', '?layout=team']);
  if (process.env.SHOT_DIR) await dialog.screenshot({ path: `${process.env.SHOT_DIR}/bulk-template.png` });
});
