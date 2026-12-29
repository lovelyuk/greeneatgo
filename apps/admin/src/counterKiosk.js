// Kiosk helpers for the /counter screen on an Android tablet.
// - installCounterManifest: makes /counter installable as a full-screen app.
// - keepScreenAwake: Screen Wake Lock, re-acquired when the tab is visible again.
// - unlockAudio: probes whether the chime may play without a tap.
// - keepServerWarm: a small request now and then, so the first scan after a quiet spell is not slow.

export function installCounterManifest(doc = document) {
  const added = [];
  const ensure = (selector, make) => {
    if (doc.head.querySelector(selector)) return;
    const el = make(); doc.head.appendChild(el); added.push(el);
  };
  ensure('link[rel="manifest"]', () => Object.assign(doc.createElement('link'), { rel: 'manifest', href: '/counter/manifest.webmanifest' }));
  ensure('meta[name="mobile-web-app-capable"]', () => Object.assign(doc.createElement('meta'), { name: 'mobile-web-app-capable', content: 'yes' }));
  const theme = doc.head.querySelector('meta[name="theme-color"]');
  const previousTheme = theme?.getAttribute('content');
  theme?.setAttribute('content', '#0a0d14');
  return () => { added.forEach(el => el.remove()); if (theme && previousTheme != null) theme.setAttribute('content', previousTheme); };
}

export function keepScreenAwake({ nav = navigator, doc = document, onChange = () => {} } = {}) {
  if (!nav?.wakeLock?.request) { onChange('unsupported'); return () => {}; }
  let sentinel = null, stopped = false;
  async function acquire() {
    if (stopped || doc.visibilityState !== 'visible' || sentinel) return;
    try {
      sentinel = await nav.wakeLock.request('screen');
      onChange('on');
      sentinel.addEventListener?.('release', () => { sentinel = null; if (!stopped) onChange('off'); });
    } catch { onChange('off'); }
  }
  const onVisible = () => { if (doc.visibilityState === 'visible') acquire(); };
  doc.addEventListener('visibilitychange', onVisible);
  acquire();
  return () => { stopped = true; doc.removeEventListener('visibilitychange', onVisible); sentinel?.release?.().catch?.(() => {}); sentinel = null; };
}

export const WARM_EVERY_MS = 3 * 60 * 1000;

/**
 * The API server is switched off after a quiet spell and needs 2 to 3 seconds to start again.
 * Asks for /health (no login, no database, nothing recorded) at once, then every few minutes while
 * the screen is visible, and when it comes back. A failure is ignored: a scan reports its own errors.
 */
export function keepServerWarm(apiBaseUrl, { doc = document, win = window, request = (...args) => fetch(...args), every = WARM_EVERY_MS } = {}) {
  let busy = false;
  const ping = async () => {
    if (busy || doc.visibilityState === 'hidden') return;
    busy = true;
    try { await request(`${apiBaseUrl}/health`, { cache: 'no-store' }); } catch { /* offline: the next one tries again */ } finally { busy = false; }
  };
  ping();
  const timer = setInterval(ping, every);
  doc.addEventListener('visibilitychange', ping);
  win.addEventListener('online', ping);
  return () => { clearInterval(timer); doc.removeEventListener('visibilitychange', ping); win.removeEventListener('online', ping); };
}

/** Resolves true when the chime can play without a user gesture. */
export async function unlockAudio(audio) {
  if (!audio?.play) return false;
  const volume = audio.volume;
  try {
    // Muted playback is always allowed, so probe un-muted at volume 0: that
    // is what the autoplay policy actually blocks.
    audio.muted = false; audio.volume = 0;
    await audio.play();
    audio.pause(); audio.currentTime = 0;
    return true;
  } catch {
    return false;
  } finally {
    audio.muted = false; audio.volume = volume;
  }
}
