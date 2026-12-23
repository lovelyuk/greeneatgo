import { test, expect } from '@playwright/test';
import { adminLogin, adminFixtureData } from './admin-fixture.mjs';

// 업체 추가 뒤 상세에서 담당자 이메일을 고친다 — 가입 전이면 새 주소로 초대가 다시 나간다.
const base = adminFixtureData('merchant_admin')['/admin/merchant/companies'].items[0];
const company = (id, name, extra = {}) => ({ ...base, id: `link-${id}`, company_id: `company-${id}`, invite: null, ...extra,
  company: { ...base.company, id: `company-${id}`, name, contact_email: `wrong-${id}@example.invalid` } });
const items = { items: [
  company('a', '대기 업체', { invite: { status: 'pending', token: 'pending-token', email: 'wrong-a@example.invalid', email_send_status: 'sent' } }),
  company('c', '가입한 업체', { invite: { status: 'accepted', token: 'used-token', email: 'wrong-c@example.invalid', email_send_status: 'sent' } }),
  company('e', '해지한 업체', { status: 'paused', ended_at: '2026-11-30T01:00:00Z' }),
] };

async function open(page, context) {
  const calls = await adminLogin(page, context, { overrides: { '/admin/merchant/companies': items } });
  await page.route('**/api-fixture/admin/merchant/companies/*/contact-email', (route) => {
    const body = route.request().postDataJSON();
    const id = new URL(route.request().url()).pathname.split('/').at(-2);
    calls.push({ method: route.request().method(), path: new URL(route.request().url()).pathname.replace('/api-fixture', ''), body });
    const joined = id === 'company-c';
    return route.fulfill({ json: { ok: true, error: null, data: { company: { id, contact_email: body.contact_email.toLowerCase() },
      invite: joined ? null : { status: 'pending', email: body.contact_email.toLowerCase(), email_send_status: 'sent' }, invite_reissued: !joined } } });
  });
  await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '업체 정보' }).click();
  return calls;
}
const row = (page, name) => page.locator('.company-list-page tbody tr').filter({ hasText: name });
const writes = (calls) => calls.filter((call) => call.method !== 'GET').map((call) => `${call.method} ${call.path} ${JSON.stringify(call.body ?? null)}`);

test('before the admin joins, changing the e-mail asks first and re-sends the invitation', async ({ page, context }) => {
  const calls = await open(page, context);
  await row(page, '대기 업체').getByRole('button', { name: '상세' }).click();
  await page.getByRole('button', { name: '변경', exact: true }).click();
  const input = page.getByLabel('새 담당자 이메일');
  await expect(input).toHaveValue('wrong-a@example.invalid');
  await input.fill('right@example.invalid');
  const asked = [];
  page.once('dialog', (dialog) => { asked.push(dialog.message()); dialog.dismiss(); });
  await page.getByRole('button', { name: '이메일 저장' }).click();
  expect(asked[0]).toContain('right@example.invalid');
  expect(asked[0]).toContain('담당자 휴대폰으로 새 초대 문자가 바로 나가요');
  expect(writes(calls)).toEqual([]);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '이메일 저장' }).click();
  await expect(page.getByText('담당자 이메일을 바꾸고 초대 문자를 새로 보냈어요.')).toBeVisible();
  expect(writes(calls)).toEqual(['PATCH /admin/merchant/companies/company-a/contact-email {"contact_email":"right@example.invalid"}']);
  await expect(page.getByLabel('새 담당자 이메일')).toHaveCount(0);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/company-contact-email.png` });
});

test('after the admin joined, only the contact e-mail changes and the dialog says so', async ({ page, context }) => {
  const calls = await open(page, context);
  await row(page, '가입한 업체').getByRole('button', { name: '상세' }).click();
  await page.getByRole('button', { name: '변경', exact: true }).click();
  await page.getByLabel('새 담당자 이메일').fill('new-contact@example.invalid');
  const asked = [];
  page.once('dialog', (dialog) => { asked.push(dialog.message()); dialog.accept(); });
  await page.getByRole('button', { name: '이메일 저장' }).click();
  await expect(page.getByText('담당자 이메일을 바꿨어요.')).toBeVisible();
  expect(asked[0]).toContain('로그인 계정은 그대로');
  expect(writes(calls)).toEqual(['PATCH /admin/merchant/companies/company-c/contact-email {"contact_email":"new-contact@example.invalid"}']);
});

test('cancel closes the editor without saving, and an ended contract has no 변경 button', async ({ page, context }) => {
  const calls = await open(page, context);
  await row(page, '대기 업체').getByRole('button', { name: '상세' }).click();
  await page.getByRole('button', { name: '변경', exact: true }).click();
  await page.getByRole('button', { name: '취소', exact: true }).click();
  await expect(page.getByLabel('새 담당자 이메일')).toHaveCount(0);
  await expect(page.getByText('wrong-a@example.invalid').first()).toBeVisible();
  await page.getByRole('button', { name: '닫기' }).first().click();
  await row(page, '해지한 업체').getByRole('button', { name: '상세' }).click();
  await expect(page.getByRole('button', { name: '변경', exact: true })).toHaveCount(0);
  expect(writes(calls)).toEqual([]);
});
