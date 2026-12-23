import test from 'node:test';
import assert from 'node:assert/strict';
import { readWatchMode, writeWatchMode, watchDiff, watchTime, watchRowText, watchResultView, WATCH_KEY } from '../src/counterWatch.js';

const use = (id, extra = {}) => ({ id, at: '2026-12-22T03:32:15.300000+00:00', kind: 'voucher', quantity: 1, name: '홍길동', ...extra });

test('the choice is kept on this device only, and a blocked storage reads as off', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  assert.equal(readWatchMode(storage), false);
  writeWatchMode(true, storage);
  assert.equal(store.get(WATCH_KEY), '1');
  assert.equal(readWatchMode(storage), true);
  writeWatchMode(false, storage);
  assert.equal(readWatchMode(storage), false);
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  assert.equal(readWatchMode(broken), false);
  assert.doesNotThrow(() => writeWatchMode(true, broken));
});

test('the first read is the baseline: opening the screen replays nothing', () => {
  const first = watchDiff(null, [use('c'), use('b'), use('a')]);
  assert.deepEqual(first.fresh, []);
  assert.deepEqual([...first.seen].sort(), ['a', 'b', 'c']);
});

test('later reads return only the new uses, oldest first, each once', () => {
  const { seen } = watchDiff(null, [use('a')]);
  const second = watchDiff(seen, [use('c'), use('b'), use('a')]);          // the feed is newest first
  assert.deepEqual(second.fresh.map((item) => item.id), ['b', 'c']);
  assert.deepEqual(watchDiff(second.seen, [use('c'), use('b'), use('a')]).fresh, []);
  // An empty first read still counts as a baseline: the first use of the day is announced.
  const empty = watchDiff(null, []);
  assert.deepEqual(watchDiff(empty.seen, [use('a')]).fresh.map((item) => item.id), ['a']);
  // A use that scrolled out of the short list is not announced again when it is gone.
  assert.deepEqual(watchDiff(second.seen, [use('c')]).fresh, []);
  assert.deepEqual(watchDiff(seen, 'not a list').fresh, []);
  assert.deepEqual(watchDiff(seen, [null, { id: 7 }, use('z')]).fresh.map((item) => item.id), ['z']);
});

test('time is shown in Korea whatever the device clock zone is', () => {
  assert.equal(watchTime('2026-12-22T03:32:15.300000+00:00'), '12:32:15');
  assert.equal(watchTime('2026-12-21T15:00:05+00:00'), '00:00:05');
  assert.equal(watchTime('nonsense'), '');
});

test('list lines and the big screen say what was used', () => {
  assert.equal(watchRowText(use('a')), '식권 1장');
  assert.equal(watchRowText(use('a', { quantity: 3 })), '식권 3장');
  assert.equal(watchRowText(use('a', { kind: 'ledger' })), '회사 장부');
  assert.equal(watchRowText(use('a', { kind: 'ledger', quantity: 2 })), '회사 장부 2끼');
  assert.equal(watchRowText(use('a', { kind: 'kiosk' })), '키오스크 영수증');

  assert.deepEqual(watchResultView(use('a')), { kind: 'success', quantity: 1, title: '식권 1장 사용 완료', name: '홍길동님', detail: '12:32:15 사용' });
  assert.equal(watchResultView(use('a', { quantity: 3 })).title, '식권 3장 사용 완료');
  const ledger = watchResultView(use('a', { kind: 'ledger', quantity: 2 }));
  assert.deepEqual([ledger.title, ledger.ledger, ledger.quantity], ['회사 장부 2끼 결제 완료', true, 2]);
  assert.equal(watchResultView(use('a', { kind: 'ledger' })).title, '회사 장부 결제 완료');
  const kiosk = watchResultView(use('k', { kind: 'kiosk', name: '영수증 식권', receipt_tail: '8bc93f' }));
  assert.deepEqual([kiosk.title, kiosk.name, kiosk.detail, kiosk.receipt], ['키오스크 식권 사용 완료', '영수증 식권', '영수증 …8bc93f · 12:32:15 사용', true]);
  assert.equal(watchResultView({ id: 'x', kind: 'voucher', quantity: 0 }).title, '식권 1장 사용 완료');
  assert.equal(watchResultView({ id: 'x' }).name, '회원');
});
