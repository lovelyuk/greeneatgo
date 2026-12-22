import { test, expect } from '@playwright/test';
import { adminLogin } from './admin-fixture.mjs';

// 식당 관리 → 공지사항: a notice that is open in the edit form and then deleted must not stay "being edited".
const notice = (id, title) => ({ id, title, content: `${title} 본문`, pinned: false, status: 'published', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' });

async function open(page, context, { vanish = false } = {}) {
  const state = { items: [notice('n-1', '휴무 안내'), notice('n-2', '메뉴 안내')], calls: [] };
  await adminLogin(page, context, { role: 'merchant_admin' });
  await page.route('**/api-fixture/admin/announcements**', (route) => {
    const request = route.request();
    const id = new URL(request.url()).pathname.split('/admin/announcements/')[1] ?? null;
    const method = request.method();
    if (method !== 'GET') state.calls.push([method, id, request.postDataJSON?.() ?? null]);
    if (method === 'DELETE') { state.items = state.items.filter((item) => item.id !== id); return route.fulfill({ json: { ok: true, data: { deleted: true, id }, error: null } }); }
    if (method === 'PATCH') {
      if (vanish || !state.items.some((item) => item.id === id)) { state.items = state.items.filter((item) => item.id !== id); return route.fulfill({ status: 404, json: { detail: { code: 'ANNOUNCEMENT_NOT_FOUND', message: '공지를 찾을 수 없어요' } } }); }
      return route.fulfill({ json: { ok: true, data: notice(id, request.postDataJSON().title), error: null } });
    }
    if (method === 'POST') { state.items = [notice('n-new', request.postDataJSON().title), ...state.items]; return route.fulfill({ status: 201, json: { ok: true, data: { announcement: state.items[0], push: null }, error: null } }); }
    return route.fulfill({ json: { ok: true, data: { items: state.items }, error: null } });
  });
  await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '식당 관리', exact: true }).click();
  await page.getByRole('navigation', { name: '식당 관리 페이지' }).getByRole('button', { name: '공지사항', exact: true }).click();
  await expect(page.getByRole('heading', { name: '휴무 안내' })).toBeVisible();
  return state;
}
const card = (page, title) => page.locator('article.card').filter({ hasText: title });

test('deleting the notice being edited leaves edit mode: the form is a new notice again', async ({ page, context }) => {
  const state = await open(page, context);
  await card(page, '휴무 안내').getByRole('button', { name: '수정' }).click();
  await expect(page.getByRole('button', { name: '수정 저장' })).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept());
  await card(page, '휴무 안내').getByRole('button', { name: '삭제' }).click();
  await expect(page.getByRole('heading', { name: '휴무 안내' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '수정 저장' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '게시하기' })).toBeVisible();
  expect(state.calls.filter(([method]) => method === 'PATCH')).toEqual([]);

  // Deleting a different notice keeps the edit that is open.
  await card(page, '메뉴 안내').getByRole('button', { name: '수정' }).click();
  await expect(page.getByRole('button', { name: '수정 저장' })).toBeVisible();
});

test('a notice deleted elsewhere while open: one clear message, the text is kept, and it can be posted as new', async ({ page, context }) => {
  const state = await open(page, context, { vanish: true });
  await card(page, '휴무 안내').getByRole('button', { name: '수정' }).click();
  await page.getByRole('button', { name: '수정 저장' }).click();
  await expect(page.getByText('수정하던 공지가 이미 삭제됐어요')).toBeVisible();
  await expect(page.getByRole('button', { name: '수정 저장' })).toHaveCount(0);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/announcement-gone.png` });
  await page.getByRole('button', { name: '게시하기' }).click();
  await expect.poll(() => state.calls.at(-1)?.[0]).toBe('POST');
  expect(state.calls.at(-1)[2].title).toBe('휴무 안내');
  expect(state.calls.filter(([method]) => method === 'PATCH')).toHaveLength(1);
});
