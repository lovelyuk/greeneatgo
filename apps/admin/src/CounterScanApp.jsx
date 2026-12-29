// Restaurant counter screen (/counter): a USB QR scanner such as Newland
// NLS-FR2780 works as a keyboard and "types" the member QR followed by Enter.
// This page listens for those keys on the document (no focused text field, so
// TV boxes and tablets never pop their on-screen keyboard), submits on Enter
// (or when the code stops arriving), shows the result big enough to read from the counter, then
// clears itself for the next guest. One scan = one voucher; the server binds
// the QR's one-time nonce to the idempotency key, so a double scan never
// charges twice.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { classifyScan, counterResultView, isRepeatScan, scanKeyChar, counterHistoryText } from './counterScan.js';
import { installCounterManifest, keepScreenAwake, keepServerWarm, unlockAudio } from './counterKiosk.js';
import { Settings } from 'lucide-react';
import { tvBridge, tvUpdateView, TV_APK_ADDRESS } from './counterTv.js';
import { readWatchMode, writeWatchMode, watchDiff, watchResultView, watchRowText, watchTime, WATCH_POLL_MS } from './counterWatch.js';
import './counter.css';

const RESET_AFTER_MS = 4000;
const IDLE_SUBMIT_MS = 120;
const MAX_SCAN_CHARS = 400;
const WATCH_NEXT_MS = 2500;      // several uses arrived together: each gets this long before the next
const WATCH_FAILS_BEFORE_NOTICE = 3;

export default function CounterScanApp({ supabase, apiBaseUrl }) {
  const [session, setSession] = useState(null), [booting, setBooting] = useState(true);
  // Installable full-screen app (Android: Chrome → 홈 화면에 추가 / 앱 설치).
  useEffect(() => installCounterManifest(), []);
  useEffect(() => {
    if (!supabase) { setBooting(false); return undefined; }
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setBooting(false); });
    const { data } = supabase.auth.onAuthStateChange((_e, next) => setSession(next));
    return () => data.subscription.unsubscribe();
  }, [supabase]);
  const app = useTvApp();
  if (booting) return <main className="counter-app counter-center">불러오는 중…</main>;
  if (!supabase || !apiBaseUrl) return <main className="counter-app counter-center">설정이 없어 사용할 수 없어요.</main>;
  if (!session) return <CounterSignedOut supabase={supabase} app={app} />;
  return <CounterScanner session={session} apiBaseUrl={apiBaseUrl} app={app} onLogout={() => supabase.auth.signOut({ scope: 'local' })} />;
}

// The TV app's updater (if this page runs inside it): one check when the screen opens, then on request.
function useTvApp() {
  const tv = useMemo(() => tvBridge(), []);
  const [update, setUpdate] = useState({ state: 'idle' });
  useEffect(() => {
    if (tv.kind !== 'app') return undefined;
    const onState = (event) => setUpdate(event.detail ?? {});
    window.addEventListener('bapdaeri-tv', onState);
    tv.check();
    return () => window.removeEventListener('bapdaeri-tv', onState);
  }, [tv]);
  return { tv, update };
}

// App version and update. Inside the TV app the app checks, downloads and installs by itself;
// in a browser the page is always current, so the button just reloads it.
function AppUpdateSection({ app }) {
  const { tv, update } = app;
  if (tv.kind === 'app') {
    const view = tvUpdateView(update, tv);
    return <section className="counter-set-block" aria-label="앱 업데이트">
      <h3>앱 업데이트<small>지금 버전 {tv.version || '-'}</small></h3>
      <p className={`counter-set-update ${view.error ? 'error' : ''} ${view.highlight ? 'new' : ''}`} role="status">{view.text}</p>
      {view.action && <button type="button" className={view.highlight ? 'primary' : ''} onClick={() => (view.action === 'install' ? tv.install() : tv.check())}>{view.label}</button>}
    </section>;
  }
  if (tv.kind === 'old-app') return <section className="counter-set-block" aria-label="앱 업데이트">
    <h3>앱 업데이트<small>지금 버전 {tv.version}</small></h3>
    <p className="counter-set-update new" role="status">이 TV 앱은 자동 업데이트가 없는 예전 버전이에요. 새 버전을 한 번만 직접 설치해 주세요. 그다음부터는 여기서 업데이트할 수 있어요.</p>
    <p className="counter-set-address">{TV_APK_ADDRESS}</p>
  </section>;
  return <section className="counter-set-block" aria-label="앱 업데이트">
    <h3>업데이트</h3>
    <p className="counter-set-update" role="status">웹 화면은 열 때마다 최신 버전이에요. 화면이 이상하면 새로 불러와 주세요.</p>
    <button type="button" onClick={() => window.location.reload()}>업데이트 확인 (새로 불러오기)</button>
  </section>;
}

