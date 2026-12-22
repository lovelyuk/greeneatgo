// SYNTHETIC fixtures only. Every nonlocal request is blocked.
// Today's buffet menu photos: several per menu. /shop shows them one at a time (4:3) and opens the whole
// photo on a tap; 식당 관리 uploads up to five, reorders and removes them.
import { test, expect } from '@playwright/test';
import { readFileSync, existsSync } from 'node:fs';
import { adminLogin } from './admin-fixture.mjs';

test.use({ timezoneId: 'Asia/Seoul' });
const SHOTS = process.env.SHOT_DIR;
const REAL = process.env.MENU_PHOTO_DIR;        // optional: real pictures for screenshots
const SIZES = { a: [1600, 900], b: [900, 1600], c: [1000, 1000], d: [1200, 900], e: [900, 1200], f: [800, 800], g: [800, 600] };
const COLORS = { a: '#b5432e', b: '#2e6fb5', c: '#3c8f4a', d: '#8a5a2e', e: '#6a3c8f', f: '#2e8f8a', g: '#8f2e5a' };
const photo = (name) => `http://127.0.0.1:4175/menu-photo-fixture/${name}.svg`;

async function servePhotos(page) {
  await page.route('**/menu-photo-fixture/*', (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop().replace('.svg', '');
    if (name === 'broken') return route.fulfill({ status: 404, body: '' });
    const real = REAL && { a: 'p1.png', b: 'p2.png', c: 'p3.png' }[name];
    if (real && existsSync(`${REAL}/${real}`)) return route.fulfill({ contentType: 'image/png', body: readFileSync(`${REAL}/${real}`) });
    const [w, h] = SIZES[name] ?? [400, 300];
    return route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${COLORS[name] ?? '#777'}"/><circle cx="${w / 2}" cy="${h / 2}" r="${Math.min(w, h) / 3}" fill="#fff" opacity=".6"/></svg>` });
  });
}

async function openShop(page, context, todayMenu) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await context.route('**/*', (route) => (new URL(route.request().url()).origin === 'http://127.0.0.1:4175' ? route.continue() : route.abort()));
  await servePhotos(page);
  const user = { id: '11111111-1111-4111-8111-111111111111', email: 'synthetic@example.invalid', aud: 'authenticated', role: 'authenticated' };
  await page.route('**/auth-fixture/auth/v1/**', (route) => route.fulfill({ json: { access_token: 'synthetic-only', refresh_token: 'synthetic-refresh', expires_in: 3600, token_type: 'bearer', user } }));
  await page.route('**/api-fixture/**', (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api-fixture', '');
    const data = {
      '/me': { user_id: user.id, display_name: '합성 구매자', phone: '01000000000', role: 'customer', status: 'active', account_type: 'voucher', voucher_balance: 6, point_balance: 0 },
      '/daily-menu': { today_menu: todayMenu },
      '/vouchers/products': { purchase_mode: 'voucher', items: [] },
    }[path];
    return route.fulfill({ json: { ok: true, data: data || {} } });
  });
  await page.goto('/shop');
  await page.getByLabel('이메일', { exact: true }).fill('synthetic@example.invalid');
  await page.getByLabel('비밀번호', { exact: true }).fill('synthetic-password-only');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  await expect(page.getByRole('region', { name: '오늘 메뉴' })).toBeVisible();
  return errors;
}

const box = async (locator) => locator.evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
const natural = (locator) => locator.evaluate((el) => el.naturalWidth / el.naturalHeight);
const menu = (extra) => ({ title: '오늘 뷔페 메뉴', menu_text: '불고기 · 잡채 · 군만두 · 된장국', ...extra });

