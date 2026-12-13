import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { adminLogin } from './admin-fixture.mjs';

// Same synthetic usage as company-usage.spec: each month has its own numbers.
function usageFor(ym) {
  const month = Number(ym.slice(5));
  const used = month + 2;
  const amounts = { gross_spend_amount: used * 8000, company_charge_amount: 99999, employee_paid_amount: used * 6500, usage_amount: used * 1500 };
  const counts = { transaction_count: used + 2, spend_count: used + 1, reversal_count: 1 };
  const zero = { gross_spend_amount: 0, company_charge_amount: 0, employee_paid_amount: 0, usage_amount: 0, transaction_count: 0, spend_count: 0, reversal_count: 0 };
  return {
    period: { ym, timezone: 'Asia/Seoul', start_at: `${ym}-01T00:00:00Z`, end_at: `${ym}-28T00:00:00Z` },
    summary: { ...amounts, ...counts, unique_users: 2, used_employee_count: 2, total_employee_count: 3, active_employee_count: 3, outstanding_settlement_amount: 0, confirmed_payment_amount: 0 },
    daily: [{ date: `${ym}-03`, ...amounts, ...counts, unique_users: 2 }],
    employees: [
      { user_id: '22222222-2222-4222-8222-222222222222', display_name: '합성 김하늘', employee_no: 'E001', department: '개발본부 / 플랫폼팀', status: 'active', ...amounts, ...counts, usage_days: 2 },
      { user_id: '33333333-3333-4333-8333-333333333333', display_name: '합성 이바다', employee_no: null, department: '운영', status: 'active', ...zero, usage_days: 0 },
    ],
    settlements: { count: 0, total_amount: 0, confirmed_payment_amount: 0, outstanding_amount: 0 },
  };
}

async function open(page, context, tab) {
  await adminLogin(page, context, { role: 'company_admin' });
  await page.route('**/api-fixture/admin/company-usage**', (route) => route.fulfill({ json: { ok: true, data: usageFor(new URL(route.request().url()).searchParams.get('ym')) } }));
  await page.getByRole('navigation', { name: '업체 관리자 메뉴' }).getByRole('button', { name: '사용 내역', exact: true }).click();
  if (tab) await page.getByRole('navigation', { name: '사용 내역 페이지' }).getByRole('button', { name: tab }).click();
  await expect(page.locator('.company-usage-page table').first()).toBeVisible();
}
const thisMonth = () => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`; };
const won = (value) => `₩${value.toLocaleString('ko-KR')}`;
const shot = async (page, name) => { if (process.env.SHOT_DIR) { await page.mouse.move(640, 30); await page.waitForTimeout(350); await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` }); } };

// A saved file is a zip whose sheet part is plain XML (stored, not compressed), so it can be read as text.
async function savedSheet(page, click) {
  const [download] = await Promise.all([page.waitForEvent('download'), click()]);
  const bytes = await readFile(await download.path());
  expect(bytes.subarray(0, 4).toString('latin1')).toBe('PK\u0003\u0004');
  return { name: download.suggestedFilename(), text: bytes.toString('utf8') };
}

