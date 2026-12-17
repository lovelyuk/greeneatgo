import { test, expect } from '@playwright/test';
import { adminLogin } from './admin-fixture.mjs';

// The operator's own mobile number is what the forgotten-password code is texted to.
// It is set at sign-up, and by accounts that existed before in their settings.
async function settings(page, context, role, menu, menuName) {
  const calls = await adminLogin(page, context, { role });
  await page.route('**/api-fixture/me/admin-phone', (route) => {
    const body = route.request().postDataJSON();
    calls.push({ method: route.request().method(), path: '/me/admin-phone', body });
    return route.fulfill({ json: { ok: true, data: { admin_phone: body.phone }, error: null } });
  });
  if (menu) {
    await page.getByRole('navigation', { name: menuName }).getByRole('button', { name: menu, exact: true }).click();
    await page.getByRole('button', { name: '관리자 정보 설정' }).click();
  } else await page.getByRole('button', { name: '설정', exact: true }).click();
  return calls;
}
const phoneCalls = (calls) => calls.filter((call) => call.path === '/me/admin-phone').map((call) => [call.method, call.body]);

for (const [role, menu, menuName] of [['merchant_admin', '공급자 정보', '식당 관리자 메뉴'], ['company_admin', '회사 정보', '업체 관리자 메뉴']]) {
  test(`${role}: 관리자 정보 설정 saves the recovery number as digits and refuses a landline`, async ({ page, context }) => {
    const calls = await settings(page, context, role, menu, menuName);
    const dialog = page.locator('.account-settings-modal');
    const field = dialog.getByLabel('휴대폰 번호 (비밀번호 찾기용)');
    await expect(field).toHaveValue('');
    await expect(dialog).toContainText('비밀번호를 잊으면 이 번호로 인증번호 문자를 보내 드려요');
    await field.fill('02-123-4567');
    await dialog.getByRole('button', { name: '변경사항 저장' }).click();                 // reachable on a 720 px high screen: the dialog scrolls
    await expect(dialog.getByText('휴대폰 번호를 010으로 시작하는 숫자로 입력해 주세요.')).toBeVisible();
    expect(phoneCalls(calls)).toEqual([]);
    await field.fill('010-1234-5678');
    if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/admin-phone-${role}.png` });
    await dialog.getByRole('button', { name: '변경사항 저장' }).click();
    await expect(dialog).toHaveCount(0);
    expect(phoneCalls(calls)).toEqual([['PUT', { phone: '01012345678' }]]);
    // Opened again it shows the saved number, and saving unchanged sends nothing.
    await page.getByRole('button', { name: '관리자 정보 설정' }).click();
    await expect(page.locator('.account-settings-modal').getByLabel('휴대폰 번호 (비밀번호 찾기용)')).toHaveValue('010-1234-5678');
    await page.locator('.account-settings-modal').getByRole('button', { name: '변경사항 저장' }).click();
    await expect(page.locator('.account-settings-modal')).toHaveCount(0);
    expect(phoneCalls(calls)).toHaveLength(1);
  });
}

test('platform admin: 설정 has the recovery number too', async ({ page, context }) => {
  const calls = await settings(page, context, 'platform_admin');
  const dialog = page.getByRole('dialog', { name: '설정' });
  await expect(dialog.getByRole('heading', { name: '비밀번호 찾기용 휴대폰 번호' })).toBeVisible();
  await dialog.getByLabel('휴대폰 번호').fill('1234');
  await dialog.getByRole('button', { name: '번호 저장' }).click();
  await expect(dialog.getByText('휴대폰 번호를 010으로 시작하는 숫자로 입력해 주세요.')).toBeVisible();
  await dialog.getByLabel('휴대폰 번호').fill('010-1234-5678');
  await dialog.getByRole('button', { name: '번호 저장' }).click();
  await expect(dialog.getByText('휴대폰 번호를 저장했어요.')).toBeVisible();
  expect(phoneCalls(calls)).toEqual([['PUT', { phone: '01012345678' }]]);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/admin-phone-platform.png` });
});
