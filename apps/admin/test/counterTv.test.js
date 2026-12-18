import test from 'node:test';
import assert from 'node:assert/strict';
import { tvBridge, tvUpdateView, TV_APK_ADDRESS } from '../src/counterTv.js';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const ua = (extra = '') => ({ navigator: { userAgent: `Mozilla/5.0 (Linux; Android 12) Chrome/120${extra}` } });

test('the screen knows whether it runs in the TV app with the updater, an older TV app, or a browser', () => {
  assert.deepEqual(tvBridge(ua()), { kind: 'web' });
  assert.deepEqual(tvBridge(ua(' BapdaeriCounterTV/1.2.0')), { kind: 'old-app', version: '1.2.0' });
  const calls = [];
  const native = { info: () => '{"build":4,"version":"1.3.0"}', checkUpdate: () => calls.push('check'), installUpdate: () => calls.push('install'), rotate: () => calls.push('rotate') };
  const tv = tvBridge({ ...ua(' BapdaeriCounterTV/1.3.0'), BapdaeriTv: native });
  assert.equal(tv.kind, 'app'); assert.equal(tv.build, 4); assert.equal(tv.version, '1.3.0');
  tv.check(); tv.install(); tv.rotate();
  assert.deepEqual(calls, ['check', 'install', 'rotate']);
  // A broken info() answer still leaves a usable bridge.
  assert.equal(tvBridge({ ...ua(' BapdaeriCounterTV/1.3.0'), BapdaeriTv: { ...native, info: () => 'x' } }).version, '1.3.0');
});

test('each update state has one line of text and at most one button', () => {
  const tv = { version: '1.3.0' };
  assert.deepEqual(tvUpdateView({ state: 'idle' }, tv).action, 'check');
  assert.equal(tvUpdateView({ state: 'checking' }, tv).action, undefined);
  assert.match(tvUpdateView({ state: 'latest' }, tv).text, /최신 버전이에요 \(1\.3\.0\)/);
  const available = tvUpdateView({ state: 'available', latestVersion: '1.4.0' }, tv);
  assert.equal(available.text, '새 버전 1.4.0이 있어요.'); assert.equal(available.action, 'install'); assert.equal(available.label, '지금 업데이트');
  assert.equal(tvUpdateView({ state: 'downloading', percent: 41.6 }, tv).text, '새 버전을 내려받는 중… 42%');
  assert.equal(tvUpdateView({ state: 'downloading', percent: 'x' }, tv).text, '새 버전을 내려받는 중… 0%');
  assert.match(tvUpdateView({ state: 'confirm' }, tv).text, /'업데이트'를 눌러 주세요/);
  const failed = tvUpdateView({ state: 'failed', message: '파일이 손상됐어요' }, tv);
  assert.equal(failed.text, '파일이 손상됐어요'); assert.equal(failed.action, 'check'); assert.equal(failed.error, true);
});

test('the published TV app file matches what version.json promises', () => {
  const dir = new URL('../public/counter/app/', import.meta.url);
  const info = JSON.parse(readFileSync(new URL('version.json', dir), 'utf8'));
  assert.ok(Number.isInteger(info.build) && info.build >= 4);
  assert.match(info.version, /^[0-9]+\.[0-9]+\.[0-9]+$/);
  assert.match(info.file, /^[A-Za-z0-9._-]+\.apk$/);
  assert.ok(TV_APK_ADDRESS.endsWith(`/counter/app/${info.file}`));
  const apk = new URL(info.file, dir);
  assert.ok(existsSync(apk), 'the APK is committed next to version.json');
  const bytes = readFileSync(apk);
  assert.equal(bytes.length, info.size);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), info.sha256);
  assert.equal(bytes.subarray(0, 2).toString('latin1'), 'PK');
  // The app's build file carries the same numbers.
  const gradle = readFileSync(new URL('../../counter-tv/app/build.gradle.kts', import.meta.url), 'utf8');
  assert.match(gradle, new RegExp(`versionCode = ${info.build}\\b`));
  assert.match(gradle, new RegExp(`versionName = "${info.version.replaceAll('.', '\\.')}"`));
});
