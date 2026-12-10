import { expect, test } from '@playwright/test';
import { adminLogin } from './admin-fixture.mjs';

// Synthetic usage: every month has its own numbers so the monthly table can be told apart.
function usageFor(ym) {
  const month = Number(ym.slice(5));
  const paid = month + 3;          // meals paid
  const cancelled = 1;             // one of them cancelled
  const used = paid - cancelled;
  const amounts = { gross_spend_amount: used * 8000, company_charge_amount: 99999, employee_paid_amount: used * 6500, usage_amount: used * 1500 };
  const counts = { transaction_count: paid + cancelled, spend_count: paid, reversal_count: cancelled };
  return {
    period: { ym, timezone: 'Asia/Seoul', start_at: `${ym}-01T00:00:00Z`, end_at: `${ym}-28T00:00:00Z` },
    summary: { ...amounts, ...counts, unique_users: 2, used_employee_count: 2, total_employee_count: 3, active_employee_count: 3, outstanding_settlement_amount: 0, confirmed_payment_amount: 0 },
    daily: [{ date: `${ym}-03`, ...amounts, ...counts, unique_users: 2 }],
    employees: [
      { user_id: '22222222-2222-4222-8222-222222222222', display_name: '합성 김하늘', employee_no: 'E001', department: '개발본부 / 플랫폼팀', status: 'active', ...amounts, ...counts, usage_days: 2 },
      { user_id: '33333333-3333-4333-8333-333333333333', display_name: '합성 이바다', employee_no: null, department: '운영', status: 'active', gross_spend_amount: 0, company_charge_amount: 0, employee_paid_amount: 0, usage_amount: 0, transaction_count: 0, spend_count: 0, reversal_count: 0, usage_days: 0 },
    ],
    settlements: { count: 0, total_amount: 0, confirmed_payment_amount: 0, outstanding_amount: 0 },
  };
}

async function open(page, context) {
  await adminLogin(page, context, { role: 'company_admin' });
  const asked = [];
  await page.route('**/api-fixture/admin/company-usage**', (route) => {
    const ym = new URL(route.request().url()).searchParams.get('ym');
    asked.push(ym);
    return route.fulfill({ json: { ok: true, data: usageFor(ym) } });
  });
  return asked;
}
const thisMonth = () => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`; };
const headers = (table) => table.locator('thead th').allTextContents();

test('the company menu uses the new names', async ({ page, context }) => {
  await open(page, context);
  const nav = page.getByRole('navigation', { name: '업체 관리자 메뉴' });
  for (const name of ['식당 관리', '청구 내역', '세금계산서', '사용 내역']) await expect(nav.getByRole('button', { name, exact: true })).toBeVisible();
  for (const name of ['이용 식당', '증빙 내역', '이용 내역']) await expect(nav.getByRole('button', { name, exact: true })).toHaveCount(0);
  await nav.getByRole('button', { name: '사용 내역', exact: true }).click();
  const tabs = page.getByRole('navigation', { name: '사용 내역 페이지' });
  await expect(tabs.getByRole('button')).toHaveText(['사원별 사용내역', '일자별 사용내역', '월별 사용내역']);
});

test('사원별 사용내역 shows only the six columns, with cancelled meals taken off', async ({ page, context }) => {
  await open(page, context);
  await page.getByRole('navigation', { name: '업체 관리자 메뉴' }).getByRole('button', { name: '사용 내역', exact: true }).click();
  const table = page.locator('.company-usage-page table');
  expect(await headers(table)).toEqual(['사원명', '부서', '팀', '사번', '사용수량', '사용금액']);
  const used = Number(thisMonth().slice(5)) + 2;
  const first = table.locator('tbody tr').nth(0).locator('td');
  await expect(first).toHaveText(['합성 김하늘', '개발본부', '플랫폼팀', 'E001', `${used}건`, `₩${(used * 1500).toLocaleString('ko-KR')}`]);
  // No team registered: a dash, like the other empty cells.
  await expect(table.locator('tbody tr').nth(1).locator('td')).toHaveText(['합성 이바다', '운영', '-', '-', '0건', '₩0']);
  // Columns are evenly spaced: every header is the same width.
  const widths = await table.locator('thead th').evaluateAll((cells) => cells.map((cell) => Math.round(cell.getBoundingClientRect().width)));
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(2);
  await expect(page.locator('.company-usage-page')).not.toContainText('자부담');
  await expect(page.locator('.company-usage-page')).not.toContainText('취소 반영');
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/usage-employee.png` });
});

