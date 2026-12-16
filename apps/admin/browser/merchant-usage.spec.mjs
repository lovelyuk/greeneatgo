import { test, expect } from '@playwright/test';
import { adminLogin } from './admin-fixture.mjs';

const ACME = '33333333-3333-4333-8333-333333333333';
const BETA = '44444444-4444-4444-8444-444444444444';
const COMPANIES = [{ key: BETA, name: '가온상사' }, { key: ACME, name: '합성테크' }, { key: 'personal', name: '개인 고객' }];
const DAILY = [
  { date: '2026-11-04', key: ACME, name: '합성테크', count: 12, amount: 105600 },
  { date: '2026-11-03', key: BETA, name: '가온상사', count: 5, amount: 15000 },
  { date: '2026-11-03', key: ACME, name: '합성테크', count: 10, amount: 88000 },
  { date: '2026-11-03', key: 'personal', name: '개인 고객', count: 3, amount: 24000 },
];
const shot = async (page, name) => { if (process.env.SHOT_DIR) { await page.mouse.move(0, 0); await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png`, fullPage: true }); } };

// The fixture answers by path only, so the usage endpoint is answered here from its query.
async function open(page, context) {
  const asked = [];
  await adminLogin(page, context, { role: 'merchant_admin' });
  await page.route('**/api-fixture/admin/merchant/usage**', (route) => {
    const query = new URL(route.request().url()).searchParams;
    const company = query.get('company');
    const from = query.get('from');
    const to = query.get('to');
    asked.push({ from, to, company });
    const daily = DAILY.filter((row) => (!company || row.key === company) && (!from || (row.date >= from && row.date <= to)));
    const months = [];
    if (from) for (let ym = from.slice(0, 7); ym <= to.slice(0, 7); ym = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 1)).toISOString().slice(0, 7)) months.push(ym);
    const monthly = months.map((ym, index) => ({ ym, count: (index + 1) * (company ? 2 : 10), amount: (index + 1) * (company ? 16000 : 80000) }));
    return route.fulfill({ json: { ok: true, data: { from, to, company, companies: COMPANIES, daily, monthly,
      total: { count: daily.reduce((sum, row) => sum + row.count, 0), amount: daily.reduce((sum, row) => sum + row.amount, 0) } } } });
  });
  const nav = page.getByRole('navigation', { name: '식당 관리자 메뉴' });
  await nav.getByRole('button', { name: '사용 내역', exact: true }).click();
  return { asked, nav };
}

test('restaurant 사용 내역: 회사별 lists day and partner, filtered by company and period', async ({ page, context }) => {
  const { asked, nav } = await open(page, context);
  // The menu sits in the first group and 증빙 내역 is now called 세금계산서.
  await expect(nav.getByRole('button', { name: '세금계산서', exact: true })).toBeVisible();
  await expect(nav.getByRole('button', { name: '증빙 내역', exact: true })).toHaveCount(0);
  const tabs = page.getByRole('navigation', { name: '사용 내역 페이지' });
  await expect(tabs.getByRole('button')).toHaveText(['회사별 사용내역', '월별 사용내역']);
  await expect(tabs.getByRole('button', { name: '회사별 사용내역' })).toHaveAttribute('aria-current', 'page');

  const table = page.locator('.merchant-usage-table');
  await expect(table.locator('thead th')).toHaveText(['일자', '거래처명', '사용수량', '사용금액']);
  await expect(table.locator('tbody tr')).toHaveCount(4);
  await expect(table.locator('tbody tr').first().locator('td')).toHaveText(['2026-11-04', '합성테크', '12건', '₩105,600']);
  await expect(table.locator('tfoot tr').locator('th, td')).toHaveText(['합계', '30건', '₩232,600']);
  await expect(page.getByRole('heading', { name: '전체 기간' })).toBeVisible();
  expect(asked.at(-1)).toEqual({ from: null, to: null, company: null });          // 전체 / 전체
  const widths = await table.locator('thead th').evaluateAll((cells) => cells.map((cell) => Math.round(cell.getBoundingClientRect().width)));
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(2);
  await shot(page, 'merchant-usage-company');

  const filters = page.getByRole('form', { name: '회사별 사용내역 조회 조건' });
  await expect(filters.getByLabel('회사 선택').locator('option')).toHaveText(['전체', '가온상사', '합성테크', '개인 고객']);
  await filters.getByLabel('회사 선택').selectOption({ label: '합성테크' });
  await expect(table.locator('tbody tr')).toHaveCount(2);
  expect(asked.at(-1)).toEqual({ from: null, to: null, company: ACME });

  // One date alone is not a period.
  await filters.getByLabel('시작일').fill('2026-11-03');
  await filters.getByRole('button', { name: '조회' }).click();
  await expect(page.getByRole('alert')).toContainText('시작일과 종료일을 함께');
  await filters.getByLabel('종료일').fill('2026-11-03');
  await filters.getByRole('button', { name: '조회' }).click();
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(table.locator('tbody tr').first().locator('td')).toHaveText(['2026-11-03', '합성테크', '10건', '₩88,000']);
  expect(asked.at(-1)).toEqual({ from: '2026-11-03', to: '2026-11-03', company: ACME });
  await expect(page.getByRole('heading', { name: '2026-11-03 ~ 2026-11-03' })).toBeVisible();

  await filters.getByRole('button', { name: '전체 기간' }).click();
  await expect(table.locator('tbody tr')).toHaveCount(2);
  await filters.getByLabel('회사 선택').selectOption({ label: '개인 고객' });
  await expect(table.locator('tbody tr')).toHaveCount(1);
  expect(asked.at(-1)).toEqual({ from: null, to: null, company: 'personal' });
});

test('restaurant 사용 내역: 월별 shows the month table and line charts', async ({ page, context }) => {
  const { asked } = await open(page, context);
  await page.getByRole('navigation', { name: '사용 내역 페이지' }).getByRole('button', { name: '월별 사용내역' }).click();
  const table = page.locator('.usage-month-table');
  await expect(table.locator('thead th')).toHaveCount(8);                           // 구분 + 6 months + 합계
  const rows = table.locator('tbody tr');
  await expect(rows.nth(0).locator('th, td')).toHaveText(['사용수량', '10건', '20건', '30건', '40건', '50건', '60건', '210건']);
  await expect(rows.nth(1).locator('th, td').last()).toHaveText('₩1,680,000');
  // Whole months are asked for: the first day to the last day.
  const last = asked.at(-1);
  expect(last.from).toMatch(/-01$/);
  expect(Number(last.to.slice(8))).toBeGreaterThanOrEqual(28);
  expect(last.company).toBeNull();
  // Line charts below the table, the largest month highest.
  const charts = page.locator('.usage-line-panel');
  await expect(charts).toHaveCount(2);
  await expect(charts.nth(0).getByRole('heading', { name: '월별 사용수량' })).toBeVisible();
  await expect(charts.nth(0).locator('polyline.usage-line')).toHaveCount(1);
  const tops = await charts.nth(0).locator('.usage-line-point').evaluateAll((points) => points.map((point) => point.getBoundingClientRect().top));
  expect(tops).toHaveLength(6);
  for (let index = 1; index < tops.length; index += 1) expect(tops[index]).toBeLessThan(tops[index - 1]);
  const tableBox = await table.boundingBox();
  const chartBox = await charts.nth(0).boundingBox();
  expect(chartBox.y).toBeGreaterThan(tableBox.y + tableBox.height);
  await shot(page, 'merchant-usage-monthly');

  const filters = page.getByRole('group', { name: '월별 사용내역 조회 조건' });
  await filters.getByLabel('회사 선택').selectOption({ label: '가온상사' });
  await expect(rows.nth(0).locator('th, td').last()).toHaveText('42건');
  expect(asked.at(-1).company).toBe(BETA);
  await expect(filters.getByRole('button', { name: '조회 기간' })).toBeVisible();
});