// The settings popup. Signed out it is the whole screen's only control: log in, or check for an update.
function CounterSettings({ app, onClose, children, title, note }) {
  const box = useRef(null);
  useEffect(() => {
    if (!onClose) return undefined;
    box.current?.querySelector('[data-autofocus]')?.focus?.();
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return <div className="counter-set-backdrop" onMouseDown={(event) => { if (onClose && event.target === event.currentTarget) onClose(); }}>
    <div className="counter-set" role="dialog" aria-modal="true" aria-labelledby="counter-set-title" ref={box}>
      <div className="counter-set-head">
        <div><h1 id="counter-set-title">{title}</h1>{note && <p>{note}</p>}</div>
        {onClose && <button type="button" className="counter-set-close" onClick={onClose} aria-label="닫기" data-autofocus>닫기</button>}
      </div>
      <div className="counter-set-body">
        {children}
        <div className="counter-set-side">
          <AppUpdateSection app={app} />
          {app.tv.rotate && <section className="counter-set-block" aria-label="화면 방향">
            <h3>화면 방향</h3>
            <button type="button" onClick={() => app.tv.rotate()}>화면 90° 돌리기</button>
          </section>}
        </div>
      </div>
    </div>
  </div>;
}

function CounterSignedOut({ supabase, app }) {
  const [email, setEmail] = useState(''), [password, setPassword] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault(); setBusy(true); setError('');
    const { error: err } = await supabase.auth.signInWithPassword({ email, password });
    if (err) setError('이메일 또는 비밀번호를 확인해 주세요.');
    setBusy(false);
  }
  return <main className="counter-app counter-ready counter-signedout">
    <section className="counter-stage" aria-hidden="true" inert=""><ReadyGuide /><div className="counter-wave" /></section>
    <CounterSettings app={app} title="식권 스캔 카운터" note="식당관리자 계정으로 로그인해 주세요.">
      <form className="counter-login" onSubmit={submit}>
        <label>이메일<input type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required /></label>
        <label>비밀번호<input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required /></label>
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy}>로그인</button>
      </form>
    </CounterSettings>
  </main>;
}

// Logging out takes two presses inside the popup, so neither a stray tap nor a held remote button does it.
function LogoutButton({ onLogout }) {
  const [armed, setArmed] = useState(false), timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <button type="button" className={armed ? 'danger' : ''} onClick={() => {
    if (armed) { clearTimeout(timer.current); onLogout(); return; }
    setArmed(true); timer.current = setTimeout(() => setArmed(false), 5000);
  }}>{armed ? '한 번 더 누르면 로그아웃돼요' : '로그아웃'}</button>;
}

// The mascot art (public/counter/mascot-*.webp) is decoration: every word on the
// screen is real text, so messages, names and counts stay exact and readable.
const MASCOT = { hello: '/counter/mascot-hello.webp', done: '/counter/mascot-done.webp', sorry: '/counter/mascot-sorry.webp' };
const Mascot = ({ pose }) => <img className="counter-mascot" src={MASCOT[pose]} alt="" aria-hidden="true" draggable="false" />;

// Idle screen: guidance on the left, the mascot, and a looping phone demo on the
// right that replays the guest's real path (홈 → QR 탭 → 내 QR → 스캐너 → 사용 완료).
// The demo QR is scrambled so the scanner can never read the picture.
function ReadyGuide() {
  return <div className="counter-ready-layout">
    <div className="counter-guide">
      <p className="counter-over">어서 오세요!</p>
      <h1>QR은<br /><em>스캐너에 대 주세요</em></h1>
      <ol className="counter-steps" aria-label="사용 방법">
        <li className="s1">앱 홈에서 <b>QR</b> 탭</li>
        <li className="s2"><b>내 QR</b> 화면 열기</li>
        <li className="s3">스캐너에 화면 대기</li>
      </ol>
    </div>
    <Mascot pose="hello" />
    <div className="counter-demo" aria-hidden="true">
      <div className="demo-phone">
        <div className="demo-screen">
          <img className="d-home" src="/counter/demo-1-home.jpg" alt="" />
          <img className="d-qr" src="/counter/demo-2-qr.jpg" alt="" />
          <img className="d-used" src="/counter/demo-3-used.jpg" alt="" />
          <span className="d-tap" />
          <span className="d-beam" />
        </div>
      </div>
    </div>
  </div>;
}