test('/shop: three photos are swiped on the card, and a tap shows the whole photo with the same order', async ({ page, context }) => {
  const errors = await openShop(page, context, menu({ image_url: photo('a'), image_urls: [photo('a'), photo('b'), photo('c')] }));
  const card = page.getByTestId('menu-photos');
  const frame = await box(card.locator('.menu-photo-frame'));
  expect(frame.w / frame.h).toBeCloseTo(4 / 3, 1);
  await expect(page.getByTestId('menu-photo-count')).toHaveText('1 / 3');
  await expect(card.locator('.menu-photo-dots i')).toHaveCount(3);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/menu-photos-shop-1-card.png` });

  // A finger swipe is a sideways scroll of the strip.
  await card.locator('.menu-photo-strip').evaluate((el) => el.scrollTo({ left: el.clientWidth, behavior: 'auto' }));
  await expect(page.getByTestId('menu-photo-count')).toHaveText('2 / 3');
  await expect(card.locator('.menu-photo-dots i.on')).toHaveCount(1);

  await card.getByRole('button', { name: '오늘 뷔페 메뉴 사진 2/3 크게 보기' }).click();
  const viewer = page.getByTestId('menu-photo-viewer');
  await expect(viewer).toBeVisible();
  await expect(page.getByTestId('menu-photo-viewer-count')).toHaveText('2 / 3');
  // The tall photo is shown whole: inside the screen, with its own proportions.
  const shown = viewer.getByRole('img', { name: '오늘 뷔페 메뉴 사진 2/3' });
  await expect.poll(async () => (await box(shown)).h).toBeGreaterThan(300);
  const tall = await box(shown);
  expect(await natural(shown)).toBeLessThan(1);
  expect(tall.w / tall.h).toBeCloseTo(await natural(shown), 1);
  expect(tall.x).toBeGreaterThanOrEqual(0); expect(tall.x + tall.w).toBeLessThanOrEqual(390.5);
  expect(tall.y).toBeGreaterThanOrEqual(0); expect(tall.y + tall.h).toBeLessThanOrEqual(844.5);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/menu-photos-shop-2-viewer.png` });

  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('menu-photo-viewer-count')).toHaveText('3 / 3');
  await page.keyboard.press('ArrowRight');                       // already the last one
  await expect(page.getByTestId('menu-photo-viewer-count')).toHaveText('3 / 3');
  const third = viewer.getByRole('img', { name: '오늘 뷔페 메뉴 사진 3/3' });
  const thirdBox = await box(third);
  expect(thirdBox.w / thirdBox.h).toBeCloseTo(await natural(third), 1);

  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(page.getByTestId('menu-photo-count')).toHaveText('3 / 3');     // the card follows the viewer
  await expect(page.getByRole('navigation', { name: '구매자 탭' })).toBeVisible();   // Esc closed only the viewer
  expect(errors).toEqual([]);
});

test('/shop: the arrows move one photo at a time, and ✕ closes the viewer', async ({ page, context }) => {
  await openShop(page, context, menu({ image_urls: [photo('a'), photo('b')] }));
  const card = page.getByTestId('menu-photos');
  await expect(card.getByRole('button', { name: '이전 사진' })).toHaveCount(0);
  await card.getByRole('button', { name: '다음 사진' }).click();
  await expect(page.getByTestId('menu-photo-count')).toHaveText('2 / 2');
  await expect(card.getByRole('button', { name: '다음 사진' })).toHaveCount(0);
  await card.getByRole('button', { name: '이전 사진' }).click();
  await expect(page.getByTestId('menu-photo-count')).toHaveText('1 / 2');
  await card.getByRole('button', { name: '오늘 뷔페 메뉴 사진 1/2 크게 보기' }).click();
  await page.getByTestId('menu-photo-viewer').getByRole('button', { name: '닫기' }).click();
  await expect(page.getByTestId('menu-photo-viewer')).toHaveCount(0);
});

test('/shop: one photo has no counter, dots or arrows; a menu saved with a single photo still shows it', async ({ page, context }) => {
  await openShop(page, context, menu({ image_url: photo('a') }));            // no image_urls at all
  const card = page.getByTestId('menu-photos');
  await expect(card.locator('.menu-photo-slide')).toHaveCount(1);
  await expect(page.getByTestId('menu-photo-count')).toHaveCount(0);
  await expect(card.locator('.menu-photo-dots')).toHaveCount(0);
  await expect(card.locator('.menu-photo-arrow')).toHaveCount(0);
  await card.getByRole('button', { name: '오늘 뷔페 메뉴 사진 크게 보기' }).click();
  await expect(page.getByTestId('menu-photo-viewer-count')).toHaveText('');
  const only = page.getByTestId('menu-photo-viewer').getByRole('img');
  await expect.poll(async () => (await box(only)).w).toBeGreaterThan(300);
  const wide = await box(only);
  expect(await natural(only)).toBeGreaterThan(1.5);
  expect(wide.w / wide.h).toBeCloseTo(await natural(only), 1);
});

