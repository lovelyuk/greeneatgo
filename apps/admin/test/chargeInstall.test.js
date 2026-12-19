import test from 'node:test';
import assert from 'node:assert/strict';
import { installGuide, openedFromHomeScreen, watchInstallPrompt, onInstallPrompt, askInstall } from '../src/chargeInstall.js';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const GALAXY = 'Mozilla/5.0 (Linux; Android 14; SM-S921N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

test('the guide follows the browser the page is open in', () => {
  assert.equal(installGuide(IPHONE).kind, 'ios');
  assert.equal(installGuide(IPHONE.replace('Version/18.1', 'CriOS/131.0')).kind, 'ios-other');
  assert.equal(installGuide('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', 5).kind, 'ios');       // iPad
  assert.equal(installGuide(GALAXY).kind, 'android');
  assert.equal(installGuide(GALAXY.replace('Chrome/131', 'SamsungBrowser/27.0 Chrome/125')).kind, 'samsung');
  assert.equal(installGuide(`${GALAXY} KAKAOTALK 11.0`).kind, 'in-app');
  assert.equal(installGuide(`${IPHONE} KAKAOTALK 11.0`).steps[0].includes('Safari'), true);
  assert.equal(installGuide('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131').kind, 'desktop');
  for (const ua of [IPHONE, GALAXY, '']) assert.ok(installGuide(ua).steps.length >= 2);
});

test('opened from the home-screen icon: nothing to offer', () => {
  assert.equal(openedFromHomeScreen({ matchMedia: () => ({ matches: true }), navigator: {} }), true);
  assert.equal(openedFromHomeScreen({ matchMedia: () => ({ matches: false }), navigator: { standalone: true } }), true);
  assert.equal(openedFromHomeScreen({ matchMedia: () => ({ matches: false }), navigator: {} }), false);
});

test('the browser prompt is kept until the button asks for it, and is used once', async () => {
  const handlers = {};
  watchInstallPrompt({ addEventListener: (name, handler) => { handlers[name] = handler; } });
  const seen = [];
  const stop = onInstallPrompt((prompt) => seen.push(Boolean(prompt)));
  assert.equal(await askInstall(), 'unavailable');
  let prevented = 0, prompted = 0;
  handlers.beforeinstallprompt({ preventDefault: () => { prevented += 1; }, prompt: () => { prompted += 1; }, userChoice: Promise.resolve({ outcome: 'accepted' }) });
  assert.equal(prevented, 1);
  assert.equal(await askInstall(), 'accepted');
  assert.equal(prompted, 1);
  assert.equal(await askInstall(), 'unavailable');
  assert.deepEqual(seen, [false, true, false]);
  stop();
});