// View-only screen while nothing is happening: no scanner here, so instead of the how-to
// it lists what the counter accepted most recently.
function WatchReady({ feed }) {
  const items = feed?.items ?? [];
  return <div className="counter-ready-layout counter-watch-layout">
    <div className="counter-guide">
      <h1>어서 오세요!</h1>
      <p className="counter-watch-lead">카운터에서 식권을 쓰면<br />여기에 바로 보여요</p>
    </div>
    <Mascot pose="hello" />
    <section className="counter-watch-list" aria-label="방금 사용">
      <h2>방금 사용<small>{feed ? `오늘 ${feed.today_count ?? 0}건` : '불러오는 중…'}</small></h2>
      {feed && items.length === 0 && <p className="counter-watch-empty">오늘은 아직 사용 내역이 없어요</p>}
      {items.length > 0 && <ol>{items.slice(0, 6).map((item) => <li key={item.id}><time>{watchTime(item.at)}</time><b>{item.name}</b><span>{watchRowText(item)}</span></li>)}</ol>}
    </section>
  </div>;
}

function CounterScanner({ session, apiBaseUrl, app, onLogout }) {
  const buffer = useRef(''), idle = useRef(null), resetTimer = useRef(null), inFlight = useRef(false), submit = useRef(null), lastUsed = useRef(null);
  const [state, setState] = useState({ kind: 'ready' }), [history, setHistory] = useState([]);
  const chime = useRef(typeof Audio !== 'undefined' ? new Audio('/audio/payment-success.mp3') : null);
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine !== false);
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [wake, setWake] = useState('pending');
  const [settings, setSettings] = useState(false);
  // View-only: this device announces what another counter accepted and never uses a voucher itself.
  const [watch, setWatch] = useState(() => readWatchMode());
  const [feed, setFeed] = useState(null), [feedDown, setFeedDown] = useState(false);
  const token = useRef(session.access_token);
  token.current = session.access_token;
  const attention = app.update.state === 'available' || app.update.state === 'confirm' || app.tv.kind === 'old-app';

  // Kiosk: keep the tablet screen on, watch the connection, check the chime.
  useEffect(() => keepScreenAwake({ onChange: setWake }), []);
  // The view-only screen reads every few seconds, which keeps the server awake by itself.
  useEffect(() => (watch ? undefined : keepServerWarm(apiBaseUrl)), [watch, apiBaseUrl]);
  useEffect(() => {
    const up = () => setOnline(true), down = () => setOnline(false);
    window.addEventListener('online', up); window.addEventListener('offline', down);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down); };
  }, []);
  useEffect(() => { unlockAudio(chime.current).then(ok => setSoundBlocked(!ok)); }, []);
  async function enableSound() {
    const ok = await unlockAudio(chime.current);
    setSoundBlocked(!ok);
  }

  // The scanner's keystrokes are collected here instead of in a text field.
  // A focused field makes Google TV / some tablet browsers open their
  // on-screen keyboard on every scan, even with inputmode="none".
  useEffect(() => {
    document.activeElement?.blur?.(); // the login field is gone; drop its focus
    if (watch) return undefined;      // view-only: a scanner plugged into this device does nothing
    const flush = () => {
      clearTimeout(idle.current);
      const raw = buffer.current; buffer.current = '';
      if (raw) submit.current?.(raw);
    };
    const onKey = e => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Enter') { if (buffer.current) { e.preventDefault(); flush(); } return; }
      const char = scanKeyChar(e);
      if (!char) return;
      buffer.current = (buffer.current + char).slice(-MAX_SCAN_CHARS);
      clearTimeout(idle.current);
      // Scanners configured without an Enter suffix: submit once input stops.
      idle.current = setTimeout(flush, IDLE_SUBMIT_MS);
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); clearTimeout(idle.current); buffer.current = ''; };
  }, [watch]);

  // View-only: read today's uses every few seconds and announce the new ones, one after another.
  useEffect(() => {
    if (!watch) return undefined;
    let stopped = false, busy = false, seen = null, fails = 0, showing = false;
    const waiting = [];
    const showNext = () => {
      clearTimeout(resetTimer.current);
      const item = waiting.shift();
      if (stopped || !item) { showing = false; if (!stopped) setState({ kind: 'ready' }); return; }
      showing = true;
      setState(watchResultView(item));
      if (chime.current) { try { chime.current.currentTime = 0; chime.current.play().then(() => setSoundBlocked(false), () => setSoundBlocked(true)); } catch { setSoundBlocked(true); } }
      resetTimer.current = setTimeout(showNext, waiting.length ? WATCH_NEXT_MS : RESET_AFTER_MS);
    };
    const read = async () => {
      if (stopped || busy || document.visibilityState === 'hidden') return;
      busy = true;
      try {
        const response = await fetch(`${apiBaseUrl}/transactions/counter-feed`, { headers: { Authorization: `Bearer ${token.current}` } });
        const payload = await response.json().catch(() => ({}));
        if (stopped) return;
        if (response.status === 401 || response.status === 403) {
          clearTimeout(resetTimer.current); waiting.length = 0; showing = false;
          setState({ kind: 'error', ...counterResultView(false, payload) });
          return;
        }
        if (!response.ok || !payload?.data) throw new Error('feed');
        fails = 0; setFeedDown(false); setOnline(true);
        const diff = watchDiff(seen, payload.data.items);
        seen = diff.seen;
        setFeed(payload.data);
        if (diff.fresh.length) { waiting.push(...diff.fresh); if (!showing) showNext(); }
        else if (!showing) setState((now) => (now.kind === 'error' ? { kind: 'ready' } : now));   // signed in again
      } catch {
        if (stopped) return;
        setOnline(navigator.onLine !== false);
        if (++fails >= WATCH_FAILS_BEFORE_NOTICE) setFeedDown(true);
      } finally { busy = false; }
    };
    setState({ kind: 'ready' }); setHistory([]);
    read();
    const timer = setInterval(read, WATCH_POLL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') read(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', read);
    return () => {
      stopped = true; clearInterval(timer); clearTimeout(resetTimer.current);
      document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('online', read);
      setFeed(null); setFeedDown(false); setState({ kind: 'ready' });
    };
  }, [watch, apiBaseUrl]);

  function switchWatch(next) {
    writeWatchMode(next);
    setWatch(next);
    setSettings(false);
  }

  async function redeem(raw) {
    const scan = classifyScan(raw);
    if (!scan || inFlight.current) return;
    const code = scan.code;
    // The QR is still held at the scanner: it was used a moment ago, so say
    // nothing. Each re-read extends the quiet period; a scan after a real
    // pause is answered by the server as before.
    if (isRepeatScan(lastUsed.current, code, Date.now())) { lastUsed.current.at = Date.now(); return; }
    const endpoint = scan.kind === 'kiosk' ? 'kiosk-receipt/redeem' : 'member-qr/redeem';
    inFlight.current = true; clearTimeout(resetTimer.current);
    setState({ kind: 'busy' });
    let view;
    try {
      const response = await fetch(`${apiBaseUrl}/transactions/${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ code }),
      });
      const payload = await response.json().catch(() => ({}));
      view = counterResultView(response.ok, payload);
      setOnline(true);
    } catch {
      setOnline(navigator.onLine !== false);
      view = counterResultView(false, { detail: { code: 'NETWORK', message: '인터넷 연결을 확인하고 다시 찍어 주세요.' } });
    }
    inFlight.current = false;
    setState(view);
    if (view.kind === 'success') {
      lastUsed.current = { code, at: Date.now() };
      try { chime.current.currentTime = 0; await chime.current.play(); setSoundBlocked(false); } catch { setSoundBlocked(true); }
      setHistory(h => [{ at: new Date(), name: view.name, remaining: view.remaining, duplicate: view.duplicate, receipt: view.receipt, quantity: view.quantity, ledger: view.ledger }, ...h].slice(0, 8));
    }
    if (view.code === 'UNAUTHENTICATED') return;
    resetTimer.current = setTimeout(() => setState({ kind: 'ready' }), RESET_AFTER_MS);
  }
  submit.current = redeem;

  return <main className={`counter-app counter-${state.kind} ${watch ? 'counter-watch' : ''}`}>
    {watch && <p className="counter-watch-badge" role="status"><i aria-hidden="true" />보기 전용 화면</p>}
    <button type="button" className={`counter-gear ${attention ? 'attention' : ''}`} onClick={() => setSettings(true)} aria-label={attention ? '설정 (새 버전이 있어요)' : '설정'} title="설정"><Settings aria-hidden="true" /></button>
    {settings && <CounterSettings app={app} title="설정" onClose={() => setSettings(false)}>
      <div className="counter-set-main">
        <section className="counter-set-block" aria-label="로그인 계정">
          <h3>로그인 계정</h3>
          <p className="counter-set-account">{session.user?.email ?? '-'}</p>
          <LogoutButton onLogout={onLogout} />
        </section>
        <section className="counter-set-block" aria-label="화면 용도">
          <h3>화면 용도<small>{watch ? '보기 전용' : '스캔 카운터'}</small></h3>
          <p className="counter-set-update">{watch
            ? '다른 카운터에서 사용된 식권을 보여 주기만 해요. 이 기기에서는 QR을 찍어도 사용되지 않아요.'
            : '주방이나 사무실 화면이라면 보기 전용으로 바꿀 수 있어요. 카운터에서 사용된 식권이 이 화면에도 떠요.'}</p>
          <button type="button" onClick={() => switchWatch(!watch)}>{watch ? '스캔 카운터로 돌아가기' : '보기 전용으로 쓰기'}</button>
        </section>
        <section className="counter-set-block" aria-label="상태">
          <h3>상태</h3>
          <div className="counter-set-chips">
            <span className={`counter-net ${online ? 'on' : 'off'}`} role="status" aria-label={online ? '인터넷 연결됨' : '인터넷 연결 끊김'}><i aria-hidden="true" />{online ? '인터넷 연결됨' : '인터넷 연결 끊김'}</span>
            {wake === 'off' && app.tv.kind === 'web' && <span className="counter-net warn" title="화면 꺼짐 방지가 해제됐어요">화면 꺼짐 주의</span>}
            {soundBlocked && <span className="counter-net warn">효과음 꺼짐</span>}
          </div>
        </section>
      </div>
    </CounterSettings>}
    {!online && <div className="counter-banner offline" role="alert">인터넷 연결이 끊겼어요. 와이파이를 확인해 주세요. {watch ? '연결되면 자동으로 다시 보여요.' : '연결되면 자동으로 다시 찍을 수 있어요.'}</div>}
    {online && watch && feedDown && <div className="counter-banner offline" role="alert">사용 내역을 불러오지 못하고 있어요. 잠시 후 자동으로 다시 시도해요.</div>}
    {online && soundBlocked && <button type="button" className="counter-banner sound" onClick={enableSound}>🔈 효과음이 꺼져 있어요. 눌러서 소리 켜기</button>}
    <section className="counter-stage" aria-live="assertive">
      {state.kind === 'ready' && (watch ? <WatchReady feed={feed} /> : <ReadyGuide />)}
      {state.kind === 'busy' && <div className="counter-checking"><Mascot pose="hello" /><h1>확인 중…</h1></div>}
      {state.kind === 'success' && <div className="counter-result"><Mascot pose="done" /><div className="counter-card"><div className="counter-icon" aria-hidden="true">✓</div>{state.quantity > 1 && !state.duplicate && <p className="counter-quantity" data-testid="counter-quantity">{state.quantity}<small>{state.ledger ? '끼' : '장'}</small></p>}<h1>{state.title}</h1><p className="counter-name">{state.name}</p><p>{state.detail}</p></div></div>}
      {state.kind === 'error' && <div className="counter-result"><Mascot pose="sorry" /><div className="counter-card"><div className="counter-icon" aria-hidden="true">!</div><h1>{state.title}</h1><p>{state.detail}</p>{state.code === 'UNAUTHENTICATED' && <button type="button" onClick={onLogout}>다시 로그인</button>}</div></div>}
      <div className="counter-wave">{state.kind === 'ready' && <p className="counter-down"><span>오늘도 <b>맛있는 한 끼</b> 되세요</span></p>}</div>
    </section>
    {!watch && history.length > 0 && <ol className="counter-history" aria-label="최근 사용">
      {history.map((h, i) => <li key={i}><time>{h.at.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time><span>{h.name}</span><span>{counterHistoryText(h)}</span></li>)}
    </ol>}
  </main>;
}