test('/shop: no photo keeps the old placeholder', async ({ page, context }) => {
  await openShop(page, context, menu({ image_url: null, image_urls: [] }));
  await expect(page.getByTestId('menu-photos')).toHaveCount(0);
  await expect(page.getByText('등록된 사진 없음')).toBeVisible();
});

test('/shop: a photo that fails to load keeps its place and says so', async ({ page, context }) => {
  await openShop(page, context, menu({ image_urls: [photo('broken'), photo('a')] }));
  await expect(page.getByTestId('menu-photos').getByText('사진을 불러오지 못했어요')).toBeVisible();
  await expect(page.getByTestId('menu-photo-count')).toHaveText('1 / 2');
});

test('식당 관리: upload several photos (five at most), reorder, remove, and save them in order', async ({ page, context }) => {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
  const saved = { id: 'menu-1', service_date: today, title: '오늘 뷔페 메뉴', menu_text: '제육볶음', image_url: photo('a'), image_urls: [photo('a'), photo('b')], is_active: true };
  await adminLogin(page, context, { role: 'merchant_admin', overrides: { '/admin/daily-menu': { merchant: { id: 'm', name: '합성 식당' }, today_menu: saved, menus: [saved], service_date: today, migration_required: false } } });
  await servePhotos(page);
  const uploads = []; const puts = [];
  await page.route('**/api-fixture/admin/images', (route) => {
    const name = 'cdefg'[uploads.length];
    uploads.push(route.request().postDataJSON().filename);
    return route.fulfill({ json: { ok: true, data: { image_url: photo(name) } } });
  });
  await page.route('**/api-fixture/admin/daily-menu', (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    const body = route.request().postDataJSON();
    puts.push(body);
    return route.fulfill({ json: { ok: true, data: { ...saved, ...body } } });
  });
  await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '식당 관리', exact: true }).click();
  await page.getByRole('navigation', { name: '식당 관리 페이지' }).getByRole('button', { name: '오늘 뷔페 메뉴', exact: true }).click();

  const list = page.getByRole('list', { name: '올린 메뉴 사진' });
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list.getByRole('listitem').first()).toContainText('대표');
  await expect(page.getByText('2/5장')).toBeVisible();

  // Five files picked with room for three: three go up, and the page says two were left out.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await page.locator('.menu-photo-editor input[type=file]').setInputFiles([1, 2, 3, 4, 5].map((n) => ({ name: `menu-${n}.png`, mimeType: 'image/png', buffer: png })));
  await expect(list.getByRole('listitem')).toHaveCount(5);
  await expect(page.getByText('사진은 5장까지 올릴 수 있어요. 2장은 올리지 않았어요.')).toBeVisible();
  expect(uploads).toEqual(['menu-1.png', 'menu-2.png', 'menu-3.png']);
  await expect(page.locator('.menu-photo-editor input[type=file]')).toBeDisabled();
  if (SHOTS) await page.locator('.daily-menu-form').screenshot({ path: `${SHOTS}/menu-photos-admin-editor.png` });

  await page.getByRole('button', { name: '사진 3 앞으로' }).click();        // a c b d e
  await page.getByRole('button', { name: '사진 2 앞으로' }).click();        // c a b d e  → c is the cover
  await page.getByRole('button', { name: '사진 5 빼기' }).click();          // c a b d
  await expect(list.getByRole('listitem')).toHaveCount(4);
  await expect(page.getByRole('button', { name: '사진 1 앞으로' })).toBeDisabled();
  await expect(page.getByRole('button', { name: '사진 4 뒤로' })).toBeDisabled();
  await expect(page.locator('.menu-photo-editor input[type=file]')).toBeEnabled();
  expect(puts).toEqual([]);                                                  // nothing is saved until 저장

  await page.getByRole('button', { name: '선택 날짜 메뉴 저장' }).click();
  await expect.poll(() => puts.length).toBe(1);
  expect(puts[0].image_urls).toEqual([photo('c'), photo('a'), photo('b'), photo('d')]);
  expect(puts[0].image_url).toBe(photo('c'));
  await expect(page.getByText('뷔페 메뉴를 저장했어요')).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(4);
});