test('사원별: 엑셀 저장 opens a preview first; the popup saves the file and prints', async ({ page, context }) => {
  await open(page, context);
  const used = Number(thisMonth().slice(5)) + 2;
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.locator('.company-usage-page').getByRole('button', { name: '엑셀 저장' }).click();

  const dialog = page.getByRole('dialog', { name: '사원별 사용내역' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('thead th')).toHaveText(['사원명', '부서', '팀', '사번', '사용수량', '사용금액']);
  await expect(dialog.locator('tbody tr').nth(0).locator('td')).toHaveText(['합성 김하늘', '개발본부', '플랫폼팀', 'E001', `${used}건`, won(used * 1500)]);
  await expect(dialog.locator('tbody tr').nth(1).locator('td')).toHaveText(['합성 이바다', '운영', '-', '-', '0건', '₩0']);
  await expect(dialog.locator('tr.usage-total-row td')).toHaveText(['합계', '', '', '', `${used}건`, won(used * 1500)]);
  for (const name of ['닫기', '출력', '엑셀 저장']) await expect(dialog.locator('.usage-export-actions').getByRole('button', { name })).toBeVisible();
  await shot(page, 'export-employee');

  const file = await savedSheet(page, () => dialog.locator('.usage-export-actions').getByRole('button', { name: '엑셀 저장' }).click());
  expect(file.name).toMatch(new RegExp(`사원별_사용내역_${thisMonth()}\\.xlsx$`));
  for (const text of ['사원별 사용내역', '사용수량(건)', '사용금액(원)', '합성 김하늘', '플랫폼팀', `<v>${used}</v>`, `<v>${used * 1500}</v>`]) expect(file.text).toContain(text);
  await expect(dialog.getByRole('status')).toContainText('저장했습니다');

  // 출력: a hidden page holding the same table is handed to the browser's print.
  await page.evaluate(() => { window.__printed = 0; const original = HTMLIFrameElement.prototype.__lookupGetter__('contentWindow'); Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', { get() { const target = original.call(this); if (target && this.classList.contains('usage-print-frame')) target.print = () => { window.__printed += 1; }; return target; } }); });
  await dialog.getByRole('button', { name: '출력' }).click();
  await expect.poll(() => page.evaluate(() => window.__printed)).toBe(1);
  const printed = page.frameLocator('iframe.usage-print-frame');
  await expect(printed.locator('h1')).toHaveText('사원별 사용내역');
  await expect(printed.locator('tbody tr').nth(0).locator('td')).toHaveText(['합성 김하늘', '개발본부', '플랫폼팀', 'E001', `${used}건`, won(used * 1500)]);
  await expect(printed.locator('tr.total td').first()).toHaveText('합계');

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('일자별: the preview and the file carry the day rows and the total', async ({ page, context }) => {
  await open(page, context, '일자별 사용내역');
  const used = Number(thisMonth().slice(5)) + 2;
  await page.locator('.company-usage-page').getByRole('button', { name: '엑셀 저장' }).click();
  const dialog = page.getByRole('dialog', { name: '일자별 사용내역' });
  await expect(dialog.locator('thead th')).toHaveText(['날짜', '사원수', '사용수량', '사용금액']);
  await expect(dialog.locator('tbody tr').nth(0).locator('td')).toHaveText([`${thisMonth()}-03`, '2명', `${used}건`, won(used * 1500)]);
  await expect(dialog.locator('tr.usage-total-row td')).toHaveText(['합계', '', `${used}건`, won(used * 1500)]);
  await shot(page, 'export-daily');
  const file = await savedSheet(page, () => dialog.locator('.usage-export-actions').getByRole('button', { name: '엑셀 저장' }).click());
  expect(file.name).toMatch(new RegExp(`일자별_사용내역_${thisMonth()}\\.xlsx$`));
  for (const text of ['사원수(명)', `${thisMonth()}-03`, `<v>${used * 1500}</v>`]) expect(file.text).toContain(text);
  await dialog.getByRole('button', { name: '닫기' }).last().click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('월별: the preview keeps months across the top; the file name carries the range', async ({ page, context }) => {
  await open(page, context, '월별 사용내역');
  await expect(page.locator('.usage-month-table')).toBeVisible();
  const screenHead = await page.locator('.usage-month-table thead th').allTextContents();
  const screenCount = await page.locator('.usage-month-table tbody tr').nth(0).locator('td').allTextContents();
  const screenAmount = await page.locator('.usage-month-table tbody tr').nth(1).locator('td').allTextContents();
  await page.locator('.company-usage-page').getByRole('button', { name: '엑셀 저장' }).click();
  const dialog = page.getByRole('dialog', { name: '월별 사용내역' });
  await expect(dialog.locator('thead th')).toHaveText(screenHead);
  await expect(dialog.locator('tbody tr').nth(0).locator('td')).toHaveText(['사용수량', ...screenCount]);
  await expect(dialog.locator('tbody tr').nth(1).locator('td')).toHaveText(['사용금액', ...screenAmount]);
  await shot(page, 'export-monthly');
  const file = await savedSheet(page, () => dialog.locator('.usage-export-actions').getByRole('button', { name: '엑셀 저장' }).click());
  expect(file.name).toMatch(/월별_사용내역_\d{4}-\d{2}~\d{4}-\d{2}\.xlsx$/);
  for (const text of ['사용수량(건)', '사용금액(원)', '합계']) expect(file.text).toContain(text);
});

test('the preview follows a dark theme and an empty month cannot be saved', async ({ page, context }) => {
  await adminLogin(page, context, { role: 'company_admin', theme: 'calm-dark' });
  await page.route('**/api-fixture/admin/company-usage**', (route) => {
    const ym = new URL(route.request().url()).searchParams.get('ym');
    return route.fulfill({ json: { ok: true, data: { ...usageFor(ym), daily: [], employees: [] } } });
  });
  await page.getByRole('navigation', { name: '업체 관리자 메뉴' }).getByRole('button', { name: '사용 내역', exact: true }).click();
  await page.locator('.company-usage-page').getByRole('button', { name: '엑셀 저장' }).click();
  const dialog = page.getByRole('dialog', { name: '사원별 사용내역' });
  await expect(dialog).toContainText('저장할 사용 내역이 없습니다.');
  await expect(dialog.locator('.usage-export-actions').getByRole('button', { name: '엑셀 저장' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: '출력' })).toBeDisabled();
  await shot(page, 'export-empty-dark');
});
