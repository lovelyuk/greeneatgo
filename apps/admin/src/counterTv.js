// The counter inside the Google TV app (apps/counter-tv): the app exposes `window.BapdaeriTv`
// and reports update progress with `bapdaeri-tv` window events. In a browser or on a tablet
// there is no app to update: the page itself is always the newest one.

/** What this screen runs in: the TV app with the updater, an older TV app without it, or a plain browser. */
export function tvBridge(win = typeof window === 'undefined' ? undefined : window) {
  const native = win?.BapdaeriTv;
  const inApp = /BapdaeriCounterTV\/([0-9.]+)/.exec(win?.navigator?.userAgent ?? '');
  if (!native?.checkUpdate) return inApp ? { kind: 'old-app', version: inApp[1] } : { kind: 'web' };
  let info = {};
  try { info = JSON.parse(native.info()); } catch { info = {}; }
  return {
    kind: 'app',
    version: String(info.version ?? inApp?.[1] ?? ''),
    build: Number(info.build) || 0,
    check: () => native.checkUpdate(),
    install: () => native.installUpdate(),
    rotate: native.rotate ? () => native.rotate() : null,
  };
}

/** One line of text (and the button, if any) for an update state reported by the app. */
export function tvUpdateView(update = {}, tv = {}) {
  const version = update.latestVersion || '';
  switch (update.state) {
    case 'checking': return { text: '새 버전을 확인하고 있어요…', busy: true };
    case 'latest': return { text: `최신 버전이에요 (${tv.version || update.version || '-'})`, action: 'check', label: '업데이트 확인' };
    case 'available': return { text: `새 버전${version ? ` ${version}` : ''}이 있어요.`, action: 'install', label: '지금 업데이트', highlight: true };
    case 'downloading': return { text: `새 버전을 내려받는 중… ${Math.max(0, Math.min(100, Math.round(Number(update.percent) || 0)))}%`, busy: true };
    case 'installing': return { text: '설치하고 있어요. 잠시 뒤 카운터가 다시 열려요.', busy: true };
    case 'confirm': return { text: "TV에 뜬 설치 안내에서 '업데이트'를 눌러 주세요.", action: 'install', label: '설치 안내 다시 열기', highlight: true };
    case 'failed': return { text: update.message || '업데이트하지 못했어요. 잠시 뒤 다시 시도해 주세요.', action: 'check', label: '다시 확인', error: true };
    default: return { text: '새 버전이 있는지 확인할 수 있어요.', action: 'check', label: '업데이트 확인' };
  }
}

export const TV_APK_ADDRESS = 'greeneatgo.vercel.app/counter/app/bapdaeri-counter-tv.apk';