test('일자별 사용내역 shows 사원수, 사용수량 and 사용금액', async ({ page, context }) => {
  await open(page, context);
  await page.getByRole('navigation', { name: '업체 관리자 메뉴' }).getByRole('button', { name: '사용 내역', exact: true }).click();
  await page.getByRole('navigation', { name: '사용 내역 페이지' }).getByRole('button', { name: '일자별 사용내역' }).click();
  const tabs = page.getByRole('navigation', { name: '사용 내역 페이지' });
  await expect(tabs.locator('[aria-current="page"]')).toHaveText(['일자별 사용내역']);
  await expect(tabs.locator('button.active')).toHaveText(['일자별 사용내역']);
  const table = page.locator('.company-usage-page table');
  expect(await headers(table)).toEqual(['날짜', '사원수', '사용수량', '사용금액']);
  const used = Number(thisMonth().slice(5)) + 2;
  await expect(table.locator('tbody tr').nth(0).locator('td')).toHaveText([`${thisMonth()}-03`, '2명', `${used}건`, `₩${(used * 1500).toLocaleString('ko-KR')}`]);
  await expect(table.locator('tbody tr.usage-total-row td')).toHaveText(['합계', '-', `${used}건`, `₩${(used * 1500).toLocaleString('ko-KR')}`]);
  if (process.env.SHOT_DIR) { await page.mouse.move(700, 600); await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/usage-daily.png` }); }
});

test('월별 사용내역: pick a range, months across the top, two charts below', async ({ page, context }) => {
  const asked = await open(page, context);
  await page.getByRole('navigation', { name: '업체 관리자 메뉴' }).getByRole('button', { name: '사용 내역', exact: true }).click();
  await page.getByRole('navigation', { name: '사용 내역 페이지' }).getByRole('button', { name: '월별 사용내역' }).click();
  const table = page.locator('table.usage-month-table');
  // Default: the last six months.
  await expect(table.locator('thead th')).toHaveCount(8);
  asked.length = 0;
  await page.getByLabel('시작 월').fill('2026-01');
  await page.getByLabel('끝 월').fill('2026-03');
  await expect(table.locator('thead th')).toHaveText(['구분', '2026년 1월', '2026년 2월', '2026년 3월', '합계']);
  const rows = table.locator('tbody tr');
  await expect(rows.nth(0).locator('th, td')).toHaveText(['사용수량', '3건', '4건', '5건', '12건']);
  await expect(rows.nth(1).locator('th, td')).toHaveText(['사용금액', '₩4,500', '₩6,000', '₩7,500', '₩18,000']);
  expect(asked.slice(-3).sort()).toEqual(['2026-01', '2026-02', '2026-03']);
  // Charts: one bar per month, the largest month is the tallest.
  const charts = page.locator('.usage-bar-panel');
  await expect(charts).toHaveCount(2);
  await expect(charts.nth(0).getByRole('heading')).toHaveText('월별 사용수량');
  await expect(charts.nth(1).getByRole('heading')).toHaveText('월별 사용금액');
  const heights = await charts.nth(1).locator('.usage-bar').evaluateAll((bars) => bars.map((bar) => bar.getBoundingClientRect().height));
  expect(heights).toHaveLength(3);
  expect(heights[0]).toBeLessThan(heights[1]);
  expect(heights[1]).toBeLessThan(heights[2]);
  expect(heights[0]).toBeGreaterThan(20);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/usage-monthly.png`, fullPage: true });
  // More than 12 months: the newest 12 are shown and the page says so.
  await page.getByLabel('시작 월').fill('2024-01');
  await expect(table.locator('thead th')).toHaveCount(14);
  await expect(page.getByText('한 번에 12개월까지 볼 수 있어요.')).toBeVisible();
});

test('사원 관리 lists 부서 and 팀 separately and saves them back together', async ({ page, context }) => {
  const employees = { items: [
    { id: 'e-1', display_name: '합성 김하늘', employee_no: 'E001', phone: '01000000001', department: '개발본부 / 플랫폼팀', status: 'active', monthly_limit: 200000, month_used: 0, point_balance: 0 },
    { id: 'e-2', display_name: '합성 이바다', employee_no: 'E002', phone: '01000000002', department: '운영', status: 'active', monthly_limit: 200000, month_used: 0, point_balance: 0 },
  ] };
  const calls = await adminLogin(page, context, { role: 'company_admin', overrides: { '/admin/employees': employees } });
  await page.getByRole('navigation', { name: '업체 관리자 메뉴' }).getByRole('button', { name: '사원 관리', exact: true }).click();
  const table = page.locator('.employee-panel table').first();
  expect((await headers(table)).slice(0, 5)).toEqual(['상태', '부서', '팀', '이름', '사번']);
  await expect(table.locator('tbody tr').nth(0).locator('td').nth(1)).toHaveText('개발본부');
  await expect(table.locator('tbody tr').nth(0).locator('td').nth(2)).toHaveText('플랫폼팀');
  await expect(table.locator('tbody tr').nth(1).locator('td').nth(1)).toHaveText('운영');
  await expect(table.locator('tbody tr').nth(1).locator('td').nth(2)).toHaveText('-');
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/usage-employees-team.png` });
  await table.locator('tbody tr').nth(0).getByRole('button', { name: '관리' }).click();
  await expect(page.getByLabel('부서', { exact: true })).toHaveValue('개발본부');
  await expect(page.getByLabel('팀', { exact: true })).toHaveValue('플랫폼팀');
  await page.getByLabel('팀', { exact: true }).fill('결제팀');
  await page.getByRole('button', { name: '저장', exact: true }).click();
  await expect.poll(() => calls.filter((c) => c.method === 'PATCH' && c.path === '/admin/employees/e-1').map((c) => c.body.department)).toEqual(['개발본부 / 결제팀']);
});
