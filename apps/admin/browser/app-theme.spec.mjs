import { test, expect } from '@playwright/test';
import { adminLogin } from './admin-fixture.mjs';

// 식당 관리 → 앱 테마: the restaurant picks the look of the customer app for customers on "선택 안 함".
const OPTIONS = [['sunny', '노랑'], ['green', '화이트 그린'], ['ticket', '종이 식권'], ['lemon', '레몬 화이트'], ['dark', '다크']].map(([id, label]) => ({ id, label }));

async function open(page, context, { migrationRequired = false } = {}) {
  const state = { theme: null, puts: [] };
  await adminLogin(page, context, { role: 'merchant_admin' });
  await page.route('**/api-fixture/admin/merchant/app-theme', (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON();
      state.puts.push(body);
      if (migrationRequired) return route.fulfill({ status: 400, json: { detail: { code: 'MIGRATION_REQUIRED', message: '0098_merchant_app_theme.sql 적용 후 앱 테마를 저장할 수 있어요' } } });
      state.theme = body.app_theme;
    }
    return route.fulfill({ json: { ok: true, data: { app_theme: state.theme, default_app_theme: 'sunny', options: OPTIONS, migration_required: migrationRequired } } });
  });
  await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '식당 관리', exact: true }).click();
  await page.getByRole('navigation', { name: '식당 관리 페이지' }).getByRole('button', { name: '앱 테마', exact: true }).click();
  await expect(page.getByRole('heading', { name: '앱 테마', exact: true })).toBeVisible();
  return state;
}

test('the restaurant picks the app look, sees which one is on, and can go back to none', async ({ page, context }) => {
  const state = await open(page, context);
  const group = page.getByRole('radiogroup', { name: '앱 테마' });
  await expect(group.getByRole('radio')).toHaveCount(6);                       // "정하지 않음" + the five looks
  await expect(group.getByRole('radio', { name: /정하지 않음/ })).toHaveAttribute('aria-checked', 'true');
  await expect(group.getByRole('radio', { name: /정하지 않음/ })).toContainText('앱 기본 테마(노랑)');
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/app-theme-admin.png`, fullPage: true });

  await group.getByRole('radio', { name: /종이 식권/ }).click();
  await expect(page.getByRole('status')).toContainText('종이 식권 테마로 저장했어요');
  await expect(group.getByRole('radio', { name: /종이 식권/ })).toHaveAttribute('aria-checked', 'true');
  await expect(group.getByRole('radio', { name: /종이 식권/ })).toContainText('적용 중');
  await expect(group.getByRole('radio', { checked: true })).toHaveCount(1);
  expect(state.puts).toEqual([{ app_theme: 'ticket' }]);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/app-theme-admin-picked.png`, fullPage: true });

  // Pressing the one already on sends nothing.
  await group.getByRole('radio', { name: /종이 식권/ }).click();
  expect(state.puts).toHaveLength(1);

  await group.getByRole('radio', { name: /정하지 않음/ }).click();
  await expect(page.getByRole('status')).toContainText('기본 테마로 되돌렸어요');
  expect(state.puts[1]).toEqual({ app_theme: null });
});

test('before the database change the screen opens, says so, and a failed save changes nothing', async ({ page, context }) => {
  const state = await open(page, context, { migrationRequired: true });
  await expect(page.getByRole('alert').filter({ hasText: '0098_merchant_app_theme.sql' })).toBeVisible();
  const group = page.getByRole('radiogroup', { name: '앱 테마' });
  await group.getByRole('radio', { name: /화이트 그린/ }).click();
  await expect(page.getByRole('alert').filter({ hasText: '적용 후 앱 테마를 저장할 수 있어요' })).toBeVisible();
  await expect(group.getByRole('radio', { name: /정하지 않음/ })).toHaveAttribute('aria-checked', 'true');
  expect(state.puts).toHaveLength(1);
});
