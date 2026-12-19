// "홈 화면에 추가" for /charge.
// Chrome on Android hands the page an install prompt (beforeinstallprompt) that a button may open.
// iPhone Safari and the other browsers have no such thing: there the button shows where the menu item is.

let deferred = null;
const listeners = new Set();
const tell = () => listeners.forEach((listener) => listener(deferred));

// Called once at page start: the browser fires the event early, often before the screen is drawn.
export function watchInstallPrompt(win = window) {
  win.addEventListener('beforeinstallprompt', (event) => { event.preventDefault(); deferred = event; tell(); });
  win.addEventListener('appinstalled', () => { deferred = null; tell(); });
}

export function onInstallPrompt(listener) {
  listeners.add(listener);
  listener(deferred);
  return () => listeners.delete(listener);
}

// 'accepted' | 'dismissed' | 'unavailable'. The browser allows one use of a prompt.
export async function askInstall() {
  if (!deferred) return 'unavailable';
  const prompt = deferred;
  deferred = null; tell();
  prompt.prompt();
  const choice = await prompt.userChoice.catch(() => null);
  return choice?.outcome === 'accepted' ? 'accepted' : 'dismissed';
}

// Already opened from the home-screen icon: nothing to offer.
export function openedFromHomeScreen(win = window) {
  return Boolean(win.matchMedia?.('(display-mode: standalone)').matches || win.navigator?.standalone === true);
}

// Which steps to show when the browser gives no prompt.
export function installGuide(userAgent = '', maxTouchPoints = 0) {
  const ua = String(userAgent);
  const apple = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
  // Opened inside another app (KakaoTalk, Naver, ...): the menu item is missing there.
  if (/KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|Line\//i.test(ua)) {
    return { kind: 'in-app', title: '브라우저에서 열어 주세요', steps: [
      apple ? '오른쪽 아래(또는 위) 메뉴에서 “Safari로 열기”를 누릅니다.' : '오른쪽 위 ⋮ 메뉴에서 “다른 브라우저로 열기”를 누릅니다.',
      '열린 화면에서 “홈 화면에 추가” 버튼을 다시 누릅니다.'] };
  }
  if (apple) {
    if (/CriOS|FxiOS|EdgiOS/.test(ua)) return { kind: 'ios-other', title: '아이폰에서 홈 화면에 추가', steps: [
      '주소창 옆 공유 버튼(네모에서 화살표가 올라가는 모양)을 누릅니다.', '“홈 화면에 추가”를 누릅니다.', '오른쪽 위 “추가”를 누릅니다.',
      '메뉴에 없으면 Safari로 이 주소를 열어 주세요.'] };
    return { kind: 'ios', title: '아이폰에서 홈 화면에 추가', steps: [
      '화면 아래 공유 버튼(네모에서 화살표가 올라가는 모양)을 누릅니다.', '목록을 내려 “홈 화면에 추가”를 누릅니다.', '오른쪽 위 “추가”를 누릅니다.'] };
  }
  if (/SamsungBrowser/.test(ua)) return { kind: 'samsung', title: '삼성 인터넷에서 홈 화면에 추가', steps: [
    '오른쪽 아래 ≡ 메뉴를 누릅니다.', '“현재 페이지 추가” → “홈 화면”을 누릅니다.', '“추가”를 누릅니다.'] };
  if (/Android/.test(ua)) return { kind: 'android', title: '안드로이드에서 홈 화면에 추가', steps: [
    '오른쪽 위 ⋮ 메뉴를 누릅니다.', '“홈 화면에 추가”(또는 “앱 설치”)를 누릅니다.', '“추가”(설치)를 누릅니다.'] };
  return { kind: 'desktop', title: '바로가기 만들기', steps: [
    '주소창 오른쪽의 설치 아이콘(모니터에 화살표)을 누르거나, 브라우저 메뉴에서 “앱 설치” 또는 “바로가기 만들기”를 누릅니다.',
    '폰에서는 폰 브라우저로 이 주소를 열어 같은 버튼을 눌러 주세요.'] };
}
