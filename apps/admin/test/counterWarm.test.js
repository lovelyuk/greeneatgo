import test from 'node:test';
import assert from 'node:assert/strict';
import { keepServerWarm, WARM_EVERY_MS } from '../src/counterKiosk.js';

const settle = () => new Promise((resolve) => setImmediate(resolve));
function screen() {
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  return { doc, win: new EventTarget() };
}

test('asks at once, then regularly, and stops with the screen', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { doc, win } = screen(), calls = [];
  const stop = keepServerWarm('https://api.test/v1', { doc, win, request: async (url) => { calls.push(url); } });
  await settle();
  assert.deepEqual(calls, ['https://api.test/v1/health']);
  t.mock.timers.tick(WARM_EVERY_MS); await settle();
  t.mock.timers.tick(WARM_EVERY_MS); await settle();
  assert.equal(calls.length, 3);
  stop();
  t.mock.timers.tick(WARM_EVERY_MS * 3);
  win.dispatchEvent(new Event('online')); doc.dispatchEvent(new Event('visibilitychange')); await settle();
  assert.equal(calls.length, 3);
});

test('a hidden screen is quiet and asks as soon as it is back', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { doc, win } = screen(); let calls = 0;
  doc.visibilityState = 'hidden';
  const stop = keepServerWarm('x', { doc, win, request: async () => { calls += 1; } });
  t.mock.timers.tick(WARM_EVERY_MS * 2); await settle();
  assert.equal(calls, 0);
  doc.visibilityState = 'visible'; doc.dispatchEvent(new Event('visibilitychange')); await settle();
  assert.equal(calls, 1);
  stop();
});

test('a failed request is swallowed and the next one still goes; a pending one is not doubled', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { doc, win } = screen(); let calls = 0, release;
  const stop = keepServerWarm('x', { doc, win, request: () => { calls += 1; return calls === 1 ? Promise.reject(new Error('offline')) : new Promise((resolve) => { release = resolve; }); } });
  await settle();
  win.dispatchEvent(new Event('online')); await settle();
  assert.equal(calls, 2);
  t.mock.timers.tick(WARM_EVERY_MS); await settle();
  assert.equal(calls, 2);
  release(); await settle();
  t.mock.timers.tick(WARM_EVERY_MS); await settle();
  assert.equal(calls, 3);
  stop();
});
