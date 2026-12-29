import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AlertTriangle, BarChart3, Bell, Building2, CalendarDays, CheckCircle2, ChevronDown, Coffee, CreditCard, Download, FileSpreadsheet, FileText, Home, LogOut, Printer, QrCode, RefreshCw, Search, Send, Settings, Users, WalletCards, X, XCircle, Layers, Ticket, Undo2 } from 'lucide-react';
import { createClient } from '@supabase/supabase-js';
import Cropper from 'react-easy-crop';
import './style.css';
import './themes/skins.css';
import './themes/layouts.css';
import './themes/calm-dark.css';
import './themes/forest-stubs.css';
import './themes/forest.css';
import './themes/compact.css';
import { ADMIN_THEMES, DEFAULT_THEME_ID, applyThemeToDocument, companyTableRows, dailyAverage, latestPayments, normalizeThemeId, ratingDistribution, readLastTheme, rememberLastTheme, themeById, ticketCalendar } from './themes.js';
import { MAX_MENU_PHOTOS, menuPhotos, photoSlotsLeft, addPhotos, removePhoto, movePhoto, photoPayload } from './menuPhotos.js';
import './menuPhotos.css';
import { PaymentHistoryDashboard } from './PaymentFeatures.jsx';
import SettlementDemoPanel from './SettlementDemoPanel.jsx';
const PurchaseApp = React.lazy(() => import('./PurchaseApp.jsx'));
const CounterScanApp = React.lazy(() => import('./CounterScanApp.jsx'));
const PlatformAdminScreen = React.lazy(() => import('./PlatformAdminScreen.jsx'));
import { contractFormFromItem, subsidyContractInvalid } from './contractForm.js';
import { PrepurchaseBuy } from './CompanyPrepurchaseBuy.jsx';
import { MerchantPrepurchaseRefunds, PrepurchaseRefundCell, PrepurchaseRefundDialog } from './PrepurchaseRefunds.jsx';
import { CompanyPrepurchaseTaxInvoices, MerchantPrepurchaseTaxInvoices } from './PrepurchaseTaxInvoices.jsx';
import { paidByLabel, purchasableItems } from './companyPrepurchase.js';
import { PREPURCHASE_MAX_QUANTITY, PREPURCHASE_MAX_UNIT_PRICE, prepurchaseChargeInvalid, prepurchaseChargePayload, prepurchaseChargeTotal, prepurchaseItems } from './prepurchase.js';
import { captureGeneration, generationIsCurrent } from './generationGuard.js';
import { currentPeriodYm, departmentParts, formatPeriodYm, joinDepartment, mapCompanySubsidy, mapCompanyUsage, monthDistance, monthRange, shiftPeriodYm, SUBSIDY_WORDS, USAGE_WORDS } from './companyUsage.js';
import { dailyUsageSheet, displayCell, employeeUsageSheet, monthlyUsageSheet, usageSheetPrintHtml, usageSheetXlsx } from './usageExport.js';
import { XLSX_MIME } from './simpleXlsx.js';
import { filterMerchantTransactions, merchantMealPaymentIds, merchantRecentKpis, reconcileMerchantPaymentFeed } from './merchantPaymentFeed.js';
import { BANNER_PLACEMENTS, apiItems, bannerCtr, bannerFormFromItem, bannerListQuery, bannerStatsContract, bannerStatus, imageRatioStatus, isHttpsUrl, normalizeBannerPayload, utcIsoToLocalDateTime } from './partnerBanner.js';
import {
  buildPaymentPayload, canCompanyDispute, canConfirmAndRequest, canMerchantBeginRevision, canMerchantCancelTransaction,
  canMerchantIssue, canMerchantMarkPaid, canMerchantSend, canRefreshInvoiceStatus,
  fetchAllSettlementSummaries, hasInvoiceDocument, isBusinessPartyComplete,
  mapSettlement, openDocumentInNewWindow, paymentFormForSettlement, PAYMENT_STATUS_LABELS,
  replaceSettlementDetail, settlementApiRoot, bizNoWithBranch, billingOverview, settlementPaid } from './settlementApi.js';
import RevenueBasisPanel from './RevenueBasis.jsx';
import { askInstall, installGuide, onInstallPrompt, openedFromHomeScreen, watchInstallPrompt } from './chargeInstall.js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const apiBaseUrl = import.meta.env.VITE_API_BASE_URL;

const supabase = supabaseUrl && supabaseAnonKey ? createClient(supabaseUrl, supabaseAnonKey) : null;

const paymentSuccessAudioUrl = '/audio/payment-success.mp3';
let paymentSuccessAudio = null;
let paymentAudioUnlocked = false;

function getPaymentSuccessAudio() {
  if (typeof Audio === 'undefined') return null;
  paymentSuccessAudio ??= new Audio(paymentSuccessAudioUrl);
  paymentSuccessAudio.preload = 'auto';
  return paymentSuccessAudio;
}

function unlockPaymentAudio() {
  if (paymentAudioUnlocked) return;
  const audio = getPaymentSuccessAudio();
  if (!audio) return;
  audio.volume = 0;
  const attempt = audio.play();
  if (!attempt) return;
  attempt.then(() => {
    audio.pause();
    audio.currentTime = 0;
    audio.volume = 1;
    paymentAudioUnlocked = true;
  }).catch(() => { audio.volume = 1; });
}

function assertEnv() {
  const missing = [];
  if (!supabaseUrl) missing.push('VITE_SUPABASE_URL');
  if (!supabaseAnonKey) missing.push('VITE_SUPABASE_ANON_KEY');
  if (!apiBaseUrl) missing.push('VITE_API_BASE_URL');
  return missing;
}

async function publicApiFetch(path, options = {}) {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers ?? {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = payload.detail ?? payload.error ?? {};
    const error = new Error(detail.message || detail.code || `API 오류 (${response.status})`);
    error.code = detail.code;
    throw error;
  }
  return payload.data;
}

// A platform admin working on a company's behalf: while a company is chosen, every
// authenticated call names it. The server honours the header only for the company
// profile and staff endpoints, and only for a platform admin.
let actingCompanyId = null;
const actingHeaders = () => (actingCompanyId ? { 'X-Acting-Company': actingCompanyId } : {});

async function apiFetch(path, token, options = {}) {
  const headers = {
    Authorization: `Bearer ${token}`,
    ...actingHeaders(),
    ...(options.headers ?? {}),
  };
  if (!(options.body instanceof FormData) && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...options,
    headers,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = payload.detail ?? payload.error ?? {};
    const error = new Error(detail.message || detail.code || `API 오류 (${response.status})`);
    error.code = detail.code || payload.code;
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload.data;
}

async function apiFileFetch(path, token) {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    headers: { Authorization: `Bearer ${token}`, ...actingHeaders() },
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const detail = payload.detail ?? payload.error ?? {};
    const error = new Error(detail.message || detail.code || `파일 API 오류 (${response.status})`);
    error.code = detail.code || payload.code;
    error.status = response.status;
    throw error;
  }
  return {
    blob: await response.blob(),
    disposition: response.headers.get('Content-Disposition') ?? '',
  };
}

function responseFilename(disposition, fallback) {
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try { return decodeURIComponent(encoded); } catch { return fallback; }
  }
  return disposition.match(/filename="?([^";]+)"?/i)?.[1] ?? fallback;
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function showBlob(blob, previewWindow) {
  if (!previewWindow) throw new Error('팝업이 차단됐어요. 이 사이트의 팝업을 허용한 뒤 다시 시도해 주세요.');
  const url = URL.createObjectURL(blob);
  previewWindow.opener = null;
  previewWindow.location.replace(url);
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}

const ThemeContext = React.createContext(null);
// Outside the dashboard (login, loading) follow whatever theme is on <html>.
function useAdminTheme() {
  const value = React.useContext(ThemeContext);
  if (value) return value;
  const themeId = normalizeThemeId(typeof document === 'undefined' ? DEFAULT_THEME_ID : document.documentElement.dataset.theme);
  return themeContextFor(themeId);
}
function themeContextFor(themeId) {
  const theme = themeById(themeId);
  return { ...theme, themeId: theme.id, extras: theme.extras === true };
}
// Admin themes apply to the admin app only; /shop and /counter keep their own design.
const isAdminRoute = typeof window === 'undefined'
  || !['/shop', '/counter'].includes(window.location.pathname.replace(/\/+$/, '') || '/');
// Screens before login show the last theme used on this browser (cosmetic only;
// the account setting from /me wins as soon as the dashboard loads).
if (typeof document !== 'undefined' && isAdminRoute) applyThemeToDocument(readLastTheme());

function BrandMark({ place = 'page' }) {
  const theme = useAdminTheme();
  return <div className="brandmark" aria-label="밥대리">
    <img src={place === 'login' ? theme.logo.replace('lockup', 'full_admin') : place === 'sidebar' ? theme.sidebarLogo ?? theme.logo : theme.logo} alt="밥대리" />
  </div>;
}

function ThemePicker({ value, onChange, disabled }) {
  return <label className="theme-picker">
    <span>화면 테마</span>
    <select aria-label="화면 테마" value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled}>
      {ADMIN_THEMES.map((theme) => <option key={theme.id} value={theme.id}>{theme.label}</option>)}
    </select>
  </label>;
}

// One login for several companies (e.g. branch offices billed separately): pick the company to work in.
function CompanySwitcher({ token, companyId, disabled, onSwitched }) {
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let live = true;
    apiFetch('/admin/company/memberships', token).then((data) => { if (live) setItems(data?.items ?? []); }).catch(() => { if (live) setItems([]); });
    return () => { live = false; };
  }, [token, companyId]);
  if (items.length < 2) return null;
  const label = (item) => `${item.name ?? '업체'}${item.sub_biz_no ? ` (종사업장 ${item.sub_biz_no})` : ''}`;
  async function change(event) {
    const next = event.target.value;
    if (busy || !next || next === companyId) return;
    setBusy(true); setProblem('');
    try { await apiFetch('/admin/company/switch', token, { method: 'POST', body: JSON.stringify({ company_id: next }) }); await onSwitched(); }
    catch (switchError) { setProblem(switchError.message || '업체를 전환하지 못했어요.'); }
    finally { setBusy(false); }
  }
  return <label className="theme-picker company-switcher">
    <span>업체 전환</span>
    <select aria-label="업체 전환" value={companyId ?? ''} onChange={change} disabled={disabled || busy}>
      {items.map((item) => <option key={item.company_id} value={item.company_id}>{label(item)}</option>)}
    </select>
    {problem && <small role="alert" className="company-switcher-problem">{problem}</small>}
  </label>;
}

function SidebarAccount({ name, role }) {
  const initial = (name || '관').trim().slice(0, 1);
  return <div className="sidebar-account" aria-label="로그인 계정">
    <span className="sidebar-account-avatar" aria-hidden="true">{initial}</span>
    <span className="sidebar-account-copy"><strong>{name || '-'}</strong><small>{role}</small></span>
  </div>;
}

/* Calm Dark only: 방금 들어온 결제 (from the merchant transaction feed already loaded). */
function RecentPaymentsWidget({ items }) {
  const rows = latestPayments(items, 5);
  return <article className="dash-card dash-detail-card theme-extra recent-payments-widget">
    <div className="dash-table-heading"><h3>방금 들어온 결제</h3><span>최근 {rows.length}건</span></div>
    {rows.length === 0 ? <p className="dash-empty">아직 들어온 결제가 없어요.</p> : <ul className="recent-payments-list">{rows.map((row) => <li key={row.id}>
      <time>{new Date(row.created_at).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false })}</time>
      <span className="recent-payments-who"><strong>{row.employee_name || '-'}</strong><small>{row['company_name'] || '일반 고객'} · {row.product_name || row.meal_window || '식대'}</small></span>
      <span className="recent-payments-type">{({ ledger: '장부', subsidized: '보조금', voucher: '식권', direct: '카드' })[row.pay_type] ?? '결제'}</span>
      <strong className="money">{Math.abs(Number(row.amount ?? row.product_price ?? 0)).toLocaleString('ko-KR')}원</strong>
    </li>)}</ul>}
  </article>;
}

/* Calm Dark only: 별점 분포 for the reviews screen. */
function RatingDistributionWidget({ items }) {
  const rows = ratingDistribution(items);
  return <div className="theme-extra rating-distribution" aria-label="별점 분포">
    {rows.map((row) => <div key={row.star} className="rating-distribution-row">
      <span>{row.star}점</span>
      <i aria-hidden="true"><b style={{ width: `${row.ratio}%` }} /></i>
      <strong>{row.count}</strong>
    </div>)}
  </div>;
}

/* Calm Dark only: how the buffet menu looks in the buyer app. */
function DailyMenuPhonePreview({ form }) {
  return <aside className="theme-extra daily-menu-phone" aria-label="앱 미리보기">
    <div className="daily-menu-phone-screen">
      <small>TODAY BUFFET</small>
      <strong>{form.title || '오늘 뷔페 메뉴'}</strong>
      {form.image_urls?.[0] ? <img src={form.image_urls[0]} alt="" /> : <div className="daily-menu-phone-image">이미지 없음</div>}
      <p>{form.menu_text || '메뉴를 입력하면 여기에 보여요'}</p>
      <span>{form.service_date}</span>
    </div>
    <p className="daily-menu-phone-caption">구매자 앱 홈에 이렇게 보여요</p>
  </aside>;
}

function AuthLinkNotice() {
  const params = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const auth = params.get('auth');
  const error = params.get('error_description') || hashParams.get('error_description');
  const type = params.get('type') || hashParams.get('type');
  const hasAuthCode = params.has('code') || hashParams.has('access_token') || auth === 'confirmed' || type === 'signup';

  if (error) {
    return <div className="alert error">이메일 인증 링크 처리 중 문제가 생겼어요: {decodeURIComponent(error)}</div>;
  }
  if (!hasAuthCode) return null;
  return <div className="alert success">
    이메일 인증이 완료됐어요. 이제 밥대리 앱으로 돌아가 로그인한 뒤 회사 초대코드를 입력해 주세요.
  </div>;
}

function LegalLinks({ consent = false }) {
  return <div className="legal-links">
    {consent && <span>가입하면 아래 문서에 동의한 것으로 봅니다.</span>}
    <nav aria-label="법적 고지">
      <a href="/terms.html" target="_blank" rel="noreferrer">이용약관</a>
      <span aria-hidden="true">·</span>
      <a href="/privacy.html" target="_blank" rel="noreferrer">개인정보 처리방침</a>
    </nav>
  </div>;
}

// Korean mobile numbers as people type them.
const mobileDigits = (value) => String(value ?? '').replace(/\D/g, '');
const isMobileNumber = (value) => /^01[016789][0-9]{7,8}$/.test(mobileDigits(value));
const formatMobile = (value) => {
  const digits = mobileDigits(value);
  if (digits.length === 11) return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`;
  if (digits.length === 10) return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  return String(value ?? '');
};

// Forgotten password: the login e-mail plus the mobile number registered on the account,
// then the 6-digit code texted to that number and the new password. The first answer is the
// same whether or not the account exists or the number matches.
function ForgotPasswordScreen({ initialEmail, onBack }) {
  const [email, setEmail] = useState(initialEmail ?? ''), [phone, setPhone] = useState('');
  const [request, setRequest] = useState(null);
  const [code, setCode] = useState(''), [password, setPassword] = useState(''), [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [changed, setChanged] = useState(false);
  async function askCode(event) {
    event?.preventDefault();
    if (!isMobileNumber(phone)) { setError('휴대폰 번호를 010으로 시작하는 숫자로 입력해 주세요.'); return; }
    setBusy(true); setError('');
    try {
      const data = await publicApiFetch('/auth/password-reset/request', { method: 'POST', body: JSON.stringify({ email: email.trim(), phone: mobileDigits(phone) }) });
      setRequest(data); setCode('');
    } catch (requestError) { setError(requestError.message); } finally { setBusy(false); }
  }
  async function change(event) {
    event.preventDefault();
    if (password.length < 8) { setError('비밀번호는 8자 이상으로 정해 주세요.'); return; }
    if (password !== confirm) { setError('두 비밀번호가 서로 달라요.'); return; }
    setBusy(true); setError('');
    try {
      await publicApiFetch('/auth/password-reset/confirm-code', { method: 'POST', body: JSON.stringify({ request_id: request.request_id, code: code.trim(), password }) });
      setChanged(true);
    } catch (confirmError) { setError(confirmError.message); } finally { setBusy(false); }
  }
  return <main className="auth-page login-page">
    <section className="login-card">
      <div className="login-brand"><BrandMark place="login" /></div>
      <p className="eyebrow">PASSWORD</p>
      <h2>비밀번호 재설정</h2>
      {changed ? <>
        <div className="alert success" role="status">비밀번호를 바꿨어요. 새 비밀번호로 로그인해 주세요.</div>
        <button type="button" className="primary" onClick={onBack}>로그인하러 가기</button>
      </> : request ? <>
        <div className="alert success" role="status">계정에 등록된 번호가 맞다면 <strong>{formatMobile(phone)}</strong>(으)로 인증번호 6자리를 문자로 보냈어요. {request.valid_minutes ?? 10}분 안에 입력해 주세요.</div>
        <form onSubmit={change} className="form">
          <label>인증번호
            <input value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="문자로 받은 6자리" pattern="[0-9]{6}" required autoFocus />
          </label>
          <label>새 비밀번호
            <input value={password} onChange={(event) => setPassword(event.target.value)} type="password" placeholder="8자리 이상" minLength="8" autoComplete="new-password" required />
          </label>
          <label>새 비밀번호 확인
            <input value={confirm} onChange={(event) => setConfirm(event.target.value)} type="password" placeholder="한 번 더 입력" minLength="8" autoComplete="new-password" required />
          </label>
          {error && <div className="alert error">{error}</div>}
          <button className="primary" disabled={busy}>{busy ? '바꾸는 중...' : '비밀번호 바꾸기'}</button>
          <button type="button" className="ghost" disabled={busy} onClick={() => { setRequest(null); setError(''); }}>인증번호 다시 받기</button>
        </form>
        <p className="muted">문자가 오지 않으면 이메일과 번호를 다시 확인해 주세요. 계정에 휴대폰 번호를 등록하지 않았다면 문자가 가지 않아요. 그때는 고객센터로 문의해 주세요.</p>
      </> : <>
        <p className="muted">로그인 이메일과 계정에 등록한 휴대폰 번호를 입력하면 인증번호를 문자로 보내 드려요.</p>
        <form onSubmit={askCode} className="form">
          <label>이메일
            <input value={email} onChange={(event) => setEmail(event.target.value)} type="email" placeholder="admin@example.com" autoComplete="username" required />
          </label>
          <label>휴대폰 번호
            <input value={phone} onChange={(event) => setPhone(event.target.value)} type="tel" inputMode="tel" placeholder="010-1234-5678" autoComplete="tel" required />
          </label>
          {error && <div className="alert error">{error}</div>}
          <button className="primary" disabled={busy}>{busy ? '보내는 중...' : '인증번호 받기'}</button>
          <button type="button" className="ghost" onClick={onBack}>로그인으로 돌아가기</button>
        </form>
      </>}
    </section>
  </main>;
}

// A reset link mailed before the switch to SMS codes (/?reset=<token>) still opens here until it expires.
function ResetPasswordScreen({ token, onDone }) {
  const [password, setPassword] = useState(''), [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [changed, setChanged] = useState(false);
  async function submit(event) {
    event.preventDefault();
    if (password.length < 8) { setError('비밀번호는 8자 이상으로 정해 주세요.'); return; }
    if (password !== confirm) { setError('두 비밀번호가 서로 달라요.'); return; }
    setBusy(true); setError('');
    try {
      await publicApiFetch('/auth/password-reset/confirm', { method: 'POST', body: JSON.stringify({ token, password }) });
      setChanged(true);
    } catch (confirmError) { setError(confirmError.message); } finally { setBusy(false); }
  }
  return <main className="auth-page login-page">
    <section className="login-card">
      <div className="login-brand"><BrandMark place="login" /></div>
      <p className="eyebrow">PASSWORD</p>
      <h2>새 비밀번호 정하기</h2>
      {changed ? <>
        <div className="alert success" role="status">비밀번호를 바꿨어요. 새 비밀번호로 로그인해 주세요.</div>
        <button type="button" className="primary" onClick={onDone}>로그인하러 가기</button>
      </> : <form onSubmit={submit} className="form">
        <label>새 비밀번호
          <input value={password} onChange={(event) => setPassword(event.target.value)} type="password" placeholder="8자리 이상" minLength="8" autoComplete="new-password" required />
        </label>
        <label>새 비밀번호 확인
          <input value={confirm} onChange={(event) => setConfirm(event.target.value)} type="password" placeholder="한 번 더 입력" minLength="8" autoComplete="new-password" required />
        </label>
        {error && <div className="alert error">{error}</div>}
        <button className="primary" disabled={busy}>{busy ? '바꾸는 중...' : '비밀번호 바꾸기'}</button>
        <button type="button" className="ghost" onClick={onDone}>로그인으로 돌아가기</button>
      </form>}
    </section>
  </main>;
}

function LoginScreen({ missingEnv, onLogin, purpose = 'admin', extra = null }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [forgot, setForgot] = useState(false);

  async function submit(event) {
    event.preventDefault();
    unlockPaymentAudio();
    setError('');
    setBusy(true);
    const { data, error: loginError } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (loginError) {
      setError(loginError.message === 'Email not confirmed' ? '이메일 인증 설정이 켜져 있어 로그인할 수 없어요. Supabase에서 Confirm email을 꺼주세요.' : loginError.message);
      return;
    }
    onLogin(data.session);
  }

  if (forgot) return <ForgotPasswordScreen initialEmail={email} onBack={() => setForgot(false)} />;
  return <main className="auth-page login-page">
    <section className="login-card">
      <div className="login-brand">
        <BrandMark place="login" />
        <p className="login-tagline">건강한 한 끼, 밥대리</p>
      </div>
      <p className="eyebrow">{purpose === 'charge' ? 'VOUCHER CHARGE' : 'ADMIN LOGIN'}</p>
      <h2>{purpose === 'charge' ? '식권충전 로그인' : '관리자 로그인'}</h2>
      <p className="muted">{purpose === 'charge' ? '식당관리자 계정으로 로그인하면 식권충전 화면이 열려요.' : '회사관리자 또는 식당관리자 계정으로 운영 화면에 들어갈 수 있어요.'}</p>
      <AuthLinkNotice />
      {missingEnv.length > 0 && <div className="alert error">Vercel 환경변수 누락: {missingEnv.join(', ')}</div>}
      <form onSubmit={submit} className="form">
        <label>이메일
          <input value={email} onChange={(event) => setEmail(event.target.value)} type="email" placeholder="admin@example.com" required />
        </label>
        <label>비밀번호
          <input value={password} onChange={(event) => setPassword(event.target.value)} type="password" placeholder="비밀번호" required />
        </label>
        {error && <div className="alert error">{error}</div>}
        <button className="primary" disabled={busy || missingEnv.length > 0}>{busy ? '로그인 중...' : '운영 시작하기'}</button>
        <button type="button" className="link-button login-forgot" onClick={() => { setError(''); setForgot(true); }}>비밀번호를 잊으셨나요?</button>
      </form>
      {extra}
      <LegalLinks />
    </section>
  </main>;
}


// Invitation opened from the texted link. Usually on a phone, while the admin site is a PC
// layout: a phone signs up and is then shown the PC address instead of the dashboard.
function InviteClaimScreen({ token, missingEnv, session, onClaimed }) {
  const [invite, setInvite] = useState(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);   // { kind: 'created' | 'added', email } on a phone
  const [copied, setCopied] = useState(false);
  const onPhone = () => window.matchMedia?.('(max-width: 760px)').matches ?? false;
  const pcAddress = window.location.host;

  useEffect(() => {
    async function loadInvite() {
      setBusy(true);
      setError('');
      try {
        const data = await publicApiFetch(`/invites/${token}`);
        setInvite(data);
        if (data.email) setEmail(data.email);
        if (data.phone) setPhone(formatMobile(data.phone));
      } catch (inviteError) {
        setError(inviteError.message);
      } finally {
        setBusy(false);
      }
    }
    loadInvite();
  }, [token]);

  async function signUpAndClaim(event) {
    event.preventDefault();
    const loginEmail = (invite?.email || email).trim();
    if (phone.trim() && !isMobileNumber(phone)) { setError('휴대폰 번호를 010으로 시작하는 숫자로 입력해 주세요.'); return; }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (session) await supabase.auth.signOut({ scope: 'local' });
      // The server creates the account from the invite (public signup is disabled).
      let accepted;
      try {
        accepted = await publicApiFetch(`/invites/${token}/accept`, {
          method: 'POST',
          body: JSON.stringify({ password, display_name: displayName.trim() || null, email: invite?.email ? null : loginEmail, phone: mobileDigits(phone) || null }),
        });
      } catch (acceptError) {
        // One login for several companies: an address that already has a company-admin account adds this company to it.
        if (acceptError.code !== 'EMAIL_ALREADY_REGISTERED' || invite?.role !== 'company_admin') throw acceptError;
        const { data: signedIn, error: existingError } = await supabase.auth.signInWithPassword({ email: loginEmail, password });
        if (existingError || !signedIn?.session) throw new Error('이미 관리자 계정이 있는 이메일이에요. 그 계정의 비밀번호를 입력하면 이 업체가 같은 계정에 추가됩니다.');
        try { await apiFetch(`/invites/${token}/claim`, signedIn.session.access_token, { method: 'POST', body: JSON.stringify({}) }); }
        catch (joinError) { await supabase.auth.signOut({ scope: 'local' }); throw joinError; }
        if (onPhone()) { await supabase.auth.signOut({ scope: 'local' }); setDone({ kind: 'added', email: loginEmail }); return; }
        setMessage('기존 계정에 이 업체를 추가했어요. 왼쪽 메뉴의 업체 전환에서 바꿔 볼 수 있습니다.');
        setTimeout(onClaimed, 900);
        return;
      }
      if (onPhone()) { setDone({ kind: 'created', email: accepted.email }); return; }
      const { error: signInError } = await supabase.auth.signInWithPassword({ email: accepted.email, password });
      if (signInError) throw signInError;
      setMessage('가입과 초대 연결이 완료됐어요. 바로 관리자 화면으로 이동합니다.');
      setTimeout(onClaimed, 500);
    } catch (claimError) {
      setError(claimError.message);
    } finally {
      setBusy(false);
    }
  }

  async function openHere() {
    setBusy(true); setError('');
    try {
      const { error: signInError } = await supabase.auth.signInWithPassword({ email: done.email, password });
      if (signInError) throw signInError;
      onClaimed();
    } catch (openError) { setError(openError.message); setBusy(false); }
  }

  if (done) return <main className="auth-page login-page">
    <section className="login-card invite-done">
      <div className="invite-done-check" aria-hidden="true">✓</div>
      <h2>{done.kind === 'added' ? '업체가 추가됐어요' : '가입이 끝났어요'}</h2>
      <p className="muted">{done.kind === 'added'
        ? <>{invite?.company_name ?? '초대받은 업체'}가 지금 쓰는 관리자 계정에 추가됐어요.<br/>PC에서 로그인한 뒤 왼쪽 메뉴의 <strong>업체 전환</strong>에서 바꿔 볼 수 있어요.</>
        : <>{invite?.company_name ?? invite?.merchant_name ?? ''} 관리자 계정이 만들어졌어요.<br/>관리페이지는 <strong>PC에서</strong> 이용해 주세요.</>}</p>
      <dl className="invite-done-card">
        <dt>PC에서 열 주소</dt><dd>{pcAddress}</dd>
        <dt>로그인 아이디</dt><dd>{done.email}</dd>
      </dl>
      <p className="invite-done-tip">주소는 받은 문자에도 적혀 있어요. PC 브라우저 주소창에 입력하고 위 아이디로 로그인하세요.</p>
      {error && <div className="alert error">{error}</div>}
      <button type="button" className="primary" onClick={async () => { try { await navigator.clipboard.writeText(pcAddress); setCopied(true); } catch { setCopied(false); } }}>{copied ? '주소를 복사했어요' : '주소 복사'}</button>
      <button type="button" className="ghost" disabled={busy} onClick={openHere}>그냥 폰에서 열기</button>
    </section>
  </main>;

  const inviter = invite?.role === 'merchant_admin' ? null : invite?.merchant_name;
  const title = invite?.role === 'merchant_admin' ? (invite?.merchant_name ?? '식당') : (invite?.company_name ?? '회사');
  return <main className="auth-page login-page">
    <section className="login-card invite-card">
      <div className="login-brand invite-brand"><BrandMark place="login" /></div>
      <h2 className="invite-title">{invite ? <>{title}<br/>관리자 가입</> : '관리자 가입'}</h2>
      {invite && <p className="muted invite-from">{inviter ? `${inviter}의 초대 · ` : ''}{new Date(invite.expires_at).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' })}까지</p>}
      {missingEnv.length > 0 && <div className="alert error">Vercel 환경변수 누락: {missingEnv.join(', ')}</div>}
      {session && <div className="alert warning">현재 {session.user.email} 계정으로 로그인되어 있어요. 초대 수락 시 기존 계정 덮어쓰기를 막기 위해 자동 로그아웃 후 아래 이메일로 가입합니다.</div>}
      {error && <div className="alert error">{error}</div>}
      {message && <div className="alert success">{message}</div>}
      <form className="form" onSubmit={signUpAndClaim}>
        <label>이메일 (로그인 아이디)
          <input value={email} onChange={(event) => setEmail(event.target.value)} type="email" placeholder="name@company.com" autoComplete="username" readOnly={!!invite?.email} required />
        </label>
        <label>비밀번호
          <input value={password} onChange={(event) => setPassword(event.target.value)} type="password" placeholder="8자리 이상" minLength="8" autoComplete="new-password" required />
        </label>
        <label>이름
          <input value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="홍길동" autoComplete="name" />
        </label>
        <label>휴대폰 번호
          <input value={phone} onChange={(event) => setPhone(event.target.value)} type="tel" inputMode="tel" placeholder="010-1234-5678" autoComplete="tel" required />
        </label>
        <p className="panel-note invite-phone-note">비밀번호를 잊었을 때 이 번호로 인증번호를 보내 드려요.</p>
        {invite?.role === 'company_admin' && <p className="panel-note invite-existing-note">이미 밥대리 회사관리자 계정이 있는 이메일이면 <strong>그 계정의 비밀번호</strong>를 입력해 주세요. 새 계정을 만들지 않고 이 업체가 같은 계정에 추가됩니다.</p>}
        <button className="primary" disabled={busy || missingEnv.length > 0 || !invite}>가입하기</button>
      </form>
      <LegalLinks consent />
    </section>
  </main>;
}

const krw = (value) => `₩${Number(value ?? 0).toLocaleString('ko-KR')}`;
const TAX_TYPE_META = {
  taxable: { label: '과세', tone: 'taxable' },
  tax_free: { label: '면세', tone: 'tax-free' },
  unclassified: { label: '미분류 · 결제 차단', tone: 'unclassified' },
};
const taxTypeMeta = (value) => TAX_TYPE_META[value] ?? TAX_TYPE_META.unclassified;
const dateKey = (value) => value ? new Date(value).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
const dayLabel = (key) => new Date(`${key}T00:00:00`).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' });
const todayInput = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });

async function fileToBase64(file) {
  if (!file.type.startsWith('image/')) throw new Error('이미지 파일만 선택해 주세요.');
  if (file.size > 5 * 1024 * 1024) throw new Error('이미지는 5MB 이하여야 해요.');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
    reader.onerror = () => reject(new Error('이미지를 읽지 못했어요.'));
    reader.readAsDataURL(file);
  });
}

function validateCropSource(file) {
  const extension = file.name.split('.').pop()?.toLowerCase();
  if (!['jpg', 'jpeg', 'png', 'webp'].includes(extension) || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('JPG, JPEG, PNG, WEBP 이미지만 선택해 주세요.');
  }
  if (file.size > 20 * 1024 * 1024) throw new Error('원본 이미지는 20MB 이하여야 해요.');
}

function cropToWebp(sourceUrl, area, filename) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 800;
      canvas.height = 800;
      const context = canvas.getContext('2d');
      if (!context) { reject(new Error('이미지 크롭을 처리하지 못했어요.')); return; }
      context.drawImage(image, area.x, area.y, area.width, area.height, 0, 0, 800, 800);
      canvas.toBlob((blob) => {
        if (!blob) { reject(new Error('WebP 이미지로 변환하지 못했어요.')); return; }
        resolve(new File([blob], `${filename.replace(/\.[^.]+$/, '') || 'product'}-800.webp`, { type: 'image/webp' }));
      }, 'image/webp', 0.92);
    };
    image.onerror = () => reject(new Error('선택한 이미지를 불러오지 못했어요.'));
    image.src = sourceUrl;
  });
}

function ImageCropModal({ request, onCancel, onApply }) {
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [area, setArea] = useState(null);
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    setCrop({ x: 0, y: 0 }); setZoom(1); setArea(null); setApplying(false);
  }, [request?.sourceUrl]);
  useEffect(() => {
    if (!request) return undefined;
    const closeOnEscape = (event) => { if (event.key === 'Escape' && !applying) onCancel(); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [request, applying, onCancel]);

  if (!request) return null;
  async function apply() {
    if (!area) return;
    setApplying(true);
    try { onApply(await cropToWebp(request.sourceUrl, area, request.filename)); }
    catch (cropError) { setApplying(false); request.onError(cropError.message); }
  }
  return <div className="modal-backdrop crop-backdrop" onClick={() => !applying && onCancel()}>
    <section className="image-crop-modal" role="dialog" aria-modal="true" aria-labelledby="crop-title" onClick={(event) => event.stopPropagation()}>
      <header className="crop-header"><div><h2 id="crop-title">상품 이미지 자르기</h2><p>정사각형 안에 보일 영역을 맞춰 주세요.</p></div><button type="button" className="ghost icon-button" onClick={onCancel} disabled={applying} aria-label="닫기"><X size={20}/></button></header>
      <div className="crop-stage"><Cropper image={request.sourceUrl} crop={crop} zoom={zoom} aspect={1} minZoom={1} maxZoom={3} cropShape="rect" showGrid onCropChange={setCrop} onZoomChange={setZoom} onCropComplete={(_, pixels) => setArea(pixels)} /></div>
      <div className="crop-controls"><label>확대·축소<input type="range" min="1" max="3" step="0.01" value={zoom} onChange={(event) => setZoom(Number(event.target.value))}/></label><p>드래그·핀치·마우스 휠로 위치와 확대만 조정할 수 있어요. 최종 파일은 800×800 WebP로 저장됩니다.</p></div>
      <footer className="crop-footer"><button type="button" className="ghost" onClick={onCancel} disabled={applying}>취소</button><button type="button" className="primary" onClick={apply} disabled={!area || applying}>{applying ? '적용 중...' : '적용'}</button></footer>
    </section>
  </div>;
}

function buildTransactionRows(rawItems, range, q) {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const from = new Date(`${range.from || todayInput()}T00:00:00`);
  const to = new Date(`${range.to || todayInput()}T23:59:59`);
  const query = q.trim().toLowerCase();
  const normalized = rawItems.map((tx, index) => {
    const rawAmount = Number(tx.amount ?? tx.product_price ?? 0);
    const cancelled = tx.status === 'cancelled' || tx.status === 'refund' || tx.kind === 'refund' || tx.kind === 'cancel';
    const amount = cancelled ? -Math.abs(rawAmount) : Math.abs(rawAmount);
    return {
      id: tx.id ?? `mock-${index}`,
      created_at: tx.created_at ?? new Date(y, m, Math.max(1, now.getDate() - index), 12, 10 + index).toISOString(),
      time: tx.created_at ? new Date(tx.created_at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }) : '12:00',
      employee_name: tx.employee_name ?? tx.user_name ?? tx.display_name ?? '직원',
      employee_no: tx.employee_no ?? tx.user_id?.slice(0, 8) ?? '-',
      department: tx.department ?? '-',
      menu: tx.product_name ?? tx.meal_window ?? '구내식당 식권',
      pay_type: tx.pay_type === 'subsidized' ? '보조금' : tx.pay_type === 'voucher' ? '식권' : tx.pay_type === 'direct' ? '키움페이결제' : '장부',
      amount,
      company_subsidy_amount: tx.company_subsidy_amount,
      restaurant_subsidy_amount: tx.restaurant_subsidy_amount,
      employee_paid_amount: tx.employee_paid_amount,
      status: cancelled ? 'refund' : 'paid',
      tx_code: tx.tx_code ?? '-',
    };
  }).filter((tx) => {
    const created = new Date(tx.created_at);
    const matchesDate = created >= from && created <= to;
    const matchesQuery = !query || `${tx.employee_name} ${tx.employee_no}`.toLowerCase().includes(query);
    return matchesDate && matchesQuery;
  });
  return normalized;
}

function VendorTransactionModal({ txModal, token, onClose }) {
  const dialogRef = useRef(null);
  const returnFocusRef = useRef(document.activeElement);
  const [activeTab, setActiveTab] = useState('transactions');
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [range, setRange] = useState({ from: todayInput().slice(0, 8) + '01', to: todayInput() });
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState({});
  const [apiError, setApiError] = useState('');
  const [serverSummary, setServerSummary] = useState(null);
  const [serverDays, setServerDays] = useState(null);
  const [settlements, setSettlements] = useState([]);

  useEffect(() => {
    dialogRef.current?.focus();
    function onKeyDown(event) {
      if (event.key === 'Escape' && !exporting) onClose();
      if (event.key === 'Tab' && dialogRef.current) {
        const focusable = [...dialogRef.current.querySelectorAll('button, input, [href], [tabindex]:not([tabindex="-1"])')].filter((el) => !el.disabled);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      returnFocusRef.current?.focus?.();
    };
  }, [exporting, onClose]);

  useEffect(() => {
    if (!txModal.companyId) {
      setLoading(true);
      const timer = setTimeout(() => setLoading(false), 260);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [range, query, activeTab, txModal.companyId]);

  function rangeParams() {
    return { from: range.from, to: range.to };
  }

  const invalidRange = !range.from || !range.to || range.from > range.to;

  useEffect(() => {
    if (!txModal.companyId || invalidRange) {
      if (invalidRange) setApiError('시작일은 종료일보다 늦을 수 없어요.');
      return;
    }
    let cancelled = false;
    async function loadVendorDetail() {
      setLoading(true);
      setApiError('');
      const { from, to } = rangeParams();
      const params = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
      try {
        const [summaryData, txData, settlementData] = await Promise.all([
          apiFetch(`/admin/merchant/companies/${txModal.companyId}/summary?${params}`, token),
          apiFetch(`/admin/merchant/companies/${txModal.companyId}/transactions?${params}&q=${encodeURIComponent(query)}`, token),
          apiFetch(`/admin/merchant/companies/${txModal.companyId}/settlements?${params}`, token),
        ]);
        if (cancelled) return;
        setServerSummary(summaryData);
        setServerDays(txData.days ?? []);
        setSettlements(settlementData.items ?? []);
      } catch (detailError) {
        if (!cancelled) {
          setApiError(detailError.message);
          setServerSummary(null);
          setServerDays(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    loadVendorDetail();
    return () => { cancelled = true; };
  }, [txModal.companyId, range, query, token]);

  const serverRows = useMemo(() => serverDays ? serverDays.flatMap((day) => (day.items ?? []).map((item) => ({
    ...item,
    time: item.created_at ? new Date(item.created_at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }) : item.time,
    menu: item.menu ?? item.product_name ?? item.meal_window ?? '식대 사용',
    pay_type: item.pay_type === 'subsidized' ? '보조금' : item.pay_type === 'voucher' ? '식권' : item.pay_type === 'direct' ? '키움페이결제' : (item.pay_type ?? '장부'),
  }))) : null, [serverDays]);

  const rows = useMemo(() => serverRows ?? buildTransactionRows(txModal.txItems, range, query), [serverRows, txModal.txItems, range, query]);
  const summary = useMemo(() => {
    if (serverSummary) {
      return {
        total: serverSummary.total_amount ?? 0,
        count: serverSummary.total_count ?? 0,
        cancelCount: serverSummary.cancel_count ?? 0,
        unsettled: serverSummary.unsettled_amount ?? 0,
        selectedPeriod: `${serverSummary.period?.from ?? range.from} ~ ${serverSummary.period?.to ?? range.to}`,
      };
    }
    const total = rows.reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
    const cancelCount = rows.filter((row) => row.status === 'refund').length;
    return { total, count: rows.length, cancelCount, unsettled: Math.max(0, total), selectedPeriod: `${range.from} ~ ${range.to}` };
  }, [rows, serverSummary]);
  const unpaid = settlements.filter((item) => item.status !== '입금완료');
  const unpaidAmount = unpaid.reduce((sum, item) => sum + Number(item.amount ?? 0), 0);
  const contract = serverSummary?.contract ?? txModal.contract ?? null;
  const restaurantContribution = rows.reduce((sum, row) => {
    const value = Number(row.restaurant_subsidy_amount ?? 0);
    return sum + (row.status === 'refund' ? -Math.abs(value) : Math.abs(value));
  }, 0);
  const groups = useMemo(() => {
    const byDay = new Map();
    rows.forEach((row) => {
      const key = dateKey(row.created_at);
      if (!byDay.has(key)) byDay.set(key, []);
      byDay.get(key).push(row);
    });
    return [...byDay.entries()].map(([key, items]) => ({ key, items, subtotal: items.reduce((sum, item) => sum + Number(item.amount ?? 0), 0) })).sort((a, b) => b.key.localeCompare(a.key));
  }, [rows]);

  async function download(format) {
    setExporting(true);
    const { from } = rangeParams();
    const ym = from.slice(0, 7).replace('-', '');
    const fileName = `${txModal.companyName}_${format === 'xlsx' ? '거래내역' : '청구서'}_${ym}.${format}`;
    try {
      if (txModal.companyId) {
        const { from, to } = rangeParams();
        const response = await fetch(`${apiBaseUrl}/admin/merchant/companies/${txModal.companyId}/export?format=${format}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, {
          headers: { Authorization: `Bearer ${token}`, ...actingHeaders() },
        });
        if (!response.ok) throw new Error(`다운로드 API 오류 (${response.status})`);
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = fileName; a.click();
        URL.revokeObjectURL(url);
        return;
      }
      const lines = [
        `${txModal.companyName} ${format === 'xlsx' ? '거래내역' : '청구서'}`,
        `총액,${summary.total},건수,${summary.count},미정산,${summary.unsettled}`,
        '날짜,시간,부서,팀,이름,사번,메뉴/내역,금액',
        ...rows.map((row) => `${String(row.created_at ?? '').slice(0, 10)},${row.time},${departmentParts(row.department).departmentName || '-'},${departmentParts(row.department).teamName || '-'},${row.employee_name},${row.employee_no},${row.menu},${row.amount}`),
      ];
      const blob = new Blob([lines.join('\n')], { type: format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = fileName; a.click();
      URL.revokeObjectURL(url);
    } catch (downloadError) {
      setApiError(downloadError.message);
    } finally {
      setTimeout(() => setExporting(false), 300);
    }
  }

  async function createSettlement() {
    if (!txModal.companyId || invalidRange) return;
    setExporting(true);
    setApiError('');
    try {
      await apiFetch(`/admin/merchant/companies/${txModal.companyId}/settlements`, token, {
        method: 'POST',
        body: JSON.stringify({ period_from: range.from, period_to: range.to }),
      });
      const params = `from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`;
      const data = await apiFetch(`/admin/merchant/companies/${txModal.companyId}/settlements?${params}`, token);
      setSettlements(data.items ?? []);
      setActiveTab('settlements');
    } catch (settlementError) {
      setApiError(settlementError.message);
    } finally {
      setExporting(false);
    }
  }

  async function confirmPayment(item) {
    const paidAt = window.prompt('입금일을 입력해 주세요', todayInput());
    if (!paidAt) return;
    try {
      if (txModal.companyId && item.id) {
        await apiFetch(`/admin/merchant/companies/${txModal.companyId}/settlements/${item.id}/confirm-payment`, token, {
          method: 'POST',
          body: JSON.stringify({ paid_at: paidAt }),
        });
      }
      setSettlements((list) => list.map((row) => row.id === item.id ? { ...row, status: '입금완료', paid_at: paidAt } : row));
      setServerSummary((prev) => prev ? { ...prev, unsettled_amount: Math.max(0, Number(prev.unsettled_amount ?? 0) - Number(item.amount ?? 0)) } : prev);
    } catch (paymentError) {
      setApiError(paymentError.message);
    }
  }

  return <div className="vendor-modal-backdrop" onClick={() => !exporting && onClose()}>
    <section className="vendor-modal" role="dialog" aria-modal="true" aria-labelledby="vendor-modal-title" tabIndex={-1} ref={dialogRef} onClick={(event) => event.stopPropagation()}>
      <header className="vendor-modal-header">
        <div className="vendor-title-row">
          <div>
            <h2 id="vendor-modal-title">🏢 {txModal.companyName}</h2>
            {contract && <span className="contract-badge">계약: {contract.cycle_label ?? contract.cycle}{contract.unit_price != null ? ` · 단가 ${Number(contract.unit_price).toLocaleString('ko-KR')}원` : ''}{contract.subsidy_enabled ? ' · 보조금 계약' : ''}</span>}
          </div>
          <button className="ghost icon-button" onClick={onClose} disabled={exporting} aria-label="닫기"><X size={20}/></button>
        </div>
        {unpaidAmount > 0 && <button className="overdue-badge" onClick={() => setActiveTab('settlements')}><AlertTriangle size={16}/> 미수금 {krw(unpaidAmount)} (지난 정산 미입금)</button>}
        <nav className="vendor-tabs" aria-label="업체 거래 모달 탭">
          <button className={activeTab === 'transactions' ? 'active' : ''} onClick={() => setActiveTab('transactions')}>거래내역</button>
          <button className={activeTab === 'settlements' ? 'active' : ''} onClick={() => setActiveTab('settlements')}>정산이력</button>
        </nav>
      </header>

      {activeTab === 'transactions' ? <>
        <div className="vendor-filterbar">
          <div className="date-range"><input aria-label="시작일" type="date" value={range.from} onChange={(e) => setRange((prev) => ({ ...prev, from: e.target.value }))}/><span>~</span><input aria-label="종료일" type="date" value={range.to} onChange={(e) => setRange((prev) => ({ ...prev, to: e.target.value }))}/></div>
          <label className="tx-search"><Search size={16}/><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="부서/이름/사번 검색" /></label>
          {invalidRange && <div className="alert error">시작일은 종료일보다 늦을 수 없어요.</div>}
        </div>
        <div className="vendor-modal-body">
          {apiError && <div className="alert error">상세 API 확인 필요: {apiError}</div>}
          {loading ? <TransactionSkeleton /> : <>
            <section className="vendor-summary-grid">
              <article><span>총 이용금액</span><strong>{krw(summary.total)}</strong></article>
              <article><span>총 이용건수</span><strong>{summary.count}건 {summary.cancelCount ? `(취소 ${summary.cancelCount})` : ''}</strong></article>
              <article className="main-amount"><span>미정산 잔액</span><strong>{krw(summary.unsettled)}</strong></article>
              <article><span>선택 정산 기간</span><strong><CalendarDays size={18}/>{summary.selectedPeriod}</strong></article>
            </section>
            {restaurantContribution !== 0 && <div className="restaurant-contribution"><span>선택 기간 식당 부담금 (정산 제외)</span><strong>{krw(restaurantContribution)}</strong></div>}
            {rows.length === 0 ? <p className="vendor-empty">📒 선택한 기간에 거래가 없습니다</p> : <div className="table-wrap"><table><thead><tr><th>날짜</th><th>시간</th><th>부서</th><th>이름</th><th>사번</th><th>메뉴/내역</th><th>구분</th><th>회사 청구액</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id} className={row.status === 'refund' ? 'refund-row' : ''}><td>{String(row.created_at ?? '').slice(0, 10)}</td><td>{row.time}</td><td>{departmentParts(row.department).departmentName || '-'}</td><td>{departmentParts(row.department).teamName || '-'}</td><td>{row.employee_name}</td><td>{row.employee_no}</td><td>{row.menu} {row.status === 'refund' && <span className="refund-tag">환불</span>}</td><td><span className={`pay-type-badge ${row.pay_type === '보조금' ? 'subsidized' : ''}`}>{row.pay_type}</span></td><td className="money">{krw(row.amount)}{row.pay_type === '보조금' && <small className="subsidy-breakdown">총 {krw(Number(row.employee_paid_amount ?? 0) + Number(row.company_subsidy_amount ?? 0) + Number(row.restaurant_subsidy_amount ?? 0))} · 직원 {krw(row.employee_paid_amount ?? 0)} · 식당 {krw(row.restaurant_subsidy_amount ?? 0)}</small>}</td></tr>)}</tbody></table></div>}
          </>}
        </div>
        <footer className="vendor-modal-footer"><button className="primary export-button" onClick={createSettlement} disabled={exporting || invalidRange}>선택 기간 정산 생성</button><button className="primary export-button" onClick={() => download('xlsx')} disabled={exporting || invalidRange}><Download size={17}/> 엑셀 다운로드</button><button className="primary export-button" onClick={() => download('pdf')} disabled={exporting || invalidRange}><FileText size={17}/> PDF 청구서</button><button className="ghost" onClick={onClose} disabled={exporting}>닫기</button></footer>
      </> : <div className="vendor-modal-body settlement-tab">
        {apiError && <div className="alert error">상세 API 확인 필요: {apiError}</div>}
        {unpaidAmount > 0 && <div className="unpaid-banner">총 미수금 {krw(unpaidAmount)} — {unpaid.length}회차 미입금</div>}
        <div className="table-wrap"><table><thead><tr><th>정산 기간</th><th>청구액</th><th>상태</th><th>입금일</th><th>액션</th></tr></thead><tbody>{settlements.map((item) => <tr key={item.id} className={item.status === '연체' ? 'overdue-row' : ''}><td>{item.period_from} ~ {item.period_to.slice(5)}</td><td className="money">{krw(item.amount)}</td><td><span className={`settlement-status ${item.status}`}>{item.status}</span></td><td>{item.paid_at || '-'}</td><td className="row-actions">{item.status !== '입금완료' && <button className="ghost" onClick={() => confirmPayment(item)}>입금확인</button>}<button className="ghost" onClick={() => download('pdf')}>청구서 다시받기</button></td></tr>)}</tbody></table></div>
      </div>}
    </section>
  </div>;
}

function TransactionSkeleton() {
  return <div className="vendor-skeleton"><div className="vendor-summary-grid">{[0, 1, 2, 3].map((n) => <article key={n} className="skeleton-card" />)}</div><div className="skeleton-lines">{[0, 1, 2, 3, 4, 5].map((n) => <span key={n}/>)}</div></div>;
}

function VoucherProductsPanel({ items, migrationRequired, token, busy, cropImage, uploadImage, deleteImage, onChanged, setBusy, setError, setMessage }) {
  const blank = { name: '', voucher_count: '0', bonus_count: '0', unit_price: '', discount_rate: '0', discount_amount_per_voucher: '0', status: 'active', display_order: '0', kiwoom_pay_method: 'TOTAL', image_url: '', is_event: false, event_start_at: '', event_end_at: '' };
  const [form, setForm] = useState(blank);
  const [editingId, setEditingId] = useState(null);
  const [pendingImage, setPendingImage] = useState(null);
  const [pendingPreview, setPendingPreview] = useState('');
  const count = Number(form.voucher_count || 0);
  const bonus = Number(form.bonus_count || 0);
  const discount = Number(form.discount_rate || 0);
  const fixedDiscount = Number(form.discount_amount_per_voucher || 0);
  const discountedUnitPrice = Number(form.unit_price || 0) * (100 - discount) / 100 - fixedDiscount;
  const salePrice = Math.round(discountedUnitPrice * count * 100) / 100;

  function dateTimeInput(value) {
    if (!value) return '';
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return '';
    return new Date(parsed.getTime() - parsed.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }
  function displayEventPeriod(item) {
    if (!item.is_event) return '';
    const start = new Date(item.event_start_at).toLocaleString('ko-KR');
    const end = new Date(item.event_end_at).toLocaleString('ko-KR');
    return `${start} ~ ${end}`;
  }
  function resetPendingImage() {
    if (pendingPreview) URL.revokeObjectURL(pendingPreview);
    setPendingImage(null); setPendingPreview('');
  }
  function edit(item) {
    resetPendingImage();
    setEditingId(item.id);
    setForm({
      ...blank,
      ...Object.fromEntries(Object.entries(item).filter(([key]) => !['is_event', 'event_start_at', 'event_end_at'].includes(key)).map(([key, value]) => [key, value == null ? '' : String(value)])),
      is_event: !!item.is_event,
      event_start_at: dateTimeInput(item.event_start_at),
      event_end_at: dateTimeInput(item.event_end_at),
    });
  }
  async function chooseImage(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const cropped = await cropImage(file);
    if (!cropped) return;
    resetPendingImage();
    setPendingImage(cropped);
    setPendingPreview(URL.createObjectURL(cropped));
  }
  async function save(event) {
    event.preventDefault();
    if (discount > 0 && fixedDiscount > 0) { setError('할인율과 장당 할인금액은 한 가지만 적용해 주세요.'); return; }
    if (discountedUnitPrice <= 0) { setError('할인 후 장당 금액은 0원보다 커야 해요.'); return; }
    if (bonus > 0 && (discount > 0 || fixedDiscount > 0) && !window.confirm('보너스와 할인을 동시에 적용하시겠어요?')) return;
    if (form.is_event && (!form.event_start_at || !form.event_end_at)) { setError('이벤트 시작일시와 종료일시를 모두 입력해 주세요.'); return; }
    if (form.is_event && new Date(form.event_end_at) <= new Date(form.event_start_at)) { setError('이벤트 종료일시는 시작일시보다 늦어야 해요.'); return; }
    let uploadedImageUrl = '';
    let persisted = false;
    setBusy(true); setError('');
    try {
      if (pendingImage) uploadedImageUrl = await uploadImage(pendingImage);
      const body = {
        name: form.name.trim(), voucher_count: count, bonus_count: bonus,
        unit_price: Number(form.unit_price), discount_rate: discount,
        discount_amount_per_voucher: fixedDiscount, status: form.status, tax_type: 'taxable',
        display_order: Number(form.display_order || 0), image_url: uploadedImageUrl || form.image_url || null,
        ...(!migrationRequired ? {
          kiwoom_pay_method: form.kiwoom_pay_method,
          is_event: !!form.is_event,
          event_start_at: form.is_event ? new Date(form.event_start_at).toISOString() : null,
          event_end_at: form.is_event ? new Date(form.event_end_at).toISOString() : null,
        } : {}),
      };
      await apiFetch(`/admin/voucher-products${editingId ? `/${editingId}` : ''}`, token, { method: editingId ? 'PATCH' : 'POST', body: JSON.stringify(body) });
      persisted = true;
      setMessage(editingId ? '식권 패키지를 수정했어요.' : '식권 패키지를 등록했어요.');
      setEditingId(null); setForm(blank); resetPendingImage(); await onChanged();
    } catch (saveError) {
      if (uploadedImageUrl && !persisted) await deleteImage(uploadedImageUrl);
      setError(saveError.message);
    } finally { setBusy(false); }
  }
  async function toggle(item) {
    setBusy(true); setError('');
    try {
      const nextStatus = item.status === 'active' ? 'sold_out' : 'active';
      await apiFetch(`/admin/voucher-products/${item.id}`, token, { method: 'PATCH', body: JSON.stringify({ status: nextStatus }) });
      setMessage(nextStatus === 'sold_out' ? '상품을 일시품절로 변경했어요.' : '상품 판매를 재개했어요.'); await onChanged();
    } catch (toggleError) { setError(toggleError.message); } finally { setBusy(false); }
  }
  async function remove(item) {
    if (!window.confirm(`'${item.name}' 상품을 삭제하시겠어요? 기존 주문 이력은 보존됩니다.`)) return;
    setBusy(true); setError('');
    try {
      await apiFetch(`/admin/voucher-products/${item.id}`, token, { method: 'DELETE' });
      if (editingId === item.id) { setEditingId(null); setForm(blank); resetPendingImage(); }
      setMessage('판매 상품을 삭제했어요.'); await onChanged();
    } catch (deleteError) { setError(deleteError.message); } finally { setBusy(false); }
  }
  return <section className="panel voucher-panel">
    <div className="panel-title"><div><p className="panel-note titleless-guidance">등록 상품의 판매 상태를 바로 전환하고, 더 이상 쓰지 않는 상품은 삭제할 수 있어요.</p></div><span className="badge">{items.length}개</span></div>
    {migrationRequired && <div className="alert error">상품 DB 마이그레이션이 아직 적용되지 않았어요. 0020·0030·0055 적용 후 할인금액·판매상태·삭제를 사용할 수 있어요.</div>}
    <form className="voucher-form" onSubmit={save}>
      <input value={form.name} onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))} placeholder="패키지명" required />
      <label>기본 장수<input type="number" min="1" max="1000" value={form.voucher_count} onChange={(e) => setForm((p) => ({ ...p, voucher_count: e.target.value }))} required /></label>
      <div className="quick-buttons">{[1, 5, 10].map((n) => <button type="button" className="ghost" key={n} onClick={() => setForm((p) => ({ ...p, voucher_count: String(Math.min(1000, Math.max(0, Number(p.voucher_count) || 0) + n)) }))}>+{n}장</button>)}</div>
      <label>보너스 장수<input type="number" min="0" max="1000" value={form.bonus_count} onChange={(e) => setForm((p) => ({ ...p, bonus_count: e.target.value }))} /></label>
      <label>장당 정가<input type="number" min="1" step="0.01" value={form.unit_price} onChange={(e) => setForm((p) => ({ ...p, unit_price: e.target.value }))} required /></label>
      <label>할인율(%)<input type="number" min="0" max="99.99" step="0.01" value={form.discount_rate} onChange={(e) => setForm((p) => ({ ...p, discount_rate: e.target.value, ...(Number(e.target.value) > 0 ? { discount_amount_per_voucher: '0' } : {}) }))} /></label>
      <label>장당 할인금액<input type="number" min="0" step="1" value={form.discount_amount_per_voucher} onChange={(e) => setForm((p) => ({ ...p, discount_amount_per_voucher: e.target.value, ...(Number(e.target.value) > 0 ? { discount_rate: '0' } : {}) }))} disabled={migrationRequired} /></label>
      <label>결제 방식<select value={form.kiwoom_pay_method} onChange={(e) => setForm((p) => ({ ...p, kiwoom_pay_method: e.target.value }))} disabled={migrationRequired}><option value="TOTAL">통합결제창</option><option value="BANK">계좌이체 전용</option></select></label>
      <label>노출순서<input type="number" value={form.display_order} onChange={(e) => setForm((p) => ({ ...p, display_order: e.target.value }))} /></label>
      <label className="event-toggle"><input type="checkbox" checked={form.is_event} onChange={(e) => setForm((p) => ({ ...p, is_event: e.target.checked }))} disabled={migrationRequired}/> 🎉 이벤트 상품으로 등록</label>
      {form.is_event && <>
        <label>이벤트 시작일시<input type="datetime-local" value={form.event_start_at} onChange={(e) => setForm((p) => ({ ...p, event_start_at: e.target.value }))} required /></label>
        <label>이벤트 종료일시<input type="datetime-local" min={form.event_start_at} value={form.event_end_at} onChange={(e) => setForm((p) => ({ ...p, event_end_at: e.target.value }))} required /></label>
      </>}
      <label className="image-picker compact">패키지 이미지<input type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" onChange={chooseImage} disabled={busy}/></label>
      <div className="voucher-preview">미리보기 <strong>{count + bonus}장 · {krw(Math.max(0, salePrice))}</strong><span>유료 1장당 {krw(Math.max(0, discountedUnitPrice))}</span>{form.is_event && <span>🎉 노출 기간: {form.event_start_at || '시작일시'} ~ {form.event_end_at || '종료일시'} · 종료 후 자동 숨김</span>}{(pendingPreview || form.image_url) && <img src={pendingPreview || form.image_url} alt="식권 패키지 미리보기"/>}</div>
      {bonus > 0 && (discount > 0 || fixedDiscount > 0) && <div className="alert warning">보너스와 할인이 동시에 적용됩니다. 판매가와 총 장수를 다시 확인하세요.</div>}
      <div className="row-actions"><button className="primary" disabled={busy || migrationRequired}>{editingId ? '수정 저장' : '상품 등록'}</button>{editingId && <button type="button" className="ghost" onClick={() => { setEditingId(null); setForm(blank); resetPendingImage(); }}>취소</button>}</div>
    </form>
    <div className="product-list">{items.map((item) => <article className={item.status === 'active' ? 'product-item' : 'product-item off'} key={item.id}>{item.image_url ? <img className="product-image-preview" src={item.image_url} alt=""/> : <div className="product-image-placeholder">이미지 없음</div>}<div className="product-copy"><strong>{item.name}</strong><span>{item.voucher_count}장{Number(item.bonus_count) > 0 ? ` + ${item.bonus_count}장` : ''} · 판매가 {krw(item.sale_price)} · 순서 {item.display_order}</span><span>{Number(item.discount_amount_per_voucher) > 0 ? `장당 ${krw(item.discount_amount_per_voucher)} 할인` : Number(item.discount_rate) > 0 ? `${item.discount_rate}% 할인` : '할인 없음'}</span><span className="badge">{item.kiwoom_pay_method === 'BANK' ? '계좌이체 전용' : '통합결제창'}</span><span className={`exposure-status ${item.exposure_status}`}>{item.exposure_label}</span>{item.is_event && <span className="event-period">{displayEventPeriod(item)}</span>}</div><div className="row-actions product-admin-actions"><button className="ghost" onClick={() => edit(item)}>수정</button><button type="button" role="switch" aria-checked={item.status === 'active'} className={`status-switch ${item.status === 'active' ? 'on' : ''}`} onClick={() => toggle(item)} disabled={busy || migrationRequired}><span aria-hidden="true"/>{item.status === 'active' ? '판매중' : '일시품절'}</button><button type="button" className="ghost delete-button" onClick={() => remove(item)} disabled={busy || migrationRequired}>삭제</button></div></article>)}</div>
  </section>;
}

function NotificationPanel({ token, history, migrationRequired, onSent, setMessage }) {
  const [form, setForm] = useState({ target_type: 'all', title: '', body: '' });
  const [audience, setAudience] = useState(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const submitLock = useRef(false);
  const idempotencyKey = useRef(null);
  const confirmationResolver = useRef(null);
  const [confirmation, setConfirmation] = useState(null);

  function requestConfirmation(audienceInfo) {
    setConfirmation(audienceInfo);
    return new Promise((resolve) => { confirmationResolver.current = resolve; });
  }

  function closeConfirmation(confirmed) {
    const resolve = confirmationResolver.current;
    confirmationResolver.current = null;
    setConfirmation(null);
    resolve?.(confirmed);
  }

  function updateForm(field, value) {
    idempotencyKey.current = null;
    setForm((current) => ({ ...current, [field]: value }));
  }

  async function loadAudience(targetType = form.target_type) {
    if (migrationRequired) return null;
    try {
      const data = await apiFetch(`/admin/notifications/audience?target_type=${targetType}`, token);
      setAudience(data); setError(''); return data;
    } catch (audienceError) { setAudience(null); setError(audienceError.message); return null; }
  }

  useEffect(() => { loadAudience(form.target_type); }, [form.target_type, migrationRequired]);

  async function send(event) {
    event.preventDefault();
    if (submitLock.current) return;
    const title = form.title.trim();
    const body = form.body.trim();
    if (!title || !body) { setError('공지 제목과 내용을 입력해 주세요.'); return; }
    submitLock.current = true;
    setSending(true); setError('');
    try {
      const latestAudience = await loadAudience();
      if (!latestAudience) return;
      if (!latestAudience.target_count) { setError('발송 대상이 없습니다. 앱에서 알림을 허용한 사용자가 있는지 확인해 주세요.'); return; }
      const confirmed = await requestConfirmation(latestAudience);
      if (!confirmed) return;
      idempotencyKey.current ??= crypto.randomUUID();
      const result = await apiFetch('/admin/notifications', token, {
        method: 'POST', body: JSON.stringify({
          title, body, target_type: form.target_type,
          idempotency_key: idempotencyKey.current,
          expected_target_count: latestAudience.target_count,
          expected_device_count: latestAudience.device_count,
        }),
      });
      idempotencyKey.current = null;
      setForm((current) => ({ ...current, title: '', body: '' }));
      setPreviewOpen(false);
      await onSent();
      setMessage(`${result.target_count}명에게 발송을 시도해 ${result.success_count}명에게 FCM이 접수됐어요.`);
    } catch (sendError) { setError(sendError.message); }
    finally { submitLock.current = false; setSending(false); }
  }

  return <section className="panel notification-panel merchant-regular-weight">
    <div className="panel-title"><div><p className="panel-note titleless-guidance">장부직원과 일반사용자 앱으로 공지·이벤트 알림을 수동 발송합니다.</p></div><button type="button" className="ghost notification-history-button" onClick={() => setHistoryOpen(true)}><CalendarDays size={18}/> 발송 이력</button></div>
    {migrationRequired && <div className="alert error">0022_push_notifications.sql 적용 후 공지 발송을 사용할 수 있어요.</div>}
    {error && <div className="alert error">{error}</div>}
    <form className="notification-form" onSubmit={send}>
      <fieldset disabled={sending || migrationRequired}>
        <legend>발송 대상</legend>
        <label><input type="radio" name="notification-target" value="all" checked={form.target_type === 'all'} onChange={(event) => updateForm('target_type', event.target.value)}/> 전체 사용자 <small>장부직원 + 일반사용자</small></label>
        <label><input type="radio" name="notification-target" value="voucher_only" checked={form.target_type === 'voucher_only'} onChange={(event) => updateForm('target_type', event.target.value)}/> 일반 사용자만 <small>개인 식권 구매자</small></label>
      </fieldset>
      <div className="notification-audience">{audience ? <><strong>발송 가능 {audience.target_count}명</strong><span>등록 기기 {audience.device_count}대 · 전체 조건 대상 {audience.eligible_count}명</span></> : <span>대상 인원을 확인하고 있어요.</span>}</div>
      <label>제목<input value={form.title} maxLength="120" onChange={(event) => updateForm('title', event.target.value)} placeholder="예: 임시 휴무 안내" disabled={sending || migrationRequired} required/></label>
      <label>내용<textarea value={form.body} maxLength="1000" rows="5" onChange={(event) => updateForm('body', event.target.value)} placeholder="앱 알림에 표시할 내용을 입력해 주세요." disabled={sending || migrationRequired} required/><small>{form.body.length}/1000</small></label>
      {previewOpen && <div className="notification-preview"><span>앱 알림 미리보기</span><strong>{form.title.trim() || '공지 제목'}</strong><p>{form.body.trim() || '공지 내용이 여기에 표시됩니다.'}</p></div>}
      <div className="row-actions"><button type="button" className="ghost" onClick={() => setPreviewOpen((open) => !open)} disabled={migrationRequired}>{previewOpen ? '미리보기 닫기' : '미리보기'}</button><button className="primary" disabled={sending || migrationRequired || !audience?.target_count}><Send size={17}/>{sending ? '발송 중...' : '발송하기'}</button></div>
    </form>
    {historyOpen && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setHistoryOpen(false); }}>
      <div className="modal-card notification-history-modal" role="dialog" aria-modal="true" aria-labelledby="notification-history-title">
        <button type="button" className="modal-close" aria-label="닫기" onClick={() => setHistoryOpen(false)}><X size={20}/></button>
        <div className="notification-history-heading">
          <div className="notification-history-icon"><CalendarDays size={24}/></div>
          <div><span className="eyebrow">공지 관리</span><h2 id="notification-history-title">발송 이력</h2><p>최근 공지의 대상과 FCM 접수 결과를 확인할 수 있어요.</p></div>
        </div>
        {(history?.length ?? 0) === 0 ? <p className="empty-state">아직 발송한 공지가 없어요.</p> : <div className="table-wrap notification-history-table"><table><thead><tr><th>날짜</th><th>대상</th><th>제목·내용</th><th>사용자 접수</th><th>기기 성공/실패</th></tr></thead><tbody>{history.map((item) => <tr key={item.id}><td>{new Date(item.sent_at).toLocaleString('ko-KR')}</td><td><span className="history-target-badge">{item.target_type === 'voucher_only' ? '일반사용자' : '전체'}</span></td><td><strong>{item.title}</strong><small>{item.body}</small></td><td>{item.success_count}/{item.target_count}명</td><td><strong className={item.failure_device_count ? 'history-partial' : 'history-success'}>{item.success_device_count}대</strong> / {item.failure_device_count}대</td></tr>)}</tbody></table></div>}
        <p className="panel-note">성공 수는 사용자가 알림을 열었는지가 아니라 FCM 서버가 접수한 기준입니다.</p>
        <div className="modal-actions"><button type="button" className="primary" onClick={() => setHistoryOpen(false)}>확인</button></div>
      </div>
    </div>}
    {confirmation && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeConfirmation(false); }}>
      <div className="modal-card notification-confirm-modal" role="dialog" aria-modal="true" aria-labelledby="notification-confirm-title">
        <button type="button" className="modal-close" aria-label="닫기" onClick={() => closeConfirmation(false)}><X size={20}/></button>
        <div className="notification-confirm-icon"><Send size={28}/></div>
        <div className="notification-confirm-copy">
          <span className="eyebrow">공지 발송 확인</span>
          <h2 id="notification-confirm-title">이 공지를 발송할까요?</h2>
          <p>발송이 시작되면 취소할 수 없어요. 대상과 내용을 마지막으로 확인해 주세요.</p>
        </div>
        <div className="notification-confirm-stats">
          <div><span>발송 대상</span><strong>{confirmation.target_count}명</strong></div>
          <div><span>등록 기기</span><strong>{confirmation.device_count}대</strong></div>
        </div>
        <div className="notification-confirm-preview">
          <span>{form.target_type === 'voucher_only' ? '일반 사용자' : '전체 사용자'}</span>
          <strong>{form.title.trim()}</strong>
          <p>{form.body.trim()}</p>
        </div>
        <div className="modal-actions">
          <button type="button" className="ghost" onClick={() => closeConfirmation(false)}>다시 확인</button>
          <button type="button" className="primary" onClick={() => closeConfirmation(true)}><Send size={17}/> 공지 발송</button>
        </div>
      </div>
    </div>}
  </section>;
}

// Add one employee by hand (same rules as one row of the bulk file).
const EMPTY_EMPLOYEE_INVITE = { name: '', phone: '', department: '', team: '', employee_no: '' };
function EmployeeAddModal({ token, onClose, onAdded }) {
  const [form, setForm] = useState(EMPTY_EMPLOYEE_INVITE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [added, setAdded] = useState([]);
  const nameRef = useRef(null);
  const digits = form.phone.replace(/[^0-9]/g, '');
  const problem = !form.name.trim() ? '이름을 입력해 주세요.' : !/^010\d{8}$/.test(digits) ? '전화번호를 확인해 주세요. (예: 010-1234-5678)' : '';
  useEffect(() => {
    nameRef.current?.focus();
    const onKey = (event) => { if (event.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy]);
  const field = (key) => ({ value: form[key], onChange: (event) => { setForm((current) => ({ ...current, [key]: event.target.value })); setError(''); } });
  async function save(keepOpen) {
    if (problem) { setError(problem); return; }
    setBusy(true); setError('');
    try {
      const body = { name: form.name.trim(), phone: digits, department: joinDepartment(form.department, form.team) || null, employee_no: form.employee_no.trim() || null };
      await apiFetch('/admin/employees/invites', token, { method: 'POST', body: JSON.stringify(body) });
      await onAdded(body.name, keepOpen);
      if (keepOpen) { setAdded((current) => [...current, body.name]); setForm(EMPTY_EMPLOYEE_INVITE); nameRef.current?.focus(); }
    } catch (saveError) { setError(saveError.message); } finally { setBusy(false); }
  }
  return <div className="modal-backdrop bulk-backdrop" onClick={() => !busy && onClose()}>
    <section className="employee-bulk-modal employee-add-modal" role="dialog" aria-modal="true" aria-labelledby="employee-add-title" onClick={(event) => event.stopPropagation()}>
      <header className="bulk-header"><div><h2 id="employee-add-title">직원 추가</h2><p>등록한 번호로 앱에 가입하면 초대코드 없이 바로 연결돼요.</p></div><button type="button" className="ghost icon-button" onClick={onClose} disabled={busy} aria-label="닫기"><X size={20}/></button></header>
      <form className="bulk-body employee-add-form" onSubmit={(event) => { event.preventDefault(); save(false); }}>
        <label>이름<input ref={nameRef} {...field('name')} maxLength={80} autoComplete="off" required /></label>
        <label>전화번호<input {...field('phone')} inputMode="tel" maxLength={20} placeholder="010-1234-5678" autoComplete="off" required /></label>
        <label>부서 <span className="muted">(선택)</span><input {...field('department')} maxLength={60} autoComplete="off" /></label>
        <label>팀 <span className="muted">(선택)</span><input {...field('team')} maxLength={50} autoComplete="off" /></label>
        <label>사번 <span className="muted">(선택 · 비우면 자동으로 정해져요)</span><input {...field('employee_no')} maxLength={40} autoComplete="off" /></label>
        {error && <p className="employee-add-error" role="alert">{error}</p>}
        {added.length > 0 && <p className="employee-add-done" role="status">{added.length}명 추가했어요: {added.join(', ')}</p>}
        <footer className="employee-add-actions">
          <button type="button" className="ghost" onClick={onClose} disabled={busy}>{added.length ? '닫기' : '취소'}</button>
          <button type="button" className="ghost" onClick={() => save(true)} disabled={busy}>저장하고 계속 추가</button>
          <button type="submit" className="primary" disabled={busy}>저장</button>
        </footer>
      </form>
    </section>
  </div>;
}

function EmployeeBulkModal({ token, onClose, onConfirmed }) {
  const inputRef = useRef(null);
  const [preview, setPreview] = useState(null);
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function downloadTemplate(withTeam = false) {
    setError('');
    try {
      const response = await fetch(`${apiBaseUrl}/admin/employees/template${withTeam ? '?layout=team' : ''}`, { headers: { Authorization: `Bearer ${token}`, ...actingHeaders() } });
      if (!response.ok) throw new Error('양식을 다운로드하지 못했어요.');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url; link.download = withTeam ? '직원_일괄등록_양식_부서팀.xlsx' : '직원_일괄등록_양식.xlsx'; link.click();
      URL.revokeObjectURL(url);
    } catch (downloadError) { setError(downloadError.message); }
  }

  async function parseFile(file) {
    if (!file) return;
    if (!/\.(xlsx|csv)$/i.test(file.name)) { setError('.xlsx 또는 .csv 파일만 선택해 주세요.'); return; }
    setBusy(true); setError(''); setPreview(null); setFileName(file.name);
    const formData = new FormData(); formData.append('file', file);
    try {
      setPreview(await apiFetch('/admin/employees/bulk-upload/parse', token, { method: 'POST', body: formData }));
    } catch (parseError) { setError(parseError.message); }
    finally { setBusy(false); }
  }

  function downloadErrors() {
    const safeCell = (value) => {
      const text = String(value ?? '');
      return /^[=+\-@]/.test(text) ? `'${text}` : text;
    };
    const escape = (value) => `"${safeCell(value).replaceAll('"', '""')}"`;
    const lines = ['행,부서,이름,사번,전화번호,오류', ...(preview?.errors ?? []).map((row) =>
      [row.row, row.department, row.name, row.employee_no, row.phone, row.reason].map(escape).join(','))];
    const url = URL.createObjectURL(new Blob(['\ufeff', lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = '직원_일괄등록_오류.csv'; link.click();
    URL.revokeObjectURL(url);
  }

  async function confirm() {
    if (!preview?.valid?.length) return;
    setBusy(true); setError('');
    try {
      const data = await apiFetch('/admin/employees/bulk-upload/confirm', token, {
        method: 'POST', body: JSON.stringify({ valid_rows: preview.valid }),
      });
      await onConfirmed(data.created_count);
    } catch (confirmError) { setError(confirmError.message); }
    finally { setBusy(false); }
  }

  return <div className="modal-backdrop bulk-backdrop" onClick={() => !busy && onClose()}>
    <section className={`employee-bulk-modal ${preview ? 'preview' : ''}`} role="dialog" aria-modal="true" aria-labelledby="bulk-title" onClick={(event) => event.stopPropagation()}>
      <header className="bulk-header"><div><h2 id="bulk-title">{preview ? '업로드 결과 확인' : '직원 일괄등록'}</h2>{fileName && <p>{fileName}</p>}</div><button className="ghost icon-button" onClick={onClose} disabled={busy} aria-label="닫기"><X size={20}/></button></header>
      {!preview ? <div className="bulk-body">
        <section className="bulk-step"><strong>Step 1. 양식 다운로드</strong><p>헤더 순서를 바꾸지 말고 최대 500명까지 작성해 주세요. 두 양식 중 회사에 맞는 것을 쓰면 됩니다. 팀을 적으면 직원 목록에 "부서 / 팀"으로 표시돼요.</p>
          <div className="bulk-template-choices">
            <div><button className="ghost" onClick={() => downloadTemplate(false)}><Download size={17}/> 기본 양식 다운로드</button><span>부서 · 이름 · 사번 · 전화번호</span></div>
            <div><button className="ghost" onClick={() => downloadTemplate(true)}><Download size={17}/> 부서·팀 양식 다운로드</button><span>부서 · 팀 · 이름 · 사번 · 전화번호</span></div>
          </div></section>
        <section className="bulk-step"><strong>Step 2. 작성한 파일 업로드</strong>
          <div className="bulk-dropzone" role="button" tabIndex={0} onClick={() => inputRef.current?.click()} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') inputRef.current?.click(); }} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); parseFile(event.dataTransfer.files?.[0]); }}>
            <FileSpreadsheet size={38}/><b>{busy ? '파일 확인 중...' : '파일을 드래그하거나 클릭해서 선택'}</b><span>.xlsx, .csv 지원 · 최대 500행</span>
            <input ref={inputRef} hidden type="file" accept=".xlsx,.csv" onChange={(event) => parseFile(event.target.files?.[0])}/>
          </div>
        </section>
      </div> : <div className="bulk-body preview-body">
        <div className="bulk-counts"><strong className="valid-count">✅ 정상 {preview.valid.length}건</strong><strong className="error-count">⚠️ 에러 {preview.errors.length}건</strong></div>
        <section><h3>정상 {preview.valid.length}건</h3>{preview.valid.length === 0 ? <p className="empty-state">등록 가능한 행이 없어요.</p> : <div className="table-wrap bulk-valid-table"><table><thead><tr><th>부서</th><th>팀</th><th>이름</th><th>사번</th><th>전화번호</th></tr></thead><tbody>{preview.valid.map((row) => <tr key={row.row}><td>{departmentParts(row.department).departmentName || '-'}</td><td>{departmentParts(row.department).teamName || '-'}</td><td>{row.name}</td><td>{row.employee_no}{row.auto_generated && <small> 자동</small>}</td><td>{row.phone}</td></tr>)}</tbody></table></div>}</section>
        {preview.errors.length > 0 && <section className="bulk-errors"><div className="bulk-error-title"><h3>에러 {preview.errors.length}건</h3><button className="ghost" onClick={downloadErrors}><Download size={16}/> 에러 목록 다운로드</button></div>{preview.errors.map((row) => <div className="bulk-error-row" key={`${row.row}-${row.reason}`}><strong>{row.row}행: {row.reason}</strong><span>{row.name || '이름 없음'} · {row.phone || '전화번호 없음'}</span></div>)}</section>}
      </div>}
      {error && <div className="alert error bulk-alert">{error}</div>}
      <footer className="bulk-footer">{preview ? <button className="ghost" onClick={() => { setPreview(null); setError(''); }} disabled={busy}>이전</button> : <button className="ghost" onClick={onClose} disabled={busy}>닫기</button>}<button className="primary" onClick={confirm} disabled={!preview?.valid?.length || busy}>{busy && preview ? '등록 중...' : `정상 ${preview?.valid?.length ?? 0}건만 등록 확정`}</button></footer>
    </section>
  </div>;
}

function CouponManagementPanel({ token, items, migrationRequired, loadError, busy, onChanged, setBusy, setError, setMessage }) {
  const blank = { name: '', discount_type: 'percent', discount_value: '', valid_from: '', valid_until: '', is_active: true };
  const [form, setForm] = useState(blank);
  const [editingId, setEditingId] = useState(null);
  function edit(item) {
    setEditingId(item.id);
    setForm({
      name: item.name ?? '', discount_type: item.discount_type ?? 'percent',
      discount_value: String(item.discount_value ?? ''), valid_from: item.valid_from ?? '',
      valid_until: item.valid_until ?? '', is_active: item.is_active !== false,
    });
  }
  function reset() { setEditingId(null); setForm(blank); }
  async function save(event) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      await apiFetch(`/admin/coupons${editingId ? `/${editingId}` : ''}`, token, {
        method: editingId ? 'PATCH' : 'POST',
        body: JSON.stringify({
          ...form,
          name: form.name.trim(),
          discount_value: Number(form.discount_value),
          valid_from: form.valid_from || null,
          valid_until: form.valid_until || null,
        }),
      });
      const successMessage = editingId ? '쿠폰을 수정했어요.' : '쿠폰을 등록했어요.';
      reset(); await onChanged();
      setMessage(successMessage);
    } catch (couponError) { setError(couponError.message); }
    finally { setBusy(false); }
  }
  async function toggle(item) {
    setBusy(true); setError('');
    try {
      await apiFetch(`/admin/coupons/${item.id}`, token, {
        method: 'PATCH', body: JSON.stringify({ is_active: !item.is_active }),
      });
      const successMessage = item.is_active ? '쿠폰 적용을 중지했어요.' : '쿠폰 적용을 시작했어요.';
      await onChanged();
      setMessage(successMessage);
    } catch (couponError) { setError(couponError.message); }
    finally { setBusy(false); }
  }
  async function remove(item) {
    if (!window.confirm(`'${item.name}' 쿠폰을 삭제하시겠어요?`)) return;
    setBusy(true); setError('');
    try {
      await apiFetch(`/admin/coupons/${item.id}`, token, { method: 'DELETE' });
      if (editingId === item.id) reset();
      await onChanged(); setMessage('쿠폰을 삭제했어요.');
    } catch (couponError) { setError(couponError.message); }
    finally { setBusy(false); }
  }
  return <section className="panel coupon-panel">
    <div className="panel-title"><div><p className="panel-note titleless-guidance">할인율 쿠폰과 정액 금액 쿠폰을 등록하고 적용 상태를 관리합니다.</p></div><span className="badge">{items.length}개</span></div>
    {migrationRequired && <div className="alert error">쿠폰 기능 업데이트가 적용 중이에요. API와 0055 마이그레이션 적용 후 사용할 수 있어요.</div>}
    {loadError && <div className="alert error">쿠폰 목록을 불러오지 못했어요. {loadError}</div>}
    <div className="coupon-type-cards" role="radiogroup" aria-label="쿠폰 종류">
      <button type="button" role="radio" aria-checked={form.discount_type === 'percent'} className={form.discount_type === 'percent' ? 'active' : ''} onClick={() => setForm((current) => ({ ...current, discount_type: 'percent', discount_value: '' }))}><strong>할인쿠폰</strong><span>결제금액의 일정 비율(%) 할인</span></button>
      <button type="button" role="radio" aria-checked={form.discount_type === 'fixed'} className={form.discount_type === 'fixed' ? 'active' : ''} onClick={() => setForm((current) => ({ ...current, discount_type: 'fixed', discount_value: '' }))}><strong>금액쿠폰</strong><span>정해진 금액(원) 할인</span></button>
    </div>
    <form className="coupon-form" onSubmit={save}>
      <label>쿠폰명<input value={form.name} maxLength="120" onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} placeholder={form.discount_type === 'percent' ? '예: 점심 10% 할인' : '예: 1,000원 할인'} required /></label>
      <label>{form.discount_type === 'percent' ? '할인율(%)' : '할인금액(원)'}<input type="number" min={form.discount_type === 'percent' ? '0.01' : '1'} max={form.discount_type === 'percent' ? '99.99' : undefined} step={form.discount_type === 'percent' ? '0.01' : '1'} value={form.discount_value} onChange={(event) => setForm((current) => ({ ...current, discount_value: event.target.value }))} required /></label>
      <label>시작일<input type="date" value={form.valid_from} onChange={(event) => setForm((current) => ({ ...current, valid_from: event.target.value }))} /></label>
      <label>종료일<input type="date" min={form.valid_from || undefined} value={form.valid_until} onChange={(event) => setForm((current) => ({ ...current, valid_until: event.target.value }))} /></label>
      <label className="checkbox"><input type="checkbox" checked={form.is_active} onChange={(event) => setForm((current) => ({ ...current, is_active: event.target.checked }))} /> 등록 즉시 적용</label>
      <div className="row-actions"><button className="primary" disabled={busy || migrationRequired}>{editingId ? '쿠폰 수정' : '쿠폰 등록'}</button>{editingId && <button type="button" className="ghost" onClick={reset}>취소</button>}</div>
    </form>
    <div className="product-list coupon-list">{items.map((item) => <article className={`product-item ${item.is_active ? '' : 'off'}`} key={item.id}><div className="coupon-icon" aria-hidden="true">{item.discount_type === 'percent' ? '%' : '₩'}</div><div className="product-copy"><strong>{item.name}</strong><span>{item.discount_type === 'percent' ? `${item.discount_value}% 할인` : `${krw(item.discount_value)} 할인`}</span><span>{item.valid_from || '즉시'} ~ {item.valid_until || '종료일 없음'}</span></div><div className="row-actions"><button className="ghost" onClick={() => edit(item)}>수정</button><button type="button" role="switch" aria-checked={!!item.is_active} className={`status-switch ${item.is_active ? 'on' : ''}`} onClick={() => toggle(item)} disabled={busy}><span aria-hidden="true"/>{item.is_active ? '적용중' : '중지'}</button><button className="ghost delete-button" onClick={() => remove(item)} disabled={busy}>삭제</button></div></article>)}</div>
  </section>;
}

const blankPartner = { name: '', site_url: '', logo_url: '', contact_name: '', contact_email: '', contact_phone: '', memo: '', status: 'active' };

function PartnerManagementScreen({ token }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [form, setForm] = useState(blankPartner);
  const load = async () => {
    setLoading(true); setError('');
    try { setItems(apiItems(await apiFetch('/admin/partners', token))); }
    catch (loadError) { setError(loadError.message); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, [token]);
  function edit(item) {
    setEditingId(item.id);
    setForm({ name: item.name ?? '', site_url: item.site_url ?? '', logo_url: item.logo_url ?? '', contact_name: item.contact_name ?? '', contact_email: item.contact_email ?? '', contact_phone: item.contact_phone ?? '', memo: item.memo ?? '', status: item.status ?? 'active' });
  }
  function reset() { setEditingId(''); setForm(blankPartner); }
  async function save(event) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('');
    try {
      await apiFetch(`/admin/partners${editingId ? `/${editingId}` : ''}`, token, { method: editingId ? 'PATCH' : 'POST', body: JSON.stringify({ ...form, name: form.name.trim(), site_url: form.site_url.trim(), logo_url: form.logo_url.trim() || null, contact_name: form.contact_name.trim() || null, contact_email: form.contact_email.trim() || null, contact_phone: form.contact_phone.trim() || null, memo: form.memo.trim() || null }) });
      setNotice(editingId ? '제휴사를 수정했어요.' : '제휴사를 등록했어요.'); reset(); await load();
    } catch (saveError) { setError(saveError.message); } finally { setBusy(false); }
  }
  async function remove(item) {
    if (!window.confirm(`'${item.name}' 제휴사를 삭제하시겠어요?`)) return;
    setBusy(true); setError('');
    try { await apiFetch(`/admin/partners/${item.id}`, token, { method: 'DELETE' }); if (editingId === item.id) reset(); setNotice('제휴사를 삭제했어요.'); await load(); }
    catch (deleteError) { setError(deleteError.message); } finally { setBusy(false); }
  }
  return <AdminPage title="제휴사" description="배너 광고에 연결할 제휴사와 담당자 정보를 관리합니다." preview={false} className="partner-admin-page">
    <section className="panel partner-management-panel">
      {error && <div className="alert error">{error} <button type="button" className="ghost inline-retry" onClick={load}>다시 시도</button></div>}
      {notice && <div className="alert success">{notice}</div>}
      <form className="partner-form" onSubmit={save}>
        <label>제휴사명<input value={form.name} maxLength="120" required onChange={(event) => setForm({ ...form, name: event.target.value })}/></label>
        <label>사이트 URL (HTTPS)<input type="url" value={form.site_url} required pattern="https://.*" placeholder="https://" onChange={(event) => setForm({ ...form, site_url: event.target.value })}/></label>
        <label>로고 URL<input type="url" value={form.logo_url} placeholder="https://" onChange={(event) => setForm({ ...form, logo_url: event.target.value })}/></label>
        <label>담당자명<input value={form.contact_name} onChange={(event) => setForm({ ...form, contact_name: event.target.value })}/></label>
        <label>담당자 이메일<input type="email" value={form.contact_email} onChange={(event) => setForm({ ...form, contact_email: event.target.value })}/></label>
        <label>담당자 연락처<input value={form.contact_phone} onChange={(event) => setForm({ ...form, contact_phone: event.target.value })}/></label>
        <label className="partner-memo-field">메모<input value={form.memo} maxLength="500" onChange={(event) => setForm({ ...form, memo: event.target.value })}/></label>
        <label>상태<select value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })}><option value="active">활성</option><option value="paused">일시중지</option><option value="ended">종료</option></select></label>
        <div className="row-actions"><button className="primary" disabled={busy}>{editingId ? '수정 저장' : '제휴사 등록'}</button>{editingId && <button type="button" className="ghost" onClick={reset}>취소</button>}</div>
      </form>
      {loading ? <p className="empty-state">제휴사 목록을 불러오고 있어요.</p> : items.length === 0 ? <p className="empty-state">등록된 제휴사가 없어요.</p> : <div className="table-wrap partner-table-wrap"><table><thead><tr><th>제휴사</th><th>사이트</th><th>담당자</th><th>이메일</th><th>연락처</th><th>상태</th><th>관리</th></tr></thead><tbody>{items.map((item) => { const partnerState = { active: { label: '활성', className: 'live' }, paused: { label: '일시중지', className: 'paused' }, ended: { label: '종료', className: 'ended' } }[item.status] ?? { label: item.status, className: 'paused' }; return <tr key={item.id}><td><div className="partner-cell">{item.logo_url ? <img src={item.logo_url} alt=""/> : <span aria-hidden="true">P</span>}<strong>{item.name}</strong></div></td><td><a href={item.site_url} target="_blank" rel="noreferrer">사이트</a></td><td>{item.contact_name || '-'}</td><td>{item.contact_email || '-'}</td><td>{item.contact_phone || '-'}</td><td><span className={`banner-status ${partnerState.className}`}>{partnerState.label}</span></td><td><div className="row-actions"><button type="button" className="ghost" onClick={() => edit(item)}>수정</button><button type="button" className="ghost delete-button" disabled={busy} onClick={() => remove(item)}>삭제</button></div></td></tr>; })}</tbody></table></div>}
    </section>
  </AdminPage>;
}

const blankBanner = bannerFormFromItem(null);
const formatCount = (value) => Number(value ?? 0).toLocaleString('ko-KR');

function BannerPreview({ form, dimensions }) {
  const reward = form.reward_type === 'point' ? `${formatCount(form.point_amount)}P` : form.reward_type === 'coupon' ? '쿠폰' : '';
  const ratio = dimensions?.width && dimensions?.height ? dimensions.width / dimensions.height : BANNER_PLACEMENTS[form.placement]?.ratio;
  return <aside className="banner-phone-preview" aria-label="사용자 앱 배너 미리보기"><div className="phone-speaker"/><div className="phone-screen"><div className="preview-banner" style={{ aspectRatio: ratio || 3 }}>{form.image_url ? <img src={form.image_url} alt={form.image_alt || ''}/> : <span>이미지 미리보기</span>}<b className="ad-badge">광고</b>{reward && <b className="reward-badge">{reward}</b>}<strong>{form.title || '배너 제목'}</strong></div></div></aside>;
}

function BannerEditorModal({ token, item, partners, coupons, placement, onClose, onSaved }) {
  const [form, setForm] = useState(() => bannerFormFromItem(item, placement));
  const [dimensions, setDimensions] = useState(item ? { width: item.image_width, height: item.image_height } : null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const titleRef = useRef(null);
  useEffect(() => { titleRef.current?.focus(); }, []);
  useEffect(() => {
    if (!form.image_url || (dimensions?.width && dimensions?.height)) return;
    const image = new Image(); image.onload = () => setDimensions({ width: image.naturalWidth, height: image.naturalHeight }); image.src = form.image_url;
  }, [form.image_url]);
  const recommendation = BANNER_PLACEMENTS[form.placement];
  const ratioState = dimensions?.width && dimensions?.height ? imageRatioStatus(dimensions.width, dimensions.height, form.placement) : null;
  async function upload(event) {
    const file = event.target.files?.[0]; if (!file) return;
    if (!form.partner_id) { setError('이미지를 업로드하려면 먼저 제휴사를 선택해 주세요.'); event.target.value = ''; return; }
    setBusy(true); setError('');
    const data = new FormData(); data.append('partner_id', form.partner_id); data.append('placement', form.placement); data.append('image', file);
    try { const uploaded = await apiFetch('/admin/banners/upload-image', token, { method: 'POST', body: data }); setForm((current) => ({ ...current, image_url: uploaded.image_url ?? uploaded.url })); setDimensions({ width: uploaded.width, height: uploaded.height }); }
    catch (uploadError) { setError(uploadError.message); } finally { setBusy(false); event.target.value = ''; }
  }
  async function save(event) {
    event.preventDefault(); setError('');
    if (!isHttpsUrl(form.link_url)) { setError('이동 URL은 https://로 시작해야 해요.'); return; }
    if (form.ends_at && form.starts_at && new Date(form.ends_at) <= new Date(form.starts_at)) { setError('종료 일시는 시작 일시보다 늦어야 해요.'); return; }
    if (form.reward_type === 'point' && !form.total_budget) { setError('포인트 배너는 지급 예산 합계(최대 10,000,000P)를 입력해야 해요.'); return; }
    setBusy(true);
    try { await apiFetch(`/admin/banners${item?.id ? `/${item.id}` : ''}`, token, { method: item?.id ? 'PATCH' : 'POST', body: JSON.stringify(normalizeBannerPayload(form)) }); await onSaved(); }
    catch (saveError) { setError(saveError.message); } finally { setBusy(false); }
  }
  return <div className="modal-backdrop banner-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
    <section className="banner-editor-modal" role="dialog" aria-modal="true" aria-labelledby="banner-editor-title" onKeyDown={(event) => event.key === 'Escape' && !busy && onClose()}>
      <header className="banner-modal-header"><div><h2 id="banner-editor-title">{item ? '제휴 배너 수정' : '제휴 배너 등록'}</h2><p>필수 정보와 리워드 정책을 입력하고 앱 노출 모습을 확인하세요.</p></div><button type="button" className="ghost icon-button" aria-label="닫기" onClick={onClose} disabled={busy}><X size={20}/></button></header>
      <div className="banner-modal-layout"><form className="banner-editor-form" onSubmit={save}>
        {error && <div className="alert error banner-form-wide">{error}</div>}
        <label className="banner-form-wide">제휴사<select value={form.partner_id} required onChange={(event) => setForm({ ...form, partner_id: event.target.value })}><option value="">선택해 주세요</option>{partners.filter((partner) => partner.status === 'active' || (item && partner.id === form.partner_id)).map((partner) => <option value={partner.id} key={partner.id}>{partner.name}{partner.status !== 'active' ? ` (${partner.status === 'paused' ? '일시중지' : '종료'})` : ''}</option>)}</select></label>
        <label className="banner-form-wide">배너 제목<input ref={titleRef} value={form.title} maxLength="120" required onChange={(event) => setForm({ ...form, title: event.target.value })}/></label>
        <label>노출 위치<select value={form.placement} onChange={(event) => setForm({ ...form, placement: event.target.value })}><option value="home_bottom">홈 하단</option><option value="event_page">이벤트 페이지</option></select><small>권장 이미지 {recommendation.width}×{recommendation.height}px ({recommendation.ratio}:1)</small></label>
        <label className="banner-form-wide">배너 이미지<input type="file" accept="image/png,image/jpeg,image/webp" onChange={upload} disabled={busy || !form.partner_id}/><input type="url" value={form.image_url} placeholder="또는 HTTPS 이미지 URL" required onChange={(event) => { setDimensions(null); setForm({ ...form, image_url: event.target.value }); }}/>{!form.partner_id && <small>파일 업로드 전에 제휴사를 선택해 주세요.</small>}{ratioState && <small className={ratioState.matches ? 'ratio-ok' : 'ratio-warning'}>실제 {dimensions.width}×{dimensions.height}px · {ratioState.matches ? '권장 비율과 일치' : `권장 ${recommendation.ratio}:1 비율과 다름`}</small>}</label>
        <label className="banner-form-wide">대체 텍스트<input value={form.image_alt} maxLength="200" required placeholder="이미지를 보지 못하는 사용자를 위한 설명" onChange={(event) => setForm({ ...form, image_alt: event.target.value })}/></label>
        <label className="banner-form-wide">이동 URL (HTTPS)<input type="url" value={form.link_url} required pattern="https://.*" placeholder="https://" onChange={(event) => setForm({ ...form, link_url: event.target.value })}/></label>
        <fieldset className="banner-radio banner-form-wide"><legend>열기 방식</legend><label><input type="radio" name="open-mode" value="webview" checked={form.open_mode === 'webview'} onChange={(event) => setForm({ ...form, open_mode: event.target.value })}/> 앱 내 웹뷰</label><label><input type="radio" name="open-mode" value="external" checked={form.open_mode === 'external'} onChange={(event) => setForm({ ...form, open_mode: event.target.value })}/> 외부 브라우저</label></fieldset>
        <label>노출 시작 일시 (선택)<input type="datetime-local" value={form.starts_at} onChange={(event) => setForm({ ...form, starts_at: event.target.value })}/></label>
        <label>노출 종료 일시 (선택)<input type="datetime-local" value={form.ends_at} min={form.starts_at || undefined} onChange={(event) => setForm({ ...form, ends_at: event.target.value })}/></label>
        <label className="banner-form-wide">리워드 유형<select value={form.reward_type} onChange={(event) => setForm({ ...form, reward_type: event.target.value })}><option value="none">없음</option><option value="point">포인트</option><option value="coupon">쿠폰</option></select></label>
        {form.reward_type === 'point' && <label>지급 포인트<input type="number" min="1" max="10000" step="1" value={form.point_amount} required onChange={(event) => setForm({ ...form, point_amount: event.target.value })}/><small>단위: P · 1회 최대 10,000P</small></label>}
        {form.reward_type === 'coupon' && <label>지급 쿠폰<select value={form.coupon_id} required onChange={(event) => setForm({ ...form, coupon_id: event.target.value })}><option value="">선택해 주세요</option>{coupons.map((coupon) => <option value={coupon.id} key={coupon.id}>{coupon.name}</option>)}</select></label>}
        {form.reward_type === 'coupon' && <label>쿠폰 유효 일수<input type="number" min="1" step="1" value={form.coupon_valid_days} onChange={(event) => setForm({ ...form, coupon_valid_days: event.target.value })}/></label>}
        {form.reward_type !== 'none' && <><label>지급 정책<select value={form.grant_policy} onChange={(event) => setForm({ ...form, grant_policy: event.target.value })}><option value="once">최초 1회</option><option value="daily">매일 1회</option><option value="unlimited">반복 지급</option></select></label>{form.grant_policy === 'unlimited' && <label>사용자별 지급 한도<input type="number" min="1" max={form.reward_type === 'point' ? 100 : undefined} step="1" value={form.per_user_limit} required={form.reward_type === 'point'} onChange={(event) => setForm({ ...form, per_user_limit: event.target.value })}/><small>{form.reward_type === 'point' ? '포인트 반복 지급은 필수 · 최대 100회' : '비워두면 무제한'}</small></label>}</>}
        {form.reward_type === 'point' && <label className="banner-form-wide">총 포인트 예산<input type="number" min="1" max="10000000" step="1" value={form.total_budget} required placeholder="필수 · 최대 10,000,000P" onChange={(event) => setForm({ ...form, total_budget: event.target.value })}/><small>단위: P · 지급 포인트 합계 기준</small></label>}
        <label className="checkbox banner-form-wide"><input type="checkbox" checked={form.is_active} onChange={(event) => setForm({ ...form, is_active: event.target.checked })}/> 활성화 (기간 안에 사용자 앱에 노출)</label>
        <footer className="banner-modal-actions banner-form-wide"><button type="button" className="ghost" onClick={onClose} disabled={busy}>취소</button><button className="primary" disabled={busy}>{busy ? '저장 중...' : '저장'}</button></footer>
      </form><BannerPreview form={form} dimensions={dimensions}/></div>
    </section>
  </div>;
}

function BannerStatsModal({ token, banner, onClose }) {
  const today = todayInput(); const [range, setRange] = useState({ from: `${today.slice(0, 7)}-01`, to: today });
  const [stats, setStats] = useState(null); const [error, setError] = useState(''); const [loading, setLoading] = useState(false);
  async function load() { setLoading(true); setError(''); try { setStats(bannerStatsContract(await apiFetch(`/admin/banners/${banner.id}/stats?from=${range.from}&to=${range.to}`, token))); } catch (loadError) { setError(loadError.message); } finally { setLoading(false); } }
  useEffect(() => { load(); }, [banner.id]);
  const { items: rows, totals } = bannerStatsContract(stats);
  return <div className="modal-backdrop banner-modal-backdrop"><section className="banner-stats-modal" role="dialog" aria-modal="true" aria-labelledby="banner-stats-title"><header className="banner-modal-header"><div><h2 id="banner-stats-title">배너 상세 통계</h2><p>{banner.partner?.name ?? '-'} · {banner.title}</p></div><button className="ghost icon-button" aria-label="닫기" onClick={onClose}><X size={20}/></button></header><div className="stats-range"><label>시작일<input type="date" value={range.from} max={range.to} onChange={(event) => setRange({ ...range, from: event.target.value })}/></label><label>종료일<input type="date" value={range.to} min={range.from} max={today} onChange={(event) => setRange({ ...range, to: event.target.value })}/></label><button className="primary" onClick={load} disabled={loading}>조회</button></div>{error && <div className="alert error">{error} <button className="ghost inline-retry" onClick={load}>다시 시도</button></div>}<div className="banner-stat-totals"><div><span>노출</span><strong>{formatCount(totals.impressions)}</strong></div><div><span>클릭</span><strong>{formatCount(totals.clicks)}</strong></div><div><span>CTR</span><strong>{bannerCtr(totals)}</strong></div><div><span>지급 금액</span><strong>{formatCount(totals.granted_amount)}</strong></div><div><span>지급 건수</span><strong>{formatCount(totals.granted_count)}</strong></div></div><div className="table-wrap banner-stats-table"><table><thead><tr><th>날짜</th><th>노출</th><th>클릭</th><th>CTR</th><th>지급 금액</th><th>지급 건수</th></tr></thead><tbody>{rows.map((row) => <tr key={row.day}><td>{row.day}</td><td>{formatCount(row.impressions)}</td><td>{formatCount(row.clicks)}</td><td>{bannerCtr(row)}</td><td>{formatCount(row.granted_amount)}</td><td>{formatCount(row.granted_count)}</td></tr>)}</tbody></table></div>{!loading && rows.length === 0 && <p className="empty-state">조회 기간의 통계가 없어요.</p>}</section></div>;
}

function PartnerBannerManagementScreen({ token }) {
  const [placement, setPlacement] = useState('home_bottom'); const [stateFilter, setStateFilter] = useState(''); const [partnerFilter, setPartnerFilter] = useState(''); const [items, setItems] = useState([]); const [partners, setPartners] = useState([]); const [coupons, setCoupons] = useState([]);
  const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [editor, setEditor] = useState(null); const [stats, setStats] = useState(null); const [busy, setBusy] = useState(false);
  const load = async () => { setLoading(true); setError(''); try { const [bannerData, partnerData, couponData] = await Promise.all([apiFetch(bannerListQuery({ placement, state: stateFilter, partnerId: partnerFilter }), token), apiFetch('/admin/partners', token), apiFetch('/admin/coupons?issuable=true', token)]); setItems(bannerData.items); setPartners(apiItems(partnerData)); setCoupons(apiItems(couponData)); } catch (loadError) { setError(loadError.message); } finally { setLoading(false); } };
  useEffect(() => { load(); }, [token, placement, stateFilter, partnerFilter]);
  async function remove(item) { if (!window.confirm(`'${item.title}' 배너를 영구 삭제하시겠어요? 이 작업은 되돌릴 수 없습니다.`)) return; setBusy(true); setError(''); try { await apiFetch(`/admin/banners/${item.id}?force=true`, token, { method: 'DELETE' }); setNotice('배너를 삭제했어요.'); await load(); } catch (deleteError) { setError(deleteError.message); } finally { setBusy(false); } }
  async function move(index, direction) { const target = index + direction; if (target < 0 || target >= items.length) return; const next = [...items]; [next[index], next[target]] = [next[target], next[index]]; setItems(next); setBusy(true); setError(''); try { await apiFetch('/admin/banners/reorder', token, { method: 'PATCH', body: JSON.stringify({ items: next.map((item, sortOrder) => ({ id: item.id, sort_order: sortOrder })) }) }); } catch (moveError) { setItems(items); setError(moveError.message); } finally { setBusy(false); } }
  const rewardLabel = (item) => item.reward?.reward_type === 'point' ? `${formatCount(item.reward.point_amount)}P` : item.reward?.reward_type === 'coupon' ? (item.reward.coupon_name ?? item.reward.coupon?.name ?? '쿠폰') : '없음';
  return <AdminPage title="제휴 배너" description="앱 배너의 노출 순서, 일정, 광고 성과와 리워드를 관리합니다." preview={false} className="partner-admin-page banner-management-page" actions={<button className="primary banner-create-button" onClick={() => setEditor({ placement })}>+ 배너 등록</button>}>
    <nav className="banner-placement-tabs" aria-label="배너 노출 위치">{Object.entries(BANNER_PLACEMENTS).map(([key, value]) => <button type="button" key={key} className={placement === key ? 'active' : ''} aria-current={placement === key ? 'page' : undefined} onClick={() => setPlacement(key)}>{value.label}<small>{value.width}×{value.height}</small></button>)}</nav>
    <div className="banner-list-filters"><label>상태<select value={stateFilter} onChange={(event) => setStateFilter(event.target.value)}><option value="">전체</option><option value="live">노출중</option><option value="scheduled">예약</option><option value="inactive">중지</option><option value="ended">종료</option></select></label><label>제휴사<select value={partnerFilter} onChange={(event) => setPartnerFilter(event.target.value)}><option value="">전체</option>{partners.map((partner) => <option key={partner.id} value={partner.id}>{partner.name}</option>)}</select></label></div>
    <section className="panel banner-list-panel">{error && <div className="alert error">{error} <button className="ghost inline-retry" onClick={load}>다시 시도</button></div>}{notice && <div className="alert success">{notice}</div>}{loading ? <p className="empty-state">배너 목록을 불러오고 있어요.</p> : items.length === 0 ? <p className="empty-state">이 위치에 등록된 배너가 없어요.</p> : <div className="table-wrap banner-table-wrap"><table><thead><tr><th>썸네일</th><th>제휴사</th><th>제목</th><th>기간</th><th>상태</th><th>노출</th><th>클릭</th><th>CTR</th><th>리워드</th><th>순서</th><th>관리</th></tr></thead><tbody>{items.map((item, index) => { const status = bannerStatus(item); return <tr key={item.id}><td><img className="banner-thumbnail" src={item.image_url} alt={item.image_alt || ''}/></td><td>{item.partner.name}</td><td><strong>{item.title}</strong></td><td>{item.starts_at ? utcIsoToLocalDateTime(item.starts_at).replace('T', ' ') : '즉시'}<br/>~ {item.ends_at ? utcIsoToLocalDateTime(item.ends_at).replace('T', ' ') : '종료 없음'}</td><td><span className={`banner-status ${status.key}`}>{status.label}</span></td><td>{formatCount(item.stats.impressions)}</td><td>{formatCount(item.stats.clicks)}</td><td>{bannerCtr(item.stats)}</td><td>{rewardLabel(item)}</td><td><div className="sort-buttons"><button type="button" className="ghost" aria-label={`${item.title} 위로`} disabled={busy || index === 0} onClick={() => move(index, -1)}>↑</button><button type="button" className="ghost" aria-label={`${item.title} 아래로`} disabled={busy || index === items.length - 1} onClick={() => move(index, 1)}>↓</button></div></td><td><div className="row-actions banner-row-actions"><button className="ghost" onClick={() => setStats(item)}>통계</button><button className="ghost" onClick={async () => { setBusy(true); try { setEditor(await apiFetch(`/admin/banners/${item.id}`, token)); } catch (detailError) { setError(detailError.message); } finally { setBusy(false); } }}>수정</button><button className="ghost delete-button" disabled={busy} onClick={() => remove(item)}>삭제</button></div></td></tr>; })}</tbody></table></div>}</section>
    {editor && <BannerEditorModal token={token} item={editor.id ? editor : null} placement={editor.placement ?? placement} partners={partners} coupons={coupons} onClose={() => setEditor(null)} onSaved={async () => { setEditor(null); setNotice('배너를 저장했어요.'); await load(); }}/>} {stats && <BannerStatsModal token={token} banner={stats} onClose={() => setStats(null)}/>}
  </AdminPage>;
}

function PaymentQrPanel({ recentPaymentAlerts, merchantQr, merchantQrImageUrl, merchantPayUrl, onDownload, onCopy }) {
  return <section className="two-col merchant-main-panels payment-qr-management">
    <article className="panel payment-alert-panel">
      <div className="panel-title payment-alert-heading"><div><h2><Bell size={21}/> 오늘의 결제 알림</h2><p className="panel-note">오늘 승인된 최근 결제 10건을 실시간으로 표시합니다.</p></div><span className="badge">{recentPaymentAlerts.length}건</span></div>
      {recentPaymentAlerts.length === 0 ? <p className="empty-state">오늘 들어온 결제가 아직 없어요.</p> : <div className="payment-alert-list">
        {recentPaymentAlerts.map((item) => {
          const paymentType = item.is_bonus
            ? '식권 (보너스)'
            : item.pay_type === 'voucher'
              ? '식권'
              : item.payment_type_label ?? (item.pay_type === 'ledger' ? '장부' : item.pay_type === 'subsidized' ? '보조금' : '일반');
          return <div className="payment-alert-row" key={item.id}>
            <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false })}</time>
            <strong className="payment-alert-company">{item.company_name ?? '일반 고객'}</strong>
            <span className="payment-alert-person">{item.employee_name ?? '-'}</span>
            <span className={`payment-type-badge ${item.pay_type ?? 'direct'}`}>{paymentType}</span>
            <b>{item.is_bonus ? '0원' : krw(Math.abs(Number(item.amount ?? 0)))}</b>
          </div>;
        })}
      </div>}
    </article>
    <article className="panel merchant-qr-panel">
      <div className="panel-title"><div><h2>내 매장 결제 QR</h2><p className="panel-note">카운터에 비치할 직원 결제용 QR입니다.</p></div><QrCode size={24}/></div>
      {merchantQrImageUrl ? <div className="qr-card-body">
        <img className="merchant-qr-image" src={merchantQrImageUrl} alt="매장 결제 QR 코드" />
        <div className="qr-card-copy"><strong>{merchantQr?.merchant?.name ?? '내 매장'}</strong><span>직원 앱 또는 휴대폰 카메라로 스캔</span><input value={merchantPayUrl} readOnly onFocus={(event) => event.target.select()} /></div>
        <div className="row-actions qr-actions"><button className="primary" onClick={onDownload}>PDF 다운로드</button><button className="ghost" onClick={onCopy}>링크 복사</button></div>
      </div> : <p className="empty-state">매장 QR 정보를 불러오고 있어요.</p>}
    </article>
  </section>;
}

function AnnouncementReviewPanel({ token, section }) {
  const { extras } = useAdminTheme();
  const today = todayInput();
  const [data, setData] = useState({ items: [] });
  const [error, setError] = useState('');
  const [form, setForm] = useState({ title: '', content: '', pinned: false, send_push: false });
  const [editingAnnouncementId, setEditingAnnouncementId] = useState('');
  const [sort, setSort] = useState('latest');
  const [reviewFilter, setReviewFilter] = useState('all');
  const [period, setPeriod] = useState({ from: `${today.slice(0, 7)}-01`, to: today });
  const [replyDrafts, setReplyDrafts] = useState({});
  const load = async () => {
    try {
      const next = await apiFetch(section === 'announcements' ? '/admin/announcements' : `/admin/reviews?sort=${sort}`, token);
      setData(next);
      if (section === 'reviews') {
        setReplyDrafts((current) => Object.fromEntries((next.items ?? []).map((item) => [
          item.id,
          Object.prototype.hasOwnProperty.call(current, item.id) ? current[item.id] : item.owner_reply ?? '',
        ])));
      }
      setError('');
    } catch (loadError) { setError(loadError.message); }
  };
  useEffect(() => { load(); }, [section, sort]);
  async function publish(event) {
    event.preventDefault();
    try {
      const editing = Boolean(editingAnnouncementId);
      const payload = editing
        ? { title: form.title, content: form.content, pinned: form.pinned }
        : form;
      await apiFetch(`/admin/announcements${editing ? `/${editingAnnouncementId}` : ''}`, token, {
        method: editingAnnouncementId ? 'PATCH' : 'POST',
        body: JSON.stringify(payload),
      });
      setEditingAnnouncementId('');
      setForm({ title: '', content: '', pinned: false, send_push: false });
      await load();
    } catch (publishError) {
      // Deleted elsewhere (another window, another admin) while it was open here: keep what was typed and
      // turn the form into a new notice, instead of repeating "not found" on every save.
      if (editingAnnouncementId && publishError.code === 'ANNOUNCEMENT_NOT_FOUND') {
        setEditingAnnouncementId('');
        await load();
        setError('수정하던 공지가 이미 삭제됐어요. 내용은 그대로 두었으니 게시하기를 누르면 새 공지로 올라가요.');
        return;
      }
      setError(publishError.message);
    }
  }
  function editAnnouncement(item) {
    setEditingAnnouncementId(item.id);
    setForm({ title: item.title, content: item.content, pinned: item.pinned, send_push: false });
  }
  function cancelAnnouncementEdit() {
    setEditingAnnouncementId('');
    setForm({ title: '', content: '', pinned: false, send_push: false });
  }
  async function patchItem(id, values) {
    try {
      await apiFetch(`/admin/${section}/${id}`, token, { method: 'PATCH', body: JSON.stringify(values) });
      await load();
    } catch (patchError) { setError(patchError.message); }
  }
  async function deleteAnnouncement(item) {
    if (!window.confirm(`'${item.title}' 공지사항을 삭제하시겠어요?`)) return;
    try {
      await apiFetch(`/admin/announcements/${item.id}`, token, { method: 'DELETE' });
      // The form may be editing this very notice: leave edit mode, or 수정 저장 would write to a notice that is gone.
      if (item.id === editingAnnouncementId) cancelAnnouncementEdit();
      await load();
    } catch (deleteError) { setError(deleteError.message); }
  }
  if (section === 'announcements') return <section className="panel">
    <div className="panel-title"><div><p className="panel-note titleless-guidance">{editingAnnouncementId ? '공지사항 내용을 수정하고 저장합니다.' : '앱에 계속 노출할 소식을 작성하고 관리합니다.'}</p></div></div>
    {error && <div className="alert error">{error}</div>}
    <form className="form" onSubmit={publish}>
      <label>제목<input value={form.title} maxLength="120" onChange={(event) => setForm({ ...form, title: event.target.value })} required/></label>
      <label>내용<textarea rows="5" value={form.content} onChange={(event) => setForm({ ...form, content: event.target.value })} required/></label>
      <label className="checkbox"><input type="checkbox" checked={form.pinned} onChange={(event) => setForm({ ...form, pinned: event.target.checked })}/> 상단 고정</label>
      {!editingAnnouncementId && <label className="checkbox"><input type="checkbox" checked={form.send_push} onChange={(event) => setForm({ ...form, send_push: event.target.checked })}/> 푸시 알림도 함께 발송</label>}
      <div className="actions"><button className="primary">{editingAnnouncementId ? '수정 저장' : '게시하기'}</button>{editingAnnouncementId && <button type="button" className="ghost" onClick={cancelAnnouncementEdit}>수정 취소</button>}</div>
    </form>
    <div className="list">{data.items.map((item) => <article className={`card ${item.status === 'hidden' ? 'muted' : ''}`} key={item.id}><h3>{item.pinned && '📌 '}{item.title} {item.status === 'hidden' && '(숨김)'}</h3><p>{item.content}</p><small>{new Date(item.created_at).toLocaleString('ko-KR')}</small><div className="actions"><button className="ghost" onClick={() => patchItem(item.id, { pinned: !item.pinned })}>{item.pinned ? '고정 해제' : '상단 고정'}</button><button className="ghost" onClick={() => editAnnouncement(item)}>수정</button><button className="ghost delete-button" onClick={() => deleteAnnouncement(item)}>삭제</button></div></article>)}</div>
  </section>;
  const filteredItems = data.items.filter((item) => {
    const reviewDate = item.created_at ? new Date(item.created_at).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }) : '';
    const inPeriod = (!period.from || reviewDate >= period.from) && (!period.to || reviewDate <= period.to);
    const matchesStatus = reviewFilter === 'all'
      || (reviewFilter === 'unanswered' && !String(item.owner_reply ?? '').trim())
      || (reviewFilter === 'hidden' && item.status === 'hidden')
      || (reviewFilter === 'reported' && item.report_count > 0);
    return inPeriod && matchesStatus;
  });
  return <section className="panel review-management-panel">
    <div className="panel-title"><div><p className="panel-note titleless-guidance">평균 별점 ⭐️ {data.average_rating ?? 0} ({data.review_count ?? 0}개)</p></div><select value={sort} onChange={(event) => setSort(event.target.value)}><option value="latest">최신순</option><option value="rating_asc">낮은 별점순</option></select></div>
    {extras && <RatingDistributionWidget items={data.items}/>}
    <div className="review-filter-bar">
      <label>조회 시작일<input type="date" value={period.from} max={period.to || today} onChange={(event) => setPeriod((current) => ({ ...current, from: event.target.value }))}/></label>
      <label>조회 종료일<input type="date" value={period.to} min={period.from || undefined} max={today} onChange={(event) => setPeriod((current) => ({ ...current, to: event.target.value }))}/></label>
      <label>필터<select value={reviewFilter} onChange={(event) => setReviewFilter(event.target.value)}><option value="all">전체</option><option value="unanswered">미답변</option><option value="hidden">숨김</option><option value="reported">신고됨</option></select></label>
      <span className="badge">조회 {filteredItems.length}건</span>
    </div>
    <p className="panel-note review-visibility-note">숨김을 켜면 해당 리뷰는 글쓴이와 식당 관리자에게만 보입니다.</p>
    {error && <div className="alert error">{error}</div>}
    <div className="list">{filteredItems.length === 0 ? <p className="empty-state">조건에 맞는 리뷰가 없어요.</p> : filteredItems.map((item) => <article className={`card ${item.status === 'hidden' ? 'muted' : ''}`} key={item.id}>
      <h3>{item.author_name} {'⭐'.repeat(item.rating)} {item.status === 'hidden' && '(숨김)'} {item.report_count > 0 && <span className="review-report-badge" title={(item.report_reasons ?? []).join(', ')}>🚩 신고 {item.report_count}건</span>}</h3>
      <small>{item.created_at ? new Date(item.created_at).toLocaleString('ko-KR') : '-'}</small>
      <p>{item.content || '내용 없이 별점만 남긴 리뷰예요.'}</p>
      {item.image_urls?.length > 0 && <div className="review-images">{item.image_urls.map((url) => <img src={url} key={url} alt="리뷰"/>)}</div>}
      <label>사장님 답글<textarea value={replyDrafts[item.id] ?? ''} onChange={(event) => setReplyDrafts((current) => ({ ...current, [item.id]: event.target.value }))}/></label>
      <label className="checkbox review-visibility-checkbox"><input type="checkbox" checked={item.status === 'hidden'} onChange={(event) => patchItem(item.id, { status: event.target.checked ? 'hidden' : 'visible' })}/> 사용자 앱에서 숨김 <span>글쓴이와 관리자만 볼 수 있음</span></label>
      <div className="actions"><button className="primary" onClick={() => patchItem(item.id, { owner_reply: replyDrafts[item.id] ?? '' })}>답글 저장</button></div>
    </article>)}</div>
  </section>;
}

function AdminPage({ title, description, children, actions = null, preview = true, showHeader = true, className = '' }) {
  return <section className={`admin-page${className ? ` ${className}` : ''}`}>
    {showHeader && <div className="panel-title admin-page-title"><div>{preview && <span className="eyebrow">PREVIEW</span>}{title && <h2>{title}</h2>}<p className={`panel-note${!title ? ' titleless-guidance' : ''}`}>{description}</p></div><div className="admin-page-actions">{actions}{preview && <span className="badge">목업</span>}</div></div>}
    {children ?? <article className="panel"><p className="empty-state">화면 구성을 준비 중입니다.</p></article>}
  </section>;
}


const SETTLEMENT_STATUS = {
  calculating: '계산 중', draft: '작성 중', sent: '정산 확인 대기', pending: '정산 확인 대기',
  confirmed: '정산 확정', disputed: '이의 제기', revising: '수정 검토 중',
  finalized: '정산 마감', completed: '정산 완료', cancelled: '정산 취소',
};
const TAX_INVOICE_STATUS = {
  not_requested: '미요청', requested: '발급 요청', issuing: '발행 처리 중', issued: '발행 완료',
  nts_sending: '국세청 전송 중', nts_accepted: '국세청 접수 완료', failed: '발행 실패', cancelled: '발행 취소',
};
const PAYMENT_STATUS = PAYMENT_STATUS_LABELS;

function useSettlementV2Rows(token, isMerchant) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const root = settlementApiRoot(isMerchant);
  useEffect(() => {
    const controller = new AbortController();
    setError(''); setWarning(''); setLoading(true);
    (async () => {
      try {
        const summaries = await fetchAllSettlementSummaries(({ limit, offset }) =>
          apiFetch(`${root}?limit=${limit}&offset=${offset}`, token, { signal: controller.signal }));
        if (!controller.signal.aborted) setRows(summaries.map(mapSettlement));
      } catch (loadError) {
        if (!controller.signal.aborted) { setRows((current) => current ?? []); setError(loadError.message); }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [root, token, reloadKey]);
  return {
    rows, error, warning, loading,
    reload: () => { if (!loading) setReloadKey((value) => value + 1); },
    clearMessages: () => { setError(''); setWarning(''); },
    setRows,
  };
}

function formatKoreanTimestamp(value) {
  if (!value) return '미확정';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '미확정';
  return new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function formatKoreanDateTimeParts(value) {
  if (!value) return { date: '-', time: '-' };
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return { date: '-', time: '-' };
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(parsed).map(({ type, value: part }) => [type, part]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}:${parts.second}` };
}

function settlementV2Evidence(row, recipient = row.recipient) {
  return { id: `ev-${row.id}`, kind: '매출', item: `${row.period_start.slice(0, 7)} 식대(월합계)`, type: '세금계산서', recipient: recipient.name, bizNo: recipient.biz_reg_no, supply: row.supply_amount, vat: row.vat_amount, total: row.total_amount, writtenAt: row.invoice?.written_at ?? '미확정', approvalNo: row.invoice?.approval_number ?? '미수신', approvedAt: formatKoreanTimestamp(row.invoice?.issued_at) };
}

function SettlementV2Status({ type = 'generic', value }) {
  const labels = type === 'settlement' ? SETTLEMENT_STATUS : type === 'invoice' ? TAX_INVOICE_STATUS : type === 'payment' ? PAYMENT_STATUS : null;
  return <span className={`settlement-v2-status ${value}`}>{labels?.[value] ?? value}</span>;
}

function SettlementV2Empty({ text = '내역이 없습니다' }) {
  return <div className="settlement-v2-empty" role="status"><FileText size={32}/><strong>{text}</strong></div>;
}

// What happened to the text to the company contact, added to "정산서를 발송했습니다."
function settlementSmsNote(notice) {
  if (!notice) return '';
  if (notice.status === 'sent') return ` 업체 담당자(${notice.phone})에게 안내 문자를 보냈습니다.`;
  if (notice.status === 'no_mobile') return ' 등록된 담당자 휴대폰 번호가 없어 안내 문자는 보내지 못했습니다. 업체에 직접 알려 주세요.';
  return ' 안내 문자는 보내지 못했습니다. 업체에 직접 알려 주세요.';
}

function SettlementV2Screen({ viewer, token, companyProfile = null, onCompanyInfo = null }) {
  const isMerchant = viewer === 'merchant';
  const { rows: loadedRows, error: loadError, warning: loadWarning, loading, reload, clearMessages, setRows } = useSettlementV2Rows(token, isMerchant);
  const rows = loadedRows ?? [];
  // List filters (both viewers) apply when 조회 is pressed.
  const [billingDraft, setBillingDraft] = useState(() => ({ from: shiftPeriodYm(currentPeriodYm(), -11), to: currentPeriodYm(), supplier: '' }));
  const [billingFilter, setBillingFilter] = useState(billingDraft);
  const [selectedId, setSelectedId] = useState(null);
  const [detailTab, setDetailTab] = useState('evidence');
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const [pendingAction, setPendingAction] = useState('');
  const [confirmChecks, setConfirmChecks] = useState([false, false, false]);
  const [disputeReason, setDisputeReason] = useState('');
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelReason, setCancelReason] = useState('');
  const [paymentForm, setPaymentForm] = useState({ amount: '', depositor_name: '', deposited_at: '', memo: '' });
  const [periodForm, setPeriodForm] = useState({ period_from: '', period_to: '' });
  const actionButtonRef = useRef(null);
  const backButtonRef = useRef(null);
  const dialogRef = useRef(null);
  const dialogReturnRef = useRef(null);
  const evidenceRequestRef = useRef(0);
  const selectedIdRef = useRef(null);
  const disputeIdempotencyKeyRef = useRef(null);
  const paymentIdempotencyKeyRef = useRef(null);
  const periodIdempotencyKeyRef = useRef(null);
  useEffect(() => {
    if (dialog || !dialogReturnRef.current) return undefined;
    const target = dialogReturnRef.current;
    dialogReturnRef.current = null;
    const frame = window.requestAnimationFrame(() => target.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [dialog]);
  const selected = rows.find((row) => row.id === selectedId) ?? null;
  useEffect(() => {
    if (!selected) return;
    setPeriodForm({ period_from: selected.period_start, period_to: selected.period_end });
    periodIdempotencyKeyRef.current = null;
  }, [selected?.id, selected?.period_start, selected?.period_end]);
  const recipientFor = (row) => companyProfile && row && !isMerchant && canConfirmAndRequest(row) ? {
    ...row.recipient,
    name: companyProfile.name ?? '',
    biz_reg_no: companyProfile.biz_reg_no ?? '',
    branch_no: companyProfile.sub_biz_no ?? null,
    representative_name: companyProfile.representative_name ?? '',
    address: companyProfile.address ?? '',
    business_type: companyProfile.business_type ?? '',
    business_item: companyProfile.business_item ?? '',
    tax_invoice_email: companyProfile.tax_invoice_email ?? companyProfile.contact_email ?? '',
    contact_name: companyProfile.contact_name ?? '',
    contact_phone: companyProfile.contact_phone ?? '',
  } : row?.recipient;
  const profileRecipient = recipientFor(selected);
  const recipientReady = isBusinessPartyComplete(profileRecipient);

  const evidenceRows = selected?.transactions ?? [];
  const evidenceTotal = evidenceRows.reduce((total, transaction) => total + transaction.total_amount, 0);
  const depositRows = (selected?.payments ?? []).map((payment) => [formatKoreanTimestamp(payment.deposited_at), payment.amount, payment.memo || payment.depositor_name || '-']);
  const depositedAmount = selected?.payment?.amount ?? 0;
  const periodMonth = selected?.period_start.slice(0, 7) ?? '';
  const periodMonthStart = periodMonth ? `${periodMonth}-01` : '';
  const periodMonthEnd = periodMonth ? `${periodMonth}-${String(new Date(Date.UTC(Number(periodMonth.slice(0, 4)), Number(periodMonth.slice(5, 7)), 0)).getUTCDate()).padStart(2, '0')}` : '';

  async function openSettlement(row) {
    const requestId = evidenceRequestRef.current + 1;
    evidenceRequestRef.current = requestId;
    selectedIdRef.current = row.id;
    setSelectedId(row.id);
    clearMessages();
    setDetailTab('evidence');
    setNotice('');
    setActionError('');
    setEvidenceLoading(true);
    try {
      const root = settlementApiRoot(isMerchant);
      const detail = await apiFetch(`${root}/${encodeURIComponent(row.id)}?include_transactions=true`, token);
      if (evidenceRequestRef.current !== requestId) return;
      setRows((current) => replaceSettlementDetail(current, detail));
    } catch (evidenceError) {
      if (evidenceRequestRef.current === requestId) setActionError(evidenceError.message);
    } finally {
      if (evidenceRequestRef.current === requestId) setEvidenceLoading(false);
    }
  }

  function closeDialog() {
    if (pendingAction) return;
    if (dialog === 'dispute') disputeIdempotencyKeyRef.current = null;
    if (dialog === 'payment') paymentIdempotencyKeyRef.current = null;
    setDialog(null);
  }

  function handleDialogKeyDown(event) {
    if (event.key === 'Escape') {
      closeDialog();
      return;
    }
    if (event.key !== 'Tab' || !dialogRef.current) return;
    const focusable = [...dialogRef.current.querySelectorAll('button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])')];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  async function refreshAfterAction(message) {
    const settlementId = selected.id;
    if (selectedIdRef.current !== settlementId) return false;
    const requestId = evidenceRequestRef.current + 1;
    evidenceRequestRef.current = requestId;
    const root = settlementApiRoot(isMerchant);
    try {
      const detail = await apiFetch(`${root}/${encodeURIComponent(settlementId)}?include_transactions=true`, token);
      if (evidenceRequestRef.current !== requestId || selectedIdRef.current !== settlementId) return false;
      setRows((current) => replaceSettlementDetail(current, detail));
      setNotice(message);
      return true;
    } catch (detailError) {
      if (evidenceRequestRef.current === requestId && selectedIdRef.current === settlementId) {
        setNotice(message);
        setActionError(`처리는 완료됐지만 최신 상세 정보를 불러오지 못했습니다. 다시 시도해 주세요. (${detailError.message})`);
      }
      return false;
    } finally {
      if (evidenceRequestRef.current === requestId && selectedIdRef.current === settlementId) setEvidenceLoading(false);
    }
  }

  async function retrySelectedDetail() {
    if (!selected || pendingAction) return;
    const settlementId = selected.id;
    if (selectedIdRef.current !== settlementId) return;
    const requestId = evidenceRequestRef.current + 1;
    evidenceRequestRef.current = requestId;
    setPendingAction('detail-refresh');
    clearMessages();
    setActionError('');
    setEvidenceLoading(true);
    try {
      const root = settlementApiRoot(isMerchant);
      const detail = await apiFetch(`${root}/${encodeURIComponent(settlementId)}?include_transactions=true`, token);
      if (evidenceRequestRef.current !== requestId || selectedIdRef.current !== settlementId) return;
      setRows((current) => replaceSettlementDetail(current, detail));
    } catch (detailError) {
      if (evidenceRequestRef.current === requestId && selectedIdRef.current === settlementId) setActionError(detailError.message);
    } finally {
      if (evidenceRequestRef.current === requestId && selectedIdRef.current === settlementId) setEvidenceLoading(false);
      setPendingAction((current) => current === 'detail-refresh' ? '' : current);
    }
  }

  async function confirmInvoiceAction() {
    if (!selected || pendingAction) return;
    if (!isMerchant && (!recipientReady || !confirmChecks.every(Boolean))) {
      setActionError('회사 정보의 필수 공급받는자 정보를 모두 입력하고 확인 항목에 동의해 주세요.');
      return;
    }
    setPendingAction('invoice'); setActionError('');
    const root = settlementApiRoot(isMerchant);
    try {
      await apiFetch(`${root}/${encodeURIComponent(selected.id)}/${isMerchant ? 'tax-invoice/issue' : 'confirm-and-request-tax-invoice'}`, token, {
        method: 'POST',
        body: JSON.stringify(isMerchant ? {} : { business_info_accurate: true, email_accurate: true, amount_checked: true }),
      });
      await refreshAfterAction(isMerchant
        ? '세금계산서 발행 요청을 처리했습니다. 결과가 불명확하거나 처리 중이면 상태 새로고침으로 팝빌 결과를 확인해 주세요.'
        : '정산을 확정하고 세금계산서 발급을 요청했습니다.');
      dialogReturnRef.current = backButtonRef.current;
      setDialog(null);
    } catch (actionFailure) {
      setActionError(actionFailure.code === 'POPBILL_RECONCILIATION_REQUIRED'
        ? '발행 결과가 불명확합니다. 중복 발행하지 말고 상태 새로고침으로 팝빌 결과를 확인해 주세요.'
        : actionFailure.message);
    } finally {
      setPendingAction('');
    }
  }

  async function settlementWorkflowAction(action) {
    if (!selected || !isMerchant || pendingAction) return;
    setPendingAction(action); setActionError('');
    try {
      const result = await apiFetch(`/admin/merchant/settlements/${encodeURIComponent(selected.id)}/${action}`, token, { method: 'POST', body: '{}' });
      const message = action === 'begin-revision'
        ? '정산서 수정 검토를 시작했습니다. 검토 후 업체에 정산서를 재발송해 주세요.'
        : selected.settlement_status === 'revising'
          ? '수정 검토한 정산서를 업체에 재발송했습니다.'
          : '정산서를 업체에 발송했습니다.';
      await refreshAfterAction(message + settlementSmsNote(result?.sms_notice));
    } catch (workflowError) { setActionError(workflowError.message); }
    finally { setPendingAction(''); }
  }

  function changePeriodField(field, value) {
    periodIdempotencyKeyRef.current = null;
    setActionError('');
    setPeriodForm((current) => ({ ...current, [field]: value }));
  }

  async function saveSettlementPeriod(event) {
    event.preventDefault();
    if (!selected || !isMerchant || selected.is_demo || !['draft', 'revising'].includes(selected.settlement_status) || pendingAction) return;
    const { period_from: periodFrom, period_to: periodTo } = periodForm;
    if (!periodFrom || !periodTo) { setActionError('정산 기간의 시작일과 종료일을 모두 입력해 주세요.'); return; }
    if (!periodFrom.startsWith(`${periodMonth}-`) || !periodTo.startsWith(`${periodMonth}-`)
      || periodFrom < periodMonthStart || periodFrom > periodMonthEnd || periodTo < periodMonthStart || periodTo > periodMonthEnd) {
      setActionError(`${periodMonth} 월 안에서 정산 기간을 선택해 주세요.`); return;
    }
    if (periodFrom > periodTo) { setActionError('정산 시작일은 종료일보다 늦을 수 없습니다.'); return; }
    setPendingAction('period'); setActionError('');
    try {
      periodIdempotencyKeyRef.current ??= crypto.randomUUID();
      await apiFetch(`/admin/merchant/settlements/${encodeURIComponent(selected.id)}/period`, token, {
        method: 'PATCH',
        body: JSON.stringify({ period_from: periodFrom, period_to: periodTo, idempotency_key: periodIdempotencyKeyRef.current }),
      });
      periodIdempotencyKeyRef.current = null;
      setEvidenceLoading(true);
      await refreshAfterAction('정산 기간을 저장하고 금액과 증빙 내역을 새로고침했습니다.');
    } catch (periodError) { setActionError(periodError.message); }
    finally { setPendingAction(''); }
  }

  // Restaurant: cancel one meal of a draft / revising settlement (the amount is recalculated server-side).
  async function cancelSettlementTransaction(event) {
    event.preventDefault();
    if (!selected || !isMerchant || !cancelTarget || pendingAction) return;
    const reason = cancelReason.trim();
    if (!reason) { setActionError('취소 사유를 입력해 주세요.'); return; }
    setPendingAction('cancel-transaction'); setActionError('');
    try {
      await apiFetch(`/admin/merchant/settlements/${encodeURIComponent(selected.id)}/transactions/${encodeURIComponent(cancelTarget.id)}/cancel`, token, {
        method: 'POST', body: JSON.stringify({ reason }),
      });
      setDialog(null); setCancelTarget(null);
      setEvidenceLoading(true);
      await refreshAfterAction('거래를 취소하고 정산 금액을 다시 계산했습니다.');
    } catch (cancelError) { setActionError(cancelError.message); }
    finally { setPendingAction(''); }
  }

  async function disputeSettlement(event) {
    event.preventDefault();
    if (!selected || isMerchant || pendingAction) return;
    const reason = disputeReason.trim();
    if (!reason) { setActionError('이의 제기 사유를 입력해 주세요.'); return; }
    setPendingAction('dispute'); setActionError('');
    try {
      disputeIdempotencyKeyRef.current ??= crypto.randomUUID();
      await apiFetch(`/company/settlements/${encodeURIComponent(selected.id)}/dispute`, token, {
        method: 'POST', body: JSON.stringify({ reason, idempotency_key: disputeIdempotencyKeyRef.current }),
      });
      await refreshAfterAction('정산 내용에 이의를 제기했습니다. 업체의 수정 정산서를 기다려 주세요.');
      disputeIdempotencyKeyRef.current = null;
      setDialog(null); setDisputeReason('');
    } catch (disputeError) { setActionError(disputeError.message); }
    finally { setPendingAction(''); }
  }

  async function markPaid(event) {
    event.preventDefault();
    if (!selected || !isMerchant || pendingAction) return;
    let payload;
    try {
      paymentIdempotencyKeyRef.current ??= crypto.randomUUID();
      payload = buildPaymentPayload(paymentForm, paymentIdempotencyKeyRef.current);
    }
    catch (validationError) { setActionError(validationError.message); return; }
    setPendingAction('paid'); setActionError('');
    try {
      await apiFetch(`/admin/merchant/settlements/${encodeURIComponent(selected.id)}/mark-paid`, token, {
        method: 'POST', body: JSON.stringify(payload),
      });
      await refreshAfterAction('입금 내역을 등록했습니다.');
      paymentIdempotencyKeyRef.current = null;
      dialogReturnRef.current = actionButtonRef.current;
      setDialog(null);
    } catch (paymentError) { setActionError(paymentError.message); }
    finally { setPendingAction(''); }
  }

  async function refreshInvoiceStatus() {
    if (!selected || !isMerchant || pendingAction) return;
    setPendingAction('refresh'); setActionError('');
    try {
      await apiFetch(`/admin/merchant/settlements/${encodeURIComponent(selected.id)}/tax-invoice/refresh-status`, token, { method: 'POST', body: '{}' });
      await refreshAfterAction('팝빌과 국세청 처리 상태를 새로고침했습니다.');
    } catch (refreshError) { setActionError(refreshError.message); }
    finally { setPendingAction(''); }
  }

  async function handleSettlementDocument(format) {
    if (!selected || pendingAction) return;
    const previewWindow = format === 'html' ? window.open('about:blank', '_blank') : null;
    setPendingAction(`document-${format}`); setActionError(''); setNotice('');
    try {
      const root = settlementApiRoot(isMerchant);
      const { blob, disposition } = await apiFileFetch(
        `${root}/${encodeURIComponent(selected.id)}/document?format=${format}`,
        token,
      );
      if (format === 'html') {
        showBlob(blob, previewWindow);
      } else {
        saveBlob(blob, responseFilename(disposition, `매출정산_${selected.period_start.slice(0, 7)}.${format}`));
        setNotice(`${format === 'xlsx' ? '엑셀' : 'PDF'} 파일을 다운로드했습니다.`);
      }
    } catch (documentError) {
      previewWindow?.close();
      setActionError(documentError.message);
    } finally { setPendingAction(''); }
  }

  if (!selected) {
    // One list for both viewers: the restaurant filters by company and sees what is still to be received.
    const partyName = (row) => (isMerchant ? recipientFor(row)?.name : row.supplier?.name) || '';
    const billing = billingOverview(rows, { ...billingFilter, nameOf: partyName });
    const suppliers = [...new Set(rows.map(partyName).filter(Boolean))].sort();
    return <AdminPage title={isMerchant ? '매출 정산' : '청구 내역'} description={null} showHeader={false} preview={false} className="merchant-regular-weight merchant-open-table billing-page">
      {loadError && <div className="alert error" role="alert">{loadError} <button type="button" className="ghost" onClick={reload} disabled={loading}>다시 시도</button></div>}
      {loadWarning && <div className="alert warning" role="alert">{loadWarning} <button type="button" className="ghost" onClick={reload} disabled={loading}>다시 시도</button></div>}
      {notice && <div className="alert success" role="status" aria-live="polite">{notice}</div>}
      <form className="billing-filter" aria-label={isMerchant ? '매출 정산 조회 조건' : '청구 내역 조회 조건'} onSubmit={(event) => { event.preventDefault(); setBillingFilter(billingDraft); }}>
        <div className="billing-filter-field"><span>년/월 ~ 월</span><MonthRangePicker from={billingDraft.from} to={billingDraft.to} max={currentPeriodYm()} limit={24} onChange={(first, last) => setBillingDraft((current) => ({ ...current, from: first, to: last }))}/></div>
        <span className="billing-filter-divider" aria-hidden="true"/>
        <label className="billing-filter-field"><span>업체명</span><span className="billing-select"><Building2 size={18} aria-hidden="true"/><select aria-label="업체명" value={billingDraft.supplier} onChange={(event) => setBillingDraft((current) => ({ ...current, supplier: event.target.value }))}><option value="">전체</option>{suppliers.map((name) => <option key={name} value={name}>{name}</option>)}</select></span></label>
        <button type="submit" className="primary billing-search" disabled={loading}><Search size={18} aria-hidden="true"/>조회</button>
      </form>
      <section className="billing-totals" aria-label={isMerchant ? '정산 요약' : '청구 요약'}>
        <div className="billing-total billing-total-all"><Layers size={26} aria-hidden="true"/><div><span>총 정산금액</span><strong>{krw(billing.totals.total)}</strong><small>선택 기간의 정산 대상 금액의 총 합계입니다.</small></div></div>
        <div className="billing-total billing-total-paid"><CreditCard size={26} aria-hidden="true"/><div><span>결제금액</span><strong>{krw(billing.totals.paid)}</strong><small>{isMerchant ? '선택 기간에 입금 등록된 금액의 합계입니다.' : '선택 기간에 결제 완료된 금액의 합계입니다.'}</small></div></div>
        <div className="billing-total billing-total-unpaid"><FileText size={26} aria-hidden="true"/><div><span>미수금</span><strong>{krw(billing.totals.unpaid)}</strong><small>{isMerchant ? '아직 입금되지 않은 금액의 합계입니다.' : '아직 수납되지 않은 금액의 합계입니다.'}</small></div></div>
      </section>
      <article className="panel settlement-v2-list-panel billing-list">{loadedRows === null ? <SettlementV2Empty text="정산 내역을 불러오는 중입니다"/> : <><div className="table-wrap"><table className="settlement-v2-table billing-table"><thead><tr><th>정산월</th><th>{isMerchant ? '업체명' : '공급자'}</th><th className="money">정산금액</th><th>정산</th><th>세금계산서</th><th className="money">결제금액</th><th className="money">미수금</th><th>주요 액션</th></tr></thead><tbody>{billing.rows.map((row) => { const displayRecipient = recipientFor(row); const money = settlementPaid(row); return <tr key={row.id} className="settlement-v2-clickable-row" onClick={() => openSettlement(row)}><td><button type="button" className="settlement-v2-row-link" aria-label={`${row.period_start.slice(0, 7)} ${displayRecipient.name}${row.is_demo ? ' 시연' : ''} 정산서 상세 보기`} onClick={(event) => { event.stopPropagation(); openSettlement(row); }}>{row.period_start.slice(0, 7)}{row.is_demo ? ' · 시연' : ''}</button></td><td>{partyName(row) || '확인 필요'}</td><td className="money">{krw(row.total_amount)}</td><td><SettlementV2Status type="settlement" value={row.settlement_status}/></td><td><SettlementV2Status type="invoice" value={row.tax_invoice_status}/></td><td className="money">{krw(money.paid)}</td><td className={`money billing-unpaid${money.unpaid > 0 ? ' is-owed' : ''}`}>{krw(money.unpaid)}</td><td><button type="button" className="ghost settlement-v2-inline-action" onClick={(event) => { event.stopPropagation(); openSettlement(row); }}>{row.is_demo ? '시연 상세 보기' : !isMerchant && canConfirmAndRequest(row) ? '정산 내용 확인 및 세금계산서 발급 요청' : isMerchant && row.settlement_status === 'draft' ? '업체에 정산서 발송' : isMerchant && row.settlement_status === 'revising' ? '업체에 정산서 재발송' : isMerchant && canMerchantBeginRevision(row) ? '정산서 수정 시작' : '상세 보기'}</button></td></tr>; })}</tbody></table></div>{billing.rows.length === 0 && <SettlementV2Empty text={isMerchant ? '조회한 조건의 정산 내역이 없습니다' : '조회한 조건의 청구 내역이 없습니다'}/>}</>}</article>
    </AdminPage>;
  }


  const invoiceAvailable = !selected.is_demo && ['issued', 'nts_sending', 'nts_accepted'].includes(selected.tax_invoice_status);
  const companyCanRequest = !isMerchant && canConfirmAndRequest(selected);
  const companyCanDispute = !isMerchant && canCompanyDispute(selected);
  const merchantCanSend = isMerchant && canMerchantSend(selected);
  const merchantCanBeginRevision = isMerchant && canMerchantBeginRevision(selected);
  const merchantCanEditTransactions = isMerchant && canMerchantSend(selected);
  const merchantCanIssue = isMerchant && canMerchantIssue(selected);
  const merchantCanMarkPaid = isMerchant && canMerchantMarkPaid(selected);
  return <AdminPage title={null} description="" showHeader={false} preview={false} className="merchant-regular-weight merchant-open-table">

    {loadError && <div className="alert error" role="alert">{loadError} <button type="button" className="ghost" onClick={retrySelectedDetail} disabled={Boolean(pendingAction)}>다시 시도</button></div>}
    {loadWarning && <div className="alert warning" role="alert">{loadWarning} <button type="button" className="ghost" onClick={retrySelectedDetail} disabled={Boolean(pendingAction)}>다시 시도</button></div>}
    {actionError && <div className="alert error" role="alert" aria-live="assertive">{actionError} <button type="button" className="ghost" onClick={retrySelectedDetail} disabled={Boolean(pendingAction)}>다시 시도</button></div>}
    {notice && <div className="alert success" role="status" aria-live="polite">{notice}</div>}
    {selected.is_demo && <div className="alert warning" role="status">시연 정산입니다. 단계 진행과 초기화는 공급자 정보의 정산·세금계산서 시연 영역에서만 할 수 있습니다.</div>}
    <div className="settlement-v2-detailbar"><button ref={backButtonRef} type="button" className="ghost" disabled={Boolean(pendingAction)} onClick={() => { evidenceRequestRef.current += 1; selectedIdRef.current = null; setEvidenceLoading(false); setSelectedId(null); setNotice(''); setActionError(''); }}>‹ 뒤로</button><div className="settlement-v2-detail-actions">{!selected.is_demo && <><button type="button" className="ghost" disabled={Boolean(pendingAction)} onClick={() => handleSettlementDocument('xlsx')}><Download size={16}/> {pendingAction === 'document-xlsx' ? '엑셀 생성 중...' : '엑셀 다운로드'}</button><button type="button" className="ghost" disabled={Boolean(pendingAction)} onClick={() => handleSettlementDocument('html')}><FileText size={16}/> {pendingAction === 'document-html' ? '여는 중...' : '보기'}</button><button type="button" className="ghost" disabled={Boolean(pendingAction)} onClick={() => handleSettlementDocument('pdf')}><Download size={16}/> {pendingAction === 'document-pdf' ? 'PDF 생성 중...' : 'PDF'}</button></>}{isMerchant && canRefreshInvoiceStatus(selected) && <button type="button" className="ghost" disabled={Boolean(pendingAction)} onClick={refreshInvoiceStatus}><RefreshCw size={16}/> 상태 새로고침</button>}{merchantCanSend && <button ref={actionButtonRef} type="button" className="primary" disabled={Boolean(pendingAction)} onClick={() => settlementWorkflowAction('send')}>{selected.settlement_status === 'revising' ? '업체에 정산서 재발송' : '업체에 정산서 발송'}</button>}{merchantCanBeginRevision && <button ref={actionButtonRef} type="button" className="primary" disabled={Boolean(pendingAction)} onClick={() => settlementWorkflowAction('begin-revision')}>정산서 수정 시작</button>}{merchantCanIssue && <button ref={actionButtonRef} type="button" className="primary" disabled={Boolean(pendingAction)} onClick={() => { setConfirmChecks([false, false, false]); dialogReturnRef.current = actionButtonRef.current; setDialog('issue'); }}>세금계산서 발행</button>}{companyCanRequest && <button ref={actionButtonRef} type="button" className="primary" disabled={!recipientReady || Boolean(pendingAction)} onClick={() => { setConfirmChecks([false, false, false]); dialogReturnRef.current = actionButtonRef.current; setDialog('request'); }}>정산 내용 확인 및 세금계산서 발급 요청</button>}{companyCanDispute && <button type="button" className="ghost" disabled={Boolean(pendingAction)} onClick={() => { disputeIdempotencyKeyRef.current = crypto.randomUUID(); setDisputeReason(''); setActionError(''); setDialog('dispute'); }}>정산 내용 이의 제기</button>}{merchantCanMarkPaid && <button ref={actionButtonRef} type="button" className="ghost" disabled={Boolean(pendingAction)} onClick={() => { paymentIdempotencyKeyRef.current = crypto.randomUUID(); setPaymentForm(paymentFormForSettlement(selected)); setActionError(''); dialogReturnRef.current = actionButtonRef.current; setDialog('payment'); }}>입금 등록</button>}</div></div>
    {selected.dispute && ['disputed', 'revising'].includes(selected.settlement_status) && <div className="alert warning settlement-v2-dispute" role="status">
      <strong>{isMerchant ? '업체가 이의를 제기했습니다' : '이의를 제기한 정산서입니다'}{selected.dispute.at ? ` · ${formatKoreanTimestamp(selected.dispute.at)}` : ''}</strong>
      <p className="settlement-v2-dispute-reason">{selected.dispute.reason}</p>
      {isMerchant && <small>{selected.settlement_status === 'disputed'
        ? '‘정산서 수정 시작’을 누르면 아래 사용 내역에서 잘못된 거래를 취소하거나 정산 기간을 바꿀 수 있습니다.'
        : '아래 사용 내역에서 잘못된 거래를 취소하거나 정산 기간을 바꾼 뒤 ‘업체에 정산서 재발송’을 눌러 주세요.'}</small>}
    </div>}
    {!isMerchant && !recipientReady && <div className="alert warning" role="alert">정산 확정에 필요한 회사 정보(사업자 정보, 세금계산서 이메일, 담당자명·연락처)가 미완성입니다. <button type="button" className="ghost" onClick={onCompanyInfo}>회사 정보에서 입력하기</button></div>}
    <article className="panel settlement-v2-overview">
      <div className="settlement-v2-overview-row"><span>정산 요약</span><div className="settlement-v2-summary-grid"><div><small>공급자</small><strong>{selected.supplier.name}</strong></div><div><small>정산금액</small><strong className="money">{krw(selected.total_amount)}</strong></div><div><small>정산</small><SettlementV2Status type="settlement" value={selected.settlement_status}/></div><div><small>세금계산서</small><SettlementV2Status type="invoice" value={selected.tax_invoice_status}/></div><div><small>입금</small><SettlementV2Status type="payment" value={selected.payment_status}/></div></div></div>
      <div className="settlement-v2-overview-row"><span>정산 기간</span>{isMerchant && !selected.is_demo && ['draft', 'revising'].includes(selected.settlement_status) ? <form className="settlement-v2-period-editor" onSubmit={saveSettlementPeriod}><label>시작일<input type="date" min={periodMonthStart} max={periodMonthEnd} value={periodForm.period_from} onChange={(event) => changePeriodField('period_from', event.target.value)} disabled={Boolean(pendingAction)} required/></label><span aria-hidden="true">~</span><label>종료일<input type="date" min={periodMonthStart} max={periodMonthEnd} value={periodForm.period_to} onChange={(event) => changePeriodField('period_to', event.target.value)} disabled={Boolean(pendingAction)} required/></label><button type="submit" className="primary" disabled={Boolean(pendingAction)}>{pendingAction === 'period' ? '저장 중...' : '기간 저장'}</button></form> : <strong>{selected.period_start} ~ {selected.period_end}</strong>}</div>
      <div className="settlement-v2-overview-row"><span>금액 구성</span><div className="settlement-v2-amounts"><div><small>공급가액</small><strong className="money">{krw(selected.supply_amount)}</strong></div><div><small>부가세</small><strong className="money">{krw(selected.vat_amount)}</strong></div><div><small>합계</small><strong className="money">{krw(selected.total_amount)}</strong></div></div></div>
      <div className="settlement-v2-overview-row"><span>입금 정보</span><div className="settlement-v2-account-summary"><span>은행 <strong>{selected.payment.bank_name || '미설정/확인 필요'}</strong></span><span>계좌번호 <strong>{selected.payment.account_number || '미설정/확인 필요'}</strong></span><span>예금주 <strong>{selected.payment.account_holder || '미설정/확인 필요'}</strong></span>{!isMerchant && <small>회사에서는 입금 정보를 조회만 할 수 있습니다.</small>}</div></div>

      <div className="settlement-v2-overview-row"><span>공급받는자 정보</span><dl className="settlement-v2-business"><div><dt>상호</dt><dd>{profileRecipient.name || '확인 필요'}</dd></div><div><dt>사업자번호</dt><dd>{profileRecipient.biz_reg_no || '확인 필요'}</dd></div><div><dt>종사업장번호</dt><dd>{profileRecipient.branch_no || '해당 없음'}</dd></div><div><dt>대표자명</dt><dd>{profileRecipient.representative_name || '확인 필요'}</dd></div><div><dt>주소</dt><dd>{profileRecipient.address || '확인 필요'}</dd></div><div><dt>업태</dt><dd>{profileRecipient.business_type || '확인 필요'}</dd></div><div><dt>종목</dt><dd>{profileRecipient.business_item || '확인 필요'}</dd></div><div><dt>세금계산서 이메일</dt><dd>{profileRecipient.tax_invoice_email || '확인 필요'}</dd></div></dl></div>
      {invoiceAvailable && <div className="settlement-v2-overview-row"><span>세금계산서 메타데이터</span><dl className="settlement-v2-business"><div><dt>작성일자</dt><dd>{selected.invoice?.written_at || '미확정'}</dd></div><div><dt>발행일시</dt><dd>{formatKoreanTimestamp(selected.invoice?.issued_at)}</dd></div><div><dt>승인번호</dt><dd>{selected.invoice?.approval_number || '미수신'}</dd></div></dl></div>}
      {selected.tax_invoice_status === 'failed' && <div className="settlement-v2-overview-row"><span>실패 사유</span><strong className="settlement-v2-error-text">{selected.invoice?.failed_reason || '확인 필요'}</strong></div>}
    </article>
    <div className="settlement-v2-tabs" role="tablist" aria-label="정산서 상세"><button id="settlement-evidence-tab" type="button" role="tab" aria-selected={detailTab === 'evidence'} aria-controls="settlement-evidence-panel" className={detailTab === 'evidence' ? 'active' : ''} onClick={() => setDetailTab('evidence')}>증빙 내역</button><button id="settlement-deposits-tab" type="button" role="tab" aria-selected={detailTab === 'deposits'} aria-controls="settlement-deposits-panel" className={detailTab === 'deposits' ? 'active' : ''} onClick={() => setDetailTab('deposits')}>입금/이체 내역</button></div>
    {detailTab === 'evidence' && <article id="settlement-evidence-panel" aria-labelledby="settlement-evidence-tab" role="tabpanel" className="panel"><div className="panel-title"><div><h3>해당 정산 기간 사용 내역</h3><p className="panel-note">{evidenceLoading ? '사용 내역을 불러오는 중입니다.' : `${selected.period_start} ~ ${selected.period_end} · ${evidenceRows.length}건 · 합계 ${krw(evidenceTotal)}`}</p></div></div><div className="table-wrap"><table className="settlement-v2-evidence-table"><thead><tr>{merchantCanEditTransactions && <th>관리</th>}<th>거래 날짜</th><th>거래 시간</th><th>이름</th><th>부서</th><th>팀</th><th>사번</th><th>구분</th><th>내역</th><th className="money">공급가액</th><th className="money">부가세</th><th className="money">합계</th><th className="transaction-code">거래번호</th></tr></thead><tbody>{evidenceRows.map((row) => { const transactionDateTime = formatKoreanDateTimeParts(row.created_at); return <tr key={row.id} className={row.cancelled || row.kind !== 'spend' ? 'settlement-v2-cancelled-row' : undefined}>{merchantCanEditTransactions && <td>{canMerchantCancelTransaction(selected, row) ? <button type="button" className="ghost" disabled={Boolean(pendingAction)} aria-label={`${row.employee_name} ${transactionDateTime.date} 거래 취소`} onClick={() => { setCancelTarget(row); setCancelReason(''); setActionError(''); setDialog('cancel-transaction'); }}>거래 취소</button> : <span className="muted">{row.cancelled ? '취소됨' : '-'}</span>}</td>}<td>{transactionDateTime.date}</td><td>{transactionDateTime.time}</td><td>{row.employee_name}</td><td>{departmentParts(row.department).departmentName || '-'}</td><td>{departmentParts(row.department).teamName || '-'}</td><td>{row.employee_no || '-'}</td><td>{row.kind === 'spend' ? `${row.pay_type === 'subsidized' ? '보조금' : '장부'}${row.cancelled ? ' (취소됨)' : ''}` : row.kind === 'refund' ? '환불' : '취소'}</td><td>{row.item}{row.kind !== 'spend' && row.cancel_reason ? ` · 사유: ${row.cancel_reason}` : ''}</td><td className="money">{krw(row.supply_amount)}</td><td className="money">{krw(row.vat_amount)}</td><td className="money">{krw(row.total_amount)}</td><td className="transaction-code">{row.tx_code || '-'}</td></tr>; })}</tbody></table></div>{evidenceRows.length === 0 && <SettlementV2Empty text={evidenceLoading ? '사용 내역을 불러오는 중입니다' : '해당 정산 기간의 사용 내역이 없습니다'} />}</article>}
    {detailTab === 'deposits' && <article id="settlement-deposits-panel" aria-labelledby="settlement-deposits-tab" role="tabpanel" className="panel"><div className="panel-title"><div><h3>입금 내역 (금액: {krw(depositedAmount)})</h3><p className="panel-note">입금 계좌와 이체 내역입니다.{!isMerchant && ' 회사 관리자는 조회만 할 수 있습니다.'}</p></div></div><div className="settlement-v2-account"><span>은행 <strong>{selected.payment.bank_name || '미설정/확인 필요'}</strong></span><span>계좌번호 <strong>{selected.payment.account_number || '미설정/확인 필요'}</strong></span><span>예금주 <strong>{selected.payment.account_holder || '미설정/확인 필요'}</strong></span></div><div className="table-wrap"><table><thead><tr><th>거래 일시</th><th className="money">입금액(원)</th><th>적요</th></tr></thead><tbody>{depositRows.map((row, index) => <tr key={`${row[0]}-${index}`}><td>{row[0]}</td><td className="money">{krw(row[1])}</td><td>{row[2]}</td></tr>)}</tbody></table></div>{depositRows.length === 0 && <SettlementV2Empty />}</article>}
    {dialog === 'cancel-transaction' && cancelTarget && <div className="modal-backdrop" onClick={closeDialog}><section ref={dialogRef} className="invite-modal mock-tax-modal" role="dialog" aria-modal="true" aria-labelledby="settlement-cancel-dialog-title" onClick={(event) => event.stopPropagation()} onKeyDown={handleDialogKeyDown}><div className="modal-head"><div><span className="eyebrow">CANCEL</span><h2 id="settlement-cancel-dialog-title">거래 취소</h2></div><button type="button" className="ghost" aria-label="닫기" onClick={closeDialog} disabled={Boolean(pendingAction)}><X size={18}/></button></div><p className="panel-note">{cancelTarget.employee_name} · {formatKoreanTimestamp(cancelTarget.created_at)} · {cancelTarget.item} · {krw(cancelTarget.total_amount)}</p><p className="panel-note">취소하면 이 거래가 정산 금액에서 빠지고 직원의 식대 한도도 되돌아갑니다. 취소한 거래는 되살릴 수 없으니 확인 후 진행해 주세요.</p>{actionError && <div className="alert error" role="alert">{actionError}</div>}<form className="form" onSubmit={cancelSettlementTransaction}><label>취소 사유<textarea rows="3" maxLength="300" value={cancelReason} onChange={(event) => setCancelReason(event.target.value)} disabled={Boolean(pendingAction)} required autoFocus/></label><div className="actions"><button type="button" className="ghost" onClick={closeDialog} disabled={Boolean(pendingAction)}>닫기</button><button type="submit" className="primary" disabled={!cancelReason.trim() || Boolean(pendingAction)}>{pendingAction === 'cancel-transaction' ? '취소 처리 중...' : '이 거래 취소'}</button></div></form></section></div>}
    {dialog === 'dispute' && <div className="modal-backdrop" onClick={closeDialog}><section ref={dialogRef} className="invite-modal mock-tax-modal" role="dialog" aria-modal="true" aria-labelledby="settlement-dispute-dialog-title" onClick={(event) => event.stopPropagation()} onKeyDown={handleDialogKeyDown}><div className="modal-head"><div><span className="eyebrow">DISPUTE</span><h2 id="settlement-dispute-dialog-title">정산 내용 이의 제기</h2></div><button type="button" className="ghost" aria-label="닫기" onClick={closeDialog} disabled={Boolean(pendingAction)}><X size={18}/></button></div><p className="panel-note">업체가 확인하고 수정할 수 있도록 금액 또는 내역의 문제를 구체적으로 입력해 주세요.</p>{actionError && <div className="alert error" role="alert">{actionError}</div>}<form className="form" onSubmit={disputeSettlement}><label>이의 제기 사유<textarea rows="5" maxLength="1000" value={disputeReason} onChange={(event) => setDisputeReason(event.target.value)} disabled={Boolean(pendingAction)} required autoFocus/></label><div className="actions"><button type="button" className="ghost" onClick={closeDialog} disabled={Boolean(pendingAction)}>취소</button><button type="submit" className="primary" disabled={!disputeReason.trim() || Boolean(pendingAction)}>{pendingAction === 'dispute' ? '제출 중...' : '정산 내용 이의 제기'}</button></div></form></section></div>}
    {dialog === 'payment' && <div className="modal-backdrop" onClick={closeDialog}><section ref={dialogRef} className="invite-modal mock-tax-modal" role="dialog" aria-modal="true" aria-labelledby="settlement-payment-dialog-title" onClick={(event) => event.stopPropagation()} onKeyDown={handleDialogKeyDown}><div className="modal-head"><div><span className="eyebrow">PAYMENT</span><h2 id="settlement-payment-dialog-title">입금 내역 등록</h2></div><button type="button" className="ghost" aria-label="닫기" onClick={closeDialog} disabled={Boolean(pendingAction)}><X size={18}/></button></div><p className="panel-note">서버에 실제 입금 내역을 등록합니다. 현재 입금액 {krw(depositedAmount)}, 남은 금액 {krw(Math.max(0, selected.total_amount - depositedAmount))}</p>{actionError && <div className="alert error" role="alert" aria-live="assertive">{actionError}</div>}<form className="form" onSubmit={markPaid}><label>입금액(원)<input type="number" min="1" step="1" inputMode="numeric" value={paymentForm.amount} onChange={(event) => setPaymentForm((current) => ({ ...current, amount: event.target.value }))} disabled={Boolean(pendingAction)} required autoFocus/></label><label>입금자명<input value={paymentForm.depositor_name} onChange={(event) => setPaymentForm((current) => ({ ...current, depositor_name: event.target.value }))} disabled={Boolean(pendingAction)} required/></label><label>입금 일시<input type="datetime-local" value={paymentForm.deposited_at} onChange={(event) => setPaymentForm((current) => ({ ...current, deposited_at: event.target.value }))} disabled={Boolean(pendingAction)} required/></label><label>메모 (선택)<textarea rows="3" value={paymentForm.memo} onChange={(event) => setPaymentForm((current) => ({ ...current, memo: event.target.value }))} disabled={Boolean(pendingAction)}/></label><dl className="settlement-v2-business settlement-v2-dialog-business" aria-label="입금 등록 내용 검토"><div><dt>정산 기간</dt><dd>{selected.period_start} ~ {selected.period_end}</dd></div><div><dt>등록 금액</dt><dd>{krw(Number(paymentForm.amount) || 0)}</dd></div><div><dt>입금자</dt><dd>{paymentForm.depositor_name || '확인 필요'}</dd></div><div><dt>입금 일시</dt><dd>{paymentForm.deposited_at || '확인 필요'}</dd></div></dl><div className="modal-actions"><button type="button" className="ghost" onClick={closeDialog} disabled={Boolean(pendingAction)}>취소</button><button type="submit" className="primary" disabled={Boolean(pendingAction)}>{pendingAction === 'paid' ? '등록 중...' : '입금 등록'}</button></div></form></section></div>}
    {dialog && !['payment', 'dispute', 'cancel-transaction'].includes(dialog) && <div className="modal-backdrop" onClick={closeDialog}><section ref={dialogRef} className="invite-modal mock-tax-modal" role="dialog" aria-modal="true" aria-labelledby="settlement-v2-dialog-title" onClick={(event) => event.stopPropagation()} onKeyDown={handleDialogKeyDown}><div className="modal-head"><div><span className="eyebrow">TAX INVOICE · POPBILL</span><h2 id="settlement-v2-dialog-title">{isMerchant ? '세금계산서 발행' : '정산 내용 확인 및 세금계산서 발급 요청'}</h2></div><button type="button" className="ghost" aria-label="닫기" onClick={closeDialog} autoFocus><X size={18}/></button></div><div className="alert warning">실제 세금계산서 발행 또는 발급 요청입니다. 표시된 사업자 정보와 금액을 확인해 주세요.</div><div className="mock-invoice-parties"><article><span>공급자</span><strong>{selected.supplier.name}</strong><small>{selected.supplier.biz_reg_no || '사업자번호 확인 필요'} · {selected.supplier.representative_name || '대표자 확인 필요'}</small></article><article><span>공급받는자</span><strong>{profileRecipient.name || '확인 필요'}</strong><small>{profileRecipient.biz_reg_no || '사업자번호 확인 필요'} · {profileRecipient.representative_name || '대표자 확인 필요'}</small></article></div><dl className="settlement-v2-business settlement-v2-dialog-business"><div><dt>상호</dt><dd>{profileRecipient.name || '확인 필요'}</dd></div><div><dt>사업자등록번호</dt><dd>{profileRecipient.biz_reg_no || '확인 필요'}</dd></div><div><dt>종사업장번호</dt><dd>{profileRecipient.branch_no || '해당 없음'}</dd></div><div><dt>대표자</dt><dd>{profileRecipient.representative_name || '확인 필요'}</dd></div><div><dt>사업장 주소</dt><dd>{profileRecipient.address || '확인 필요'}</dd></div><div><dt>업태</dt><dd>{profileRecipient.business_type || '확인 필요'}</dd></div><div><dt>종목</dt><dd>{profileRecipient.business_item || '확인 필요'}</dd></div><div><dt>수신 이메일</dt><dd>{profileRecipient.tax_invoice_email || '확인 필요'}</dd></div></dl><div className="table-wrap"><table><thead><tr><th>품목</th><th className="money">공급가액</th><th className="money">부가세</th><th className="money">합계</th><th>작성일자</th></tr></thead><tbody><tr><td>{selected.period_start.slice(0, 7)} 식대(월합계)</td><td className="money">{krw(selected.supply_amount)}</td><td className="money">{krw(selected.vat_amount)}</td><td className="money">{krw(selected.total_amount)}</td><td>{selected.period_end || '미확정'}</td></tr></tbody></table></div>{!isMerchant && <fieldset className="settlement-v2-confirmations"><legend>확정 전 필수 확인</legend>{['정산 기간과 정산금액을 확인했습니다.', '공급받는자 사업자 정보와 수신 이메일을 확인했습니다.', '정산 확정과 세금계산서 발급 요청이 동시에 처리됨에 동의합니다.'].map((label, index) => <label key={label}><input type="checkbox" checked={confirmChecks[index]} onChange={(event) => setConfirmChecks((current) => current.map((value, currentIndex) => currentIndex === index ? event.target.checked : value))}/><span>{label}</span></label>)}</fieldset>}<div className="modal-actions"><button type="button" className="ghost" onClick={closeDialog}>닫기</button><button type="button" className="primary" onClick={confirmInvoiceAction} disabled={Boolean(pendingAction) || (!isMerchant && (!recipientReady || !confirmChecks.every(Boolean)))}>{isMerchant ? '발행 요청' : '정산 내용 확인 및 세금계산서 발급 요청'}</button></div></section></div>}
  </AdminPage>;
}

function MerchantSettlementScreen({ token }) {
  return <SettlementV2Screen viewer="merchant" token={token} />;
}

function CompanySettlementScreen({ token, company, onCompanyInfo }) {
  return <SettlementV2Screen viewer="company" token={token} companyProfile={company} onCompanyInfo={onCompanyInfo} />;
}

function SettlementEvidencePanel({ settlementRows, token }) {
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [kind, setKind] = useState('전체');
  const [type, setType] = useState('전체');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);
  const evidenceRecords = settlementRows
    .filter((row) => !row.is_demo && ['issued', 'nts_sending', 'nts_accepted'].includes(row.tax_invoice_status))
    .map(settlementV2Evidence);
  const evidenceYears = [...new Set([String(new Date().getFullYear()), ...evidenceRecords.map((row) => row.writtenAt.slice(0, 4))])].sort().reverse();
  const rows = evidenceRecords.filter((row) => row.writtenAt.startsWith(year) && (kind === '전체' || row.kind === kind) && (type === '전체' || row.type === type));

  async function downloadVatReference() {
    if (downloading) return;
    setNotice(''); setError('');
    if (rows.length === 0) {
      setError('현재 조회 조건에 다운로드할 증빙 내역이 없습니다.');
      return;
    }
    setDownloading(true);
    try {
      const { blob, disposition } = await apiFileFetch(
        `/admin/merchant/settlements/evidence/export?year=${encodeURIComponent(year)}`,
        token,
      );
      saveBlob(blob, responseFilename(disposition, `부가가치세_신고_참고자료_${year}.xlsx`));
      setNotice(`${year}년 부가가치세 신고 참고자료를 다운로드했습니다.`);
    } catch (downloadError) {
      setError(downloadError.message);
    } finally { setDownloading(false); }
  }

  return <section id="tax-invoice-evidence-panel" role="tabpanel" aria-labelledby="tax-invoice-evidence-tab">
    {notice && <div className="alert success" role="status" aria-live="polite">{notice}</div>}
    {error && <div className="alert error" role="alert" aria-live="assertive">{error}</div>}
    <article className="panel"><div className="settlement-v2-evidence-head"><div className="settlement-v2-evidence-filters"><label>조회기간<select value={year} onChange={(event) => { setYear(event.target.value); setNotice(''); setError(''); }}>{evidenceYears.map((value) => <option key={value}>{value}</option>)}</select></label><label>증빙 구분<select value={kind} onChange={(event) => { setKind(event.target.value); setNotice(''); setError(''); }}><option>전체</option><option>매출</option><option>매입</option></select></label><label>증빙 유형<select value={type} onChange={(event) => { setType(event.target.value); setNotice(''); setError(''); }}><option>전체</option><option>세금계산서</option><option>현금영수증</option><option>카드</option></select></label></div><button type="button" className="primary" disabled={downloading} onClick={downloadVatReference}><Download size={16}/> {downloading ? '엑셀 생성 중...' : '부가가치세 신고 참고자료 엑셀 다운로드'}</button></div><div className="settlement-v2-guide"><span>· 조회기간은 각 증빙의 작성일자 기준입니다.</span><span>· 국세청 부가가치세 신고 참고자료로써 증빙내역을 표시합니다. 상세는 매출 정산에서 확인해 주세요.</span></div><div className="table-wrap"><table><thead><tr><th>증빙 구분</th><th>품목명</th><th>증빙 유형</th><th>공급받는자</th><th>발급수단(사업자)번호</th><th className="money">공급가액</th><th className="money">부가세</th><th className="money">총액</th><th>작성일자</th><th>승인번호</th><th>승인일자</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><SettlementV2Status value={row.kind}/></td><td>{row.item}</td><td>{row.type}</td><td>{row.recipient}</td><td>{row.bizNo}</td><td className="money">{krw(row.supply)}</td><td className="money">{krw(row.vat)}</td><td className="money">{krw(row.total)}</td><td>{row.writtenAt}</td><td>{row.approvalNo}</td><td>{row.approvedAt}</td></tr>)}</tbody></table></div>{rows.length === 0 && <SettlementV2Empty text="증빙 내역이 없습니다"/>}</article>
  </section>;
}

function MerchantTaxInvoiceScreen({ token, initialTab = 'issue' }) {
  const { rows: loadedItems, error: loadError, warning: loadWarning, loading, reload } = useSettlementV2Rows(token, true);
  const items = loadedItems ?? [];
  const [notice, setNotice] = useState('');
  const [activeTab, setActiveTab] = useState(initialTab);
  const [issueError, setIssueError] = useState('');
  const [pendingId, setPendingId] = useState('');
  async function mutate(id, action) {
    if (pendingId) return;
    setPendingId(id); setIssueError(''); setNotice('');
    try {
      await apiFetch(`/admin/merchant/settlements/${encodeURIComponent(id)}/tax-invoice/${action}`, token, { method: 'POST', body: '{}' });
      setNotice(action === 'issue'
        ? '세금계산서 발행 요청을 처리했습니다. 결과가 불명확하거나 처리 중이면 상태 새로고침으로 확인해 주세요.'
        : '팝빌과 국세청 처리 상태를 새로고침했습니다.');
      reload();
    } catch (mutationError) {
      setIssueError(mutationError.code === 'POPBILL_RECONCILIATION_REQUIRED'
        ? '발행 결과가 불명확합니다. 중복 발행하지 말고 상태 새로고침으로 팝빌 결과를 확인해 주세요.'
        : mutationError.message);
      reload();
    } finally { setPendingId(''); }
  }
  function handleTabKeyDown(event) {
    let nextTab = null;
    if (event.key === 'Home') nextTab = 'issue';
    else if (event.key === 'End') nextTab = 'evidence';
    else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      nextTab = activeTab === 'issue' ? 'evidence' : 'issue';
    }
    if (!nextTab) return;
    event.preventDefault();
    setActiveTab(nextTab);
    event.currentTarget.parentElement
      ?.querySelector(`#tax-invoice-${nextTab}-tab`)
      ?.focus();
  }
  return <AdminPage title="증빙 내역" description="발행 관리부터 완료된 증빙 조회까지 한곳에서 처리합니다." showHeader={false} preview={false} className="merchant-regular-weight merchant-open-table">
    {loadError && <div className="alert error" role="alert">{loadError} <button type="button" className="ghost" onClick={reload} disabled={loading}>다시 시도</button></div>}
    {loadWarning && <div className="alert warning" role="alert">{loadWarning} <button type="button" className="ghost" onClick={reload} disabled={loading}>다시 시도</button></div>}
    {issueError && <div className="alert error" role="alert">{issueError} <button type="button" className="ghost" onClick={reload} disabled={loading || Boolean(pendingId)}>다시 시도</button></div>}
    {notice && <div className="alert success" role="status" aria-live="polite">{notice}</div>}
    <div className="settlement-v2-tabs" role="tablist" aria-label="세금계산서 관리">
      <button id="tax-invoice-issue-tab" type="button" role="tab" aria-selected={activeTab === 'issue'} aria-controls="tax-invoice-issue-panel" tabIndex={activeTab === 'issue' ? 0 : -1} className={activeTab === 'issue' ? 'active' : ''} onKeyDown={handleTabKeyDown} onClick={() => setActiveTab('issue')}>발행 관리</button>
      <button id="tax-invoice-evidence-tab" type="button" role="tab" aria-selected={activeTab === 'evidence'} aria-controls="tax-invoice-evidence-panel" tabIndex={activeTab === 'evidence' ? 0 : -1} className={activeTab === 'evidence' ? 'active' : ''} onKeyDown={handleTabKeyDown} onClick={() => setActiveTab('evidence')}>발행 완료·증빙 내역</button>
    </div>
    {activeTab === 'issue' && <article id="tax-invoice-issue-panel" role="tabpanel" aria-labelledby="tax-invoice-issue-tab" className="panel">{loadedItems === null ? <SettlementV2Empty text="세금계산서 내역을 불러오는 중입니다"/> : <><div className="table-wrap"><table><thead><tr><th>정산월</th><th>업체명</th><th className="money">공급가액</th><th className="money">부가세</th><th>상태</th><th>처리</th></tr></thead><tbody>{items.map((item) => { const legal = canMerchantIssue(item); const refreshable = canRefreshInvoiceStatus(item); return <tr key={item.id}><td>{item.period_start.slice(0, 7)}</td><td><strong>{item.recipient.name || '확인 필요'}</strong></td><td className="money">{krw(item.supply_amount)}</td><td className="money">{krw(item.vat_amount)}</td><td><SettlementV2Status type="invoice" value={item.tax_invoice_status}/></td><td><div className="row-actions">{legal && <button type="button" className="ghost" disabled={Boolean(pendingId)} onClick={() => mutate(item.id, 'issue')}>발행</button>}{refreshable && <button type="button" className="ghost" disabled={Boolean(pendingId)} onClick={() => mutate(item.id, 'refresh-status')}><RefreshCw size={14}/> 상태 새로고침</button>}{!legal && !refreshable && <span className="panel-note">처리 불가</span>}</div></td></tr>; })}</tbody></table></div>{items.length === 0 && <SettlementV2Empty />}</>}</article>}
    {activeTab === 'issue' && <MerchantPrepurchaseTaxInvoices request={(path, options) => apiFetch(path, token, options)}/>}
    {activeTab === 'evidence' && <SettlementEvidencePanel settlementRows={items} token={token} />}
  </AdminPage>;
}
function MerchantPrepurchaseScreen({ token, onChanged, refreshVersion }) {
  const [items, setItems] = useState([]);
  const [loadState, setLoadState] = useState('loading');
  const [loadError, setLoadError] = useState('');
  const [chargeError, setChargeError] = useState('');
  const [notice, setNotice] = useState('');
  const [chargeItem, setChargeItem] = useState(null);
  const [chargeForm, setChargeForm] = useState({ quantity: '', unit_price: '' });
  const [chargeTouched, setChargeTouched] = useState({ quantity: false, unit_price: false });
  const [charging, setCharging] = useState(false);
  const chargeRequestKeyRef = useRef(null);
  const chargeTriggerRef = useRef(null);
  const quantityInputRef = useRef(null);
  const readGenerationRef = useRef(0);

  async function loadPrepurchaseItems(signal) {
    const generation = ++readGenerationRef.current;
    setLoadState('loading');
    setLoadError('');
    try {
      const data = await apiFetch('/admin/merchant/prepurchases', token, signal ? { signal } : {});
      if (signal?.aborted || generation !== readGenerationRef.current) return;
      setItems(prepurchaseItems(data));
      setLoadState('loaded');
    } catch (error) {
      if (error.name === 'AbortError' || signal?.aborted || generation !== readGenerationRef.current) return;
      setLoadError(error.message);
      setLoadState('failed');
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    loadPrepurchaseItems(controller.signal);
    return () => {
      controller.abort();
      readGenerationRef.current += 1;
    };
  }, [token, refreshVersion]);

  useEffect(() => {
    if (chargeItem) quantityInputRef.current?.focus();
  }, [chargeItem]);

  useEffect(() => {
    if (!chargeItem) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && !charging) {
        event.preventDefault();
        closeCharge();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [chargeItem, charging]);

  function closeCharge(eventOrForce) {
    const force = eventOrForce === true;
    if (charging && !force) return;
    setChargeItem(null);
    setChargeError('');
    chargeRequestKeyRef.current = null;
    window.requestAnimationFrame(() => chargeTriggerRef.current?.focus());
  }

  function openCharge(item, trigger) {
    setNotice('');
    setChargeError('');
    chargeTriggerRef.current = trigger;
    chargeRequestKeyRef.current = crypto.randomUUID();
    setChargeItem(item);
    setChargeForm({ quantity: '', unit_price: item.unit_price == null ? '' : String(item.unit_price) });
    setChargeTouched({ quantity: false, unit_price: false });
  }

  function updateChargeField(field, value) {
    setChargeForm((form) => {
      if (form[field] === value) return form;
      chargeRequestKeyRef.current = crypto.randomUUID();
      return { ...form, [field]: value };
    });
    setChargeTouched((touched) => ({ ...touched, [field]: true }));
  }

  async function submitCharge(event) {
    event.preventDefault();
    if (!chargeItem || !chargeRequestKeyRef.current || charging || prepurchaseChargeInvalid(chargeForm.quantity, chargeForm.unit_price)) {
      setChargeTouched({ quantity: true, unit_price: true });
      return;
    }
    setCharging(true);
    setChargeError('');
    setNotice('');
    try {
      await apiFetch(`/admin/merchant/companies/${encodeURIComponent(chargeItem.company_id)}/prepurchases`, token, {
        method: 'POST',
        body: JSON.stringify(prepurchaseChargePayload(chargeForm.quantity, chargeForm.unit_price, chargeRequestKeyRef.current)),
      });
      setCharging(false);
      closeCharge(true);
      setNotice('선구매 수량을 충전했어요.');
      await Promise.all([loadPrepurchaseItems(), onChanged?.()]);
    } catch (error) {
      const ambiguous = !error.status || error.status >= 500;
      setChargeError(ambiguous
        ? `${error.message} 충전 처리 상태가 불명확할 수 있습니다. 같은 요청을 안전하게 다시 시도할 수 있습니다.`
        : error.message);
    } finally {
      setCharging(false);
    }
  }

  const displayNumber = (value, suffix = '') => value == null ? '-' : `${Number(value).toLocaleString('ko-KR')}${suffix}`;
  const displayDate = (value) => {
    if (!value) return '-';
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleString('ko-KR');
  };
  const amount = prepurchaseChargeTotal(chargeForm.quantity, chargeForm.unit_price);
  const invalidCharge = prepurchaseChargeInvalid(chargeForm.quantity, chargeForm.unit_price);
  const quantityValue = Number(chargeForm.quantity);
  const unitPriceValue = Number(chargeForm.unit_price);
  const quantityInvalid = !Number.isInteger(quantityValue) || quantityValue <= 0 || quantityValue > PREPURCHASE_MAX_QUANTITY;
  const unitPriceInvalid = !Number.isInteger(unitPriceValue) || unitPriceValue <= 0 || unitPriceValue > PREPURCHASE_MAX_UNIT_PRICE;

  return <AdminPage title={null} description="선구매 계약 업체의 구매 및 잔여 수량을 관리합니다." preview={false} className="prepurchase-page merchant-regular-weight merchant-open-table">
    <article className="panel prepurchase-panel">
      {loadState === 'failed' && <div className="alert error" role="alert">{loadError} <button type="button" className="ghost" onClick={() => loadPrepurchaseItems()} disabled={charging}>다시 시도</button></div>}
      {notice && <div className="alert success" role="status">{notice}</div>}
      {loadState === 'loading' ? <p className="empty-state" role="status">선구매 내역을 불러오는 중입니다.</p> : loadState === 'loaded' && (items.length === 0 ? <p className="empty-state">선구매 계약이 설정된 업체가 없습니다.</p> : <div className="table-wrap prepurchase-table-wrap"><table><thead><tr><th>업체명</th><th>최근 구매일</th><th>구매 수량</th><th>단가</th><th>잔여량</th><th>충전 버튼</th></tr></thead><tbody>{items.map((item) => <tr key={item.merchant_company_id}><td><strong>{item.company_name}</strong></td><td>{displayDate(item.latest_purchase_at)}</td><td className="money">{displayNumber(item.purchase_quantity)}</td><td className="money">{item.unit_price == null ? '-' : krw(item.unit_price)}</td><td className="money">{displayNumber(item.remaining_quantity)}</td><td><button type="button" className="primary prepurchase-charge-button" onClick={(event) => openCharge(item, event.currentTarget)}>충전</button></td></tr>)}</tbody></table></div>)}
    </article>
    <MerchantPrepurchaseRefunds request={(path, options) => apiFetch(path, token, options)} onChanged={() => { loadPrepurchaseItems(); onChanged?.(); }}/>
    {chargeItem && <div className="modal-backdrop prepurchase-modal-backdrop" onClick={closeCharge}>
      <section className="invite-modal prepurchase-charge-modal merchant-regular-weight" role="dialog" aria-modal="true" aria-labelledby="prepurchase-charge-title" aria-describedby="prepurchase-charge-description" onClick={(event) => event.stopPropagation()}>
        <div className="panel-title"><div><h2 id="prepurchase-charge-title">충전</h2><p id="prepurchase-charge-description" className="panel-note">{chargeItem.company_name}의 충전 수량과 단가를 입력해 주세요.</p></div><button type="button" className="ghost icon-button" aria-label="닫기" onClick={closeCharge} disabled={charging}><X size={20}/></button></div>
        {chargeError && <div className="alert error" role="alert">{chargeError}</div>}
        <form className="prepurchase-charge-form" onSubmit={submitCharge}>
          <label>잔여량<input value={displayNumber(chargeItem.remaining_quantity)} readOnly /></label>
          <label>구매 수량<input ref={quantityInputRef} type="number" inputMode="numeric" min="1" max={PREPURCHASE_MAX_QUANTITY} step="1" value={chargeForm.quantity} onChange={(event) => updateChargeField('quantity', event.target.value)} onBlur={() => setChargeTouched((value) => ({ ...value, quantity: true }))} aria-invalid={chargeTouched.quantity && quantityInvalid} aria-describedby="prepurchase-quantity-help" required /><span id="prepurchase-quantity-help" className={chargeTouched.quantity && quantityInvalid ? 'prepurchase-field-error' : 'panel-note'}>{chargeTouched.quantity && quantityInvalid ? '구매 수량은 1 이상 1,000,000 이하의 정수여야 합니다.' : '1 이상 1,000,000 이하의 정수를 입력하세요.'}</span></label>
          <label>단가<input type="number" inputMode="numeric" min="1" max={PREPURCHASE_MAX_UNIT_PRICE} step="1" value={chargeForm.unit_price} onChange={(event) => updateChargeField('unit_price', event.target.value)} onBlur={() => setChargeTouched((value) => ({ ...value, unit_price: true }))} aria-invalid={chargeTouched.unit_price && unitPriceInvalid} aria-describedby="prepurchase-unit-price-help" required /><span id="prepurchase-unit-price-help" className={chargeTouched.unit_price && unitPriceInvalid ? 'prepurchase-field-error' : 'panel-note'}>{chargeTouched.unit_price && unitPriceInvalid ? '단가는 1원 이상 10,000,000원 이하의 정수여야 합니다.' : '1원 이상 10,000,000원 이하의 정수를 입력하세요.'}</span></label>
          <label>금액<input value={krw(amount)} readOnly /></label>
          <button className="primary" disabled={charging || invalidCharge}>{charging ? '충전 중...' : '충전'}</button>
        </form>
      </section>
    </div>}
  </AdminPage>;
}
// Where the company's admin account stands: no invitation yet, mailed and waiting, or signed up.
function companyInviteState(item) {
  const status = item.invite?.status;
  if (status === 'accepted' || status === 'claimed') return { key: 'joined', label: '가입 완료' };
  if (status === 'pending') return { key: 'pending', label: item.invite?.email_send_status === 'failed' ? '전송 실패' : '초대 대기' };
  if (status) return { key: 'none', label: '초대 만료' };
  return { key: 'none', label: '초대 전' };
}

// The invitation is a text message: ask which mobile it goes to (the contact number on file is
// filled in and can be corrected), then send. Cancel sends nothing.
function askInvitePhone(company, again, send) {
  const typed = window.prompt(`${company.name ?? '이 업체'} 담당자에게 초대 문자를 ${again ? '다시 ' : ''}보낼까요?\n\n받을 휴대폰 번호를 확인해 주세요. 확인을 누르면 문자가 바로 나가요.`, formatMobile(company.contact_phone ?? ''));
  if (typed === null) return;
  if (!isMobileNumber(typed)) { window.alert('휴대폰 번호를 010으로 시작하는 숫자로 입력해 주세요.'); return; }
  send(mobileDigits(typed));
}

// One screen for the restaurant's companies: add a company, invite its admin, open the
// contract, end it or delete it. (업체 추가 used to be a separate tab.)
function MerchantCompanyListScreen({ items, onDetail, onCompanyAction, busy, invite }) {
  const [adding, setAdding] = useState(false);
  const form = invite?.form ?? { name: '', contact_email: '', contact_phone: '' };
  const setField = (key) => (event) => invite?.setForm((current) => ({ ...current, [key]: event.target.value }));
  return <AdminPage title={null} description="연결 업체의 회사정보와 계약설정을 확인하고, 업체 담당자를 초대합니다. 계약 해지와 삭제는 상세에서 할 수 있어요." preview={false} className="company-list-page merchant-regular-weight merchant-open-table">
    <article className="panel">
      <div className="company-list-head">
        <span className="badge">{items.length}곳</span>
        <button type="button" className={adding ? 'ghost' : 'primary'} aria-expanded={adding} onClick={() => setAdding((open) => !open)}>{adding ? '닫기' : '업체 추가'}</button>
      </div>
      {adding && <form className="product-form company-add-form" aria-label="업체 추가" onSubmit={async (event) => { if (await invite?.onCreate(event)) setAdding(false); }}>
        <input value={form.name} onChange={setField('name')} placeholder="신규 회사명" aria-label="신규 회사명" required />
        <input type="email" value={form.contact_email} onChange={setField('contact_email')} placeholder="담당자 이메일 (필수)" aria-label="담당자 이메일" required />
        <input type="tel" value={form.contact_phone} onChange={setField('contact_phone')} placeholder="담당자 휴대폰 번호 (필수, 010…)" aria-label="담당자 휴대폰 번호" required />
        <button className="primary" disabled={busy}>신규 생성 + 문자 초대</button>
        <p className="panel-note company-add-note">만들면 담당자 휴대폰으로 초대 문자가 바로 나가요. 이메일은 담당자의 로그인 아이디가 됩니다.</p>
      </form>}
      {items.length === 0 ? <p className="empty-state">연결된 업체가 없어요.</p> : <div className="table-wrap"><table><thead><tr><th>업체명</th><th>사업자등록번호</th><th>계약 유형</th><th>담당자 이메일</th><th>연락처</th><th>관리자 초대</th><th>관리</th></tr></thead><tbody>{items.map((item) => {
      const company = item.company ?? {};
      const subsidy = item.contract?.subsidy_enabled;
      const ended = item.status !== 'active';
      const invited = companyInviteState(item);
      const mail = company.contact_email ?? item.invite?.email;
      const link = invite?.linkOf?.(item.invite);
      return <tr key={item.id} className={ended ? 'company-row-ended' : ''}><td><strong>{company.name ?? '-'}</strong>{ended && <span className="badge company-ended-badge">{item.ended_at ? '계약 해지' : '이용 중지'}</span>}</td><td>{bizNoWithBranch(company)}</td><td><span className={`payment-type-badge ${subsidy ? 'subsidized' : item.contract?.prepurchase_enabled ? 'prepurchase' : 'ledger'}`}>{subsidy ? '보조금' : item.contract?.prepurchase_enabled ? '선구매' : '후불'}</span></td><td>{mail ?? '-'}</td><td>{company.contact_phone ?? '-'}</td><td><div className="company-row-actions company-invite-cell">
        <span className={`badge company-invite-badge ${invited.key}`}>{invited.label}</span>
        {!ended && invited.key === 'none' && <button type="button" className="ghost" disabled={busy} onClick={() => askInvitePhone(company, false, (phone) => invite?.onSend(item.company_id, phone))}>초대 보내기</button>}
        {!ended && invited.key === 'pending' && <button type="button" className="ghost" disabled={busy} onClick={() => askInvitePhone(company, true, (phone) => invite?.onSend(item.company_id, phone))}>재전송</button>}
        {!ended && invited.key === 'pending' && link && <button type="button" className="ghost" onClick={() => invite?.onShowLink({ link, companyName: company.name ?? '' })}>링크</button>}
      </div></td><td><div className="company-row-actions">
        <button type="button" className="ghost" onClick={() => onDetail(item)}>상세</button>
      </div></td></tr>;
    })}</tbody></table></div>}</article>
  </AdminPage>;
}
function LegacyTaxReviewPanel({ token }) {
  const pageSize = 50;
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState({ total: 0, has_more: false });
  const readGeneration = useRef(0);
  const sessionGeneration = useRef(0);
  const identityRef = useRef(token);
  identityRef.current = token;
  const current = (capture) => generationIsCurrent(capture, sessionGeneration.current, identityRef.current);

  async function loadReviews(signal, requestedOffset = offset) {
    const generation = ++readGeneration.current;
    const capture = captureGeneration(sessionGeneration.current, token, signal);
    setItems(null); setError('');
    try {
      const data = await apiFetch(`/admin/merchant/legacy-tax-reviews?limit=${pageSize}&offset=${requestedOffset}`, token, { signal });
      if (!current(capture) || generation !== readGeneration.current) return;
      setItems(data?.items ?? []);
      setPage({ total: Number(data?.total ?? 0), has_more: Boolean(data?.has_more) });
    } catch (loadError) {
      if (!current(capture) || loadError.name === 'AbortError' || generation !== readGeneration.current) return;
      setError(loadError.message); setItems([]); setPage({ total: 0, has_more: false });
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    loadReviews(controller.signal, offset);
    return () => { controller.abort(); readGeneration.current += 1; sessionGeneration.current += 1; };
  }, [token, offset]);
  useEffect(() => { setOffset(0); setItems(null); setPage({ total: 0, has_more: false }); setError(''); }, [token]);

  const pageNumber = Math.floor(offset / pageSize) + 1;
  const pageCount = Math.max(1, Math.ceil(page.total / pageSize));
  return <section className="panel merchant-product-tax-panel" aria-labelledby="legacy-tax-review-title">
    <div className="panel-title"><div><h3 id="legacy-tax-review-title">기존 결제 과세 검토</h3><p className="panel-note">읽기 전용 목록입니다. 동일한 결제 결과 알림이 재전송되면 서버가 상품·계약 분류를 검증해 원자적으로 완료합니다.</p></div><span className="badge">총 {page.total}건</span></div>
    {error && <div className="alert error" role="alert">{error}</div>}
    {items === null ? <p className="empty-state" role="status">검토 목록을 불러오는 중...</p> : items.length === 0 ? <p className="empty-state" role="status">대기 중인 기존 결제가 없습니다.</p> : <div className="merchant-product-tax-list">{items.map((item) => <article className="merchant-product-tax-row" key={item.inbox_id}>
      <div><strong>{item.product_name || item.provider_order_id}</strong><span>{item.provider_order_id} · {krw(item.amount)} · {item.payment_method}</span><span>현재 상품·계약 분류: {taxTypeMeta(item.suggested_tax_type).label}</span></div>
    </article>)}</div>}
    <nav className="pagination-controls" aria-label="기존 결제 검토 페이지"><button type="button" className="ghost" disabled={offset === 0 || items === null} onClick={() => setOffset((value) => Math.max(0, value - pageSize))}>이전</button><span>{pageNumber} / {pageCount} 페이지</span><button type="button" className="ghost" disabled={!page.has_more || items === null} onClick={() => setOffset((value) => value + pageSize)}>다음</button></nav>
  </section>;
}

function MerchantSupplierInfoScreen({ merchant, busy, onSave, onSettings, token }) {
  const emptyForm = { biz_reg_no: '', name: '', representative_name: '', address: '', business_type: '', business_item: '', owner_phone: '', tax_invoice_email: '', bank_name: '', account_number: '', account_holder: '' };
  const valuesFrom = (item) => Object.fromEntries(Object.keys(emptyForm).map((key) => [key, item?.[key] ?? '']));
  const [values, setValues] = useState(() => valuesFrom(merchant));
  const [draft, setDraft] = useState(() => valuesFrom(merchant));
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    const next = valuesFrom(merchant);
    setValues(next);
    setDraft(next);
    setEditing(false);
  }, [merchant]);

  const field = (key) => (event) => setDraft((current) => ({ ...current, [key]: event.target.value }));
  const beginEdit = () => { setDraft(values); setEditing(true); };
  const cancelEdit = () => { setDraft(values); setEditing(false); };
  async function save(event) {
    event.preventDefault();
    const updated = await onSave(draft);
    if (!updated) return;
    const next = valuesFrom(updated);
    setValues(next);
    setDraft(next);
    setEditing(false);
  }

  return <AdminPage
    title={null}
    description="세금계산서와 정산 상세에 사용할 식당 정보를 관리합니다."
    className="supplier-info-page"
    preview={false}
    actions={<button type="button" className="account-settings-button supplier-settings-button" onClick={onSettings} aria-label="관리자 정보 설정" title="관리자 정보 설정"><Settings size={20}/></button>}
  >
    <form className="panel supplier-info-card" onSubmit={save}>
      <div className="panel-title supplier-info-card-title">
        <div className="supplier-edit-actions">
          <button type="button" className="ghost supplier-capsule-button" onClick={beginEdit} disabled={editing || busy}>수정</button>
          <button type="button" className="ghost supplier-capsule-button" onClick={cancelEdit} disabled={!editing || busy}>취소</button>
          <button type="submit" className="primary supplier-capsule-button" disabled={!editing || busy}>{busy ? '저장 중' : '저장'}</button>
        </div>
      </div>
      <section className="supplier-info-section" aria-labelledby="supplier-business-info-title">
        <h3 id="supplier-business-info-title">사업자 정보</h3>
        <div className="supplier-info-fields">
          <label>사업자등록번호<input value={draft.biz_reg_no} onChange={field('biz_reg_no')} disabled={!editing} required /></label>
          <label>상호<input value={draft.name} onChange={field('name')} disabled={!editing} required /></label>
          <label>대표자<input value={draft.representative_name} onChange={field('representative_name')} disabled={!editing} /></label>
          <label>주소<input value={draft.address} onChange={field('address')} disabled={!editing} /></label>
          <label>업태<input value={draft.business_type} onChange={field('business_type')} disabled={!editing} /></label>
          <label>종목<input value={draft.business_item} onChange={field('business_item')} disabled={!editing} /></label>
          <label>담당 전화번호<input type="tel" autoComplete="tel" value={draft.owner_phone} onChange={field('owner_phone')} disabled={!editing} required /></label>
          <label className="wide">세금계산서 담당 이메일<input type="email" value={draft.tax_invoice_email} onChange={field('tax_invoice_email')} disabled={!editing} /></label>
        </div>
      </section>
      <section className="supplier-info-section supplier-deposit-section" aria-labelledby="supplier-deposit-info-title">
        <div>
          <h3 id="supplier-deposit-info-title">입금 정보</h3>
          <p className="panel-note">정산 상세에 표시할 선택 정보입니다.</p>
        </div>
        <div className="supplier-info-fields">
          <label>은행명<input value={draft.bank_name} onChange={field('bank_name')} disabled={!editing} maxLength={80} /></label>
          <label>계좌번호<input value={draft.account_number} onChange={field('account_number')} disabled={!editing} maxLength={80} /></label>
          <label>예금주<input value={draft.account_holder} onChange={field('account_holder')} disabled={!editing} maxLength={80} /></label>
        </div>
      </section>
    </form>
    <LegacyTaxReviewPanel key={`legacy-payments-${token}`} token={token}/>
    <SettlementDemoPanel key={`settlement-demo-${token}`} token={token} apiFetch={apiFetch} openDocumentInNewWindow={openDocumentInNewWindow} krw={krw}/>
  </AdminPage>;
}

function MerchantScreen({ section, companyItems, onCompanyDetail, onCompanyAction, companyInvite, onCompaniesChanged, merchant, busy, onSaveSupplier, onSettings, token, scopeId, prepurchaseRefreshVersion, recentPayments = null }) {
  if (section === 'main') return <DashboardView kind="merchant" token={token} scopeId={scopeId} recentPayments={recentPayments}/>;
  if (section === 'company-list') return <MerchantCompanyListScreen items={companyItems} onDetail={onCompanyDetail} onCompanyAction={onCompanyAction} busy={busy} invite={companyInvite} />;
  if (section === 'supplier-info') return <MerchantSupplierInfoScreen merchant={merchant} busy={busy} onSave={onSaveSupplier} onSettings={onSettings} token={token} />;
  if (section === 'prepurchase') return <MerchantPrepurchaseScreen token={token} onChanged={onCompaniesChanged} refreshVersion={prepurchaseRefreshVersion} />;
  if (section === 'settlement-evidence') return <MerchantTaxInvoiceScreen token={token} initialTab="evidence" />;
  const screens = {
    'settlements-by-company': MerchantSettlementScreen,
    'tax-invoices': MerchantTaxInvoiceScreen,
  };
  const Screen = screens[section];
  return Screen ? <Screen token={token} /> : null;
}

function CompanyUsagePeriod({ value, onChange, disabled, children }) {
  const maxYm = currentPeriodYm();
  const nextDisabled = disabled || value >= maxYm;
  return <div className="company-usage-period" aria-label="조회 월 선택">
    <button type="button" className="ghost" onClick={() => onChange(shiftPeriodYm(value, -1))} disabled={disabled} aria-label="이전 달">이전 달</button>
    <label><span className="sr-only">조회 월</span><input type="month" value={value} max={maxYm} onChange={(event) => event.target.value && onChange(event.target.value > maxYm ? maxYm : event.target.value)} disabled={disabled}/></label>
    <button type="button" className="ghost" onClick={() => onChange(shiftPeriodYm(value, 1))} disabled={nextDisabled} aria-label="다음 달">다음 달</button>
    {children}
  </div>;
}

function CompanyUsageState({ loading, error, retry }) {
  if (loading) return <p className="empty-state" role="status">이용 현황을 불러오는 중입니다.</p>;
  if (error) return <div className="alert error" role="alert">{error} <button type="button" className="ghost" onClick={retry}>다시 시도</button></div>;
  return null;
}

const dashColors = ['#4C8BF5', '#8CB5FA'];

function kstDateParts(date = new Date()) {
  return Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date).filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
}

function defaultDashboardPeriod(date = new Date()) {
  const { year, month, day } = kstDateParts(date);
  return { from: `${year}-${month}-01`, to: `${year}-${month}-${day}` };
}

function validDashboardDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function dashboardPeriodFromUrl() {
  const fallback = defaultDashboardPeriod();
  const params = new URLSearchParams(window.location.search);
  const from = params.get('from');
  const to = params.get('to');
  return validDashboardDate(from) && validDashboardDate(to) && from <= to ? { from, to } : fallback;
}

function dashNumber(value) {
  return value.toLocaleString('ko-KR');
}

function dashboardContractError() {
  return new Error('대시보드 응답 형식이 올바르지 않습니다. 다시 시도해 주세요.');
}

function assertDashboardObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw dashboardContractError();
  return value;
}

function assertDashboardKeys(value, expected) {
  const actual = Object.keys(value).sort();
  const keys = [...expected].sort();
  if (actual.length !== keys.length || actual.some((key, index) => key !== keys[index])) throw dashboardContractError();
}

function assertDashboardNumber(value, integer = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || (integer && !Number.isInteger(value))) throw dashboardContractError();
  return value;
}

function assertDashboardString(value) {
  if (typeof value !== 'string' || value.trim() === '') throw dashboardContractError();
  return value;
}

function mapDashboardSummary(payload) {
  const data = assertDashboardObject(payload);
  assertDashboardKeys(data, ['total_amount', 'total_amount_delta_pct', 'total_count', 'total_count_delta_pct', 'by_meal_type', 'top_companies_by_amount', 'top_companies_by_count', 'unit', 'series']);
  const totalAmount = assertDashboardNumber(data.total_amount, true);
  const totalCount = assertDashboardNumber(data.total_count, true);
  const delta = (value) => value === null ? null : assertDashboardNumber(value);
  if (!Array.isArray(data.by_meal_type) || !Array.isArray(data.top_companies_by_amount)
      || !Array.isArray(data.top_companies_by_count) || !Array.isArray(data.series)
      || !['day', 'week', 'month'].includes(data.unit)) throw dashboardContractError();
  const byMealType = data.by_meal_type.map((item) => {
    const row = assertDashboardObject(item);
    assertDashboardKeys(row, ['label', 'amount', 'count', 'ratio']);
    const ratio = assertDashboardNumber(row.ratio);
    if (ratio < 0 || ratio > 100) throw dashboardContractError();
    return {
      label: assertDashboardString(row.label),
      amount: assertDashboardNumber(row.amount, true),
      count: assertDashboardNumber(row.count, true),
      ratio,
    };
  });
  if (byMealType.length !== 2 || byMealType[0].label !== '중식' || byMealType[1].label !== '석식') throw dashboardContractError();
  const rankRows = (items, valueKey) => items.map((item) => {
    const row = assertDashboardObject(item);
    assertDashboardKeys(row, ['rank', 'name', valueKey]);
    return {
      rank: assertDashboardNumber(row.rank, true),
      name: assertDashboardString(row.name),
      [valueKey]: assertDashboardNumber(row[valueKey], true),
    };
  });
  const series = data.series.map((item) => {
    const row = assertDashboardObject(item);
    assertDashboardKeys(row, ['date', 'amount', 'count']);
    if (!validDashboardDate(row.date)) throw dashboardContractError();
    return { date: row.date, amount: assertDashboardNumber(row.amount, true), count: assertDashboardNumber(row.count, true) };
  });
  return {
    total_amount: totalAmount,
    total_amount_delta_pct: delta(data.total_amount_delta_pct),
    total_count: totalCount,
    total_count_delta_pct: delta(data.total_count_delta_pct),
    by_meal_type: byMealType,
    top_companies_by_amount: rankRows(data.top_companies_by_amount, 'amount'),
    top_companies_by_count: rankRows(data.top_companies_by_count, 'count'),
    unit: data.unit,
    series,
  };
}

function DashCardTitle({ children, Icon, tone }) {
  return <div className="dash-card-title"><span className={`dash-icon-badge dash-icon-${tone}`}><Icon size={19}/></span><h3>{children}</h3></div>;
}

function SummaryCard({ label, value, delta, money = false, Icon, tone }) {
  const direction = delta === null || delta === 0 ? '' : delta > 0 ? 'up' : 'down';
  return <article className={`dash-card dash-summary-card dash-summary-${tone}`}>
    <span className={`dash-icon-badge dash-icon-${tone}`}><Icon size={21}/></span>
    <div className="dash-summary-copy"><span>{label}</span>
    <strong>{money ? krw(value) : `${dashNumber(value)}건`}</strong>
    <small className={`dash-delta ${direction}`}>전 기간 대비 {delta === null ? '-' : `${delta > 0 ? '↑' : delta < 0 ? '↓' : ''} ${Math.abs(delta).toLocaleString('ko-KR', { maximumFractionDigits: 1 })}%`}</small></div>
  </article>;
}

function DonutCard({ rows, total }) {
  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  const segments = rows.map((row, index) => {
    const arcRatio = Math.max(0, Math.min(1, row.ratio / 100));
    const segment = { ...row, arcRatio, color: dashColors[index % dashColors.length], offset };
    offset += arcRatio * circumference;
    return segment;
  });
  return <article className="dash-card dash-donut-card">
    <DashCardTitle Icon={Coffee} tone="blue">식사 구분</DashCardTitle>
    {rows.length === 0 ? <p className="dash-empty">조회 기간의 데이터가 없습니다.</p> : <div className="dash-donut-body">
      <svg className="dash-donut" viewBox="0 0 120 120" role="img" aria-label="식사 구분 도넛 차트">
        <circle cx="60" cy="60" r={radius} fill="none" stroke="#EEF2EF" strokeWidth="16" />
        {segments.map((row) => <circle key={`${row.label}-${row.color}`} cx="60" cy="60" r={radius} fill="none" stroke={row.color} strokeWidth="16" strokeDasharray={`${row.arcRatio * circumference} ${circumference}`} strokeDashoffset={-row.offset} transform="rotate(-90 60 60)" />)}
        <text x="60" y="57" textAnchor="middle" className="dash-donut-label">합계</text>
        <text x="60" y="72" textAnchor="middle" className="dash-donut-total">{dashNumber(total)}건</text>
      </svg>
      <ul className="dash-legend">{segments.map((row) => <li key={row.label}><i style={{ background: row.color }} /><span>{row.label}</span><strong>{row.ratio.toLocaleString('ko-KR', { maximumFractionDigits: 1 })}%</strong></li>)}</ul>
    </div>}
  </article>;
}

function RankTable({ title, rows, valueKey, money = false, secondHeader, onRowClick }) {
  return <article className="dash-card dash-detail-card"><div className="dash-table-heading"><h3>{title}</h3><span>(단위: {money ? '원' : '건'})</span></div>
    {rows.length === 0 ? <p className="dash-empty">조회 기간의 데이터가 없습니다.</p> : <div className="dash-table-wrap"><table><thead><tr><th>순위</th><th>{secondHeader}</th><th className="money">값</th></tr></thead><tbody>{rows.map((row, index) => <tr key={`${row.name}-${index}`} className={row.isTotal ? 'dash-total-row' : ''}><td>{row.isTotal ? '' : row.rank}</td><td>{onRowClick && !row.isTotal && row.name !== '기타' ? <button type="button" className="dash-rank-link" onClick={() => onRowClick(row.name)} aria-label={`${row.name} 세부 내역 보기`}>{row.name}</button> : row.name}</td><td className="money">{dashNumber(row[valueKey])}</td></tr>)}</tbody></table></div>}
  </article>;
}

function compactMoneyTick(value) {
  const absolute = Math.abs(value);
  if (absolute >= 1000000) return `${(value / 1000000).toLocaleString('ko-KR', { maximumFractionDigits: 1 })}M`;
  if (absolute >= 1000) return `${(value / 1000).toLocaleString('ko-KR', { maximumFractionDigits: 0 })}K`;
  return dashNumber(value);
}

const MIN_POINT_GAP = 40;
const DASH_CHART_HEIGHT = 250;
const DASH_CHART_TOP = 18;
const DASH_CHART_BOTTOM = 42;
const DASH_CHART_SIDE = MIN_POINT_GAP / 2;

function dashboardUnitLabel(unit) {
  return unit === 'week' ? '주별' : unit === 'month' ? '월별' : '일별';
}

function dashboardAxisDate(value, unit) {
  const [year, month, day] = value.split('-').map(Number);
  if (unit === 'month') return `${year}.${String(month).padStart(2, '0')}`;
  if (unit === 'week') return `${String(month).padStart(2, '0')}월 ${Math.ceil(day / 7)}주`;
  return `${String(month).padStart(2, '0')}.${String(day).padStart(2, '0')}`;
}

function dashboardTooltipDate(value, unit) {
  const [year, month, day] = value.split('-').map(Number);
  if (unit === 'month') return `${year}년 ${month}월`;
  if (unit === 'week') return `${year}.${String(month).padStart(2, '0')}.${String(day).padStart(2, '0')} 시작 주`;
  return `${year}.${String(month).padStart(2, '0')}.${String(day).padStart(2, '0')}`;
}

function TrendChart({ title, series, unit, valueKey, money = false, color, embedded = false, height = DASH_CHART_HEIGHT }) {
  const reactId = useId();
  const gradientId = `dash-area-${valueKey}-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const viewportRef = useRef(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [hoveredIndex, setHoveredIndex] = useState(null);
  const values = series.map((row) => row[valueKey]);
  const minValue = Math.min(...values, 0);
  const maxValue = Math.max(...values, 0);
  const valueRange = maxValue - minValue || 1;
  const plotHeight = height - DASH_CHART_TOP - DASH_CHART_BOTTOM;
  const plotWidth = Math.max(viewportWidth, series.length * MIN_POINT_GAP);
  const innerWidth = Math.max(0, plotWidth - DASH_CHART_SIDE * 2);
  const yFor = (value) => DASH_CHART_TOP + plotHeight - ((value - minValue) / valueRange) * plotHeight;
  const points = series.map((row, index) => ({
    x: series.length === 1 ? plotWidth / 2 : DASH_CHART_SIDE + (index / (series.length - 1)) * innerWidth,
    y: yFor(row[valueKey]),
    row,
  }));
  const line = points.map((point, index) => `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' ');
  const zeroY = yFor(0);
  const area = points.length === 0 ? '' : `${line} L ${points.at(-1).x} ${zeroY} L ${points[0].x} ${zeroY} Z`;
  const ticks = minValue === maxValue ? [0]
    : minValue < 0 && maxValue > 0
      ? [minValue, 0, maxValue / 2, maxValue]
      : [minValue, minValue + valueRange / 3, minValue + valueRange * 2 / 3, maxValue];

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return undefined;
    const measure = () => setViewportWidth(Math.max(0, Math.floor(viewport.clientWidth)));
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const scroll = viewportRef.current;
    if (!scroll) return undefined;
    const frame = window.requestAnimationFrame(() => {
      scroll.scrollLeft = scroll.scrollWidth - scroll.clientWidth;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [plotWidth, series.length, unit]);

  useEffect(() => { setHoveredIndex(null); }, [series, valueKey]);

  const Wrapper = embedded ? 'div' : 'article';
  return <Wrapper className={embedded ? 'dash-embedded-chart' : 'dash-card dash-detail-card'}>
    {embedded ? <p className="dash-tab-note">단위: {money ? '원' : '건'} · {dashboardUnitLabel(unit)}</p> : <div className="dash-table-heading"><h3>{title}</h3><span>(단위: {money ? '원' : '건'} · {dashboardUnitLabel(unit)})</span></div>}
    {series.length === 0 ? <p className="dash-empty">조회 기간의 데이터가 없습니다.</p> : <div className="dash-chart-layout">
      <svg className="dash-chart-y-axis" style={{ height: `${height}px` }} viewBox={`0 0 58 ${height}`} role="presentation" aria-hidden="true">
        {ticks.map((tick, index) => { const y = yFor(tick); return <text key={`${tick}-${index}`} x="54" y={y + 4} textAnchor="end" className="dash-axis-label">{money ? compactMoneyTick(tick) : Math.round(tick).toLocaleString('ko-KR')}</text>; })}
      </svg>
      <div className="dash-chart-scroll" ref={viewportRef} onScroll={() => setHoveredIndex(null)}>
        <div className="dash-chart-plot" style={{ width: `${plotWidth}px`, height: `${height}px` }}>
          <svg className="dash-trend" style={{ height: `${height}px` }} width={plotWidth} height={height} viewBox={`0 0 ${plotWidth} ${height}`} role="img" aria-label={title}>
            <defs><linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={color} stopOpacity=".28"/><stop offset="1" stopColor={color} stopOpacity=".03"/></linearGradient></defs>
            {ticks.map((tick, index) => { const y = yFor(tick); return <line key={`${tick}-${index}`} x1="0" x2={plotWidth} y1={y} y2={y} className="dash-gridline"/>; })}
            <path d={area} fill={`url(#${gradientId})`} /><path d={line} className="dash-line" style={{ stroke: color }} />
            {points.map((point, index) => <g key={`${point.row.date}-${index}`} tabIndex="0" role="img" aria-label={`${dashboardTooltipDate(point.row.date, unit)}, ${money ? krw(point.row[valueKey]) : `${dashNumber(point.row[valueKey])}건`}`} onFocus={() => setHoveredIndex(index)} onBlur={() => setHoveredIndex(null)} onMouseEnter={() => setHoveredIndex(index)} onMouseLeave={() => setHoveredIndex(null)} onPointerDown={() => setHoveredIndex(index)} onPointerLeave={() => setHoveredIndex(null)}>
              <circle cx={point.x} cy={point.y} r="4" className="dash-point" style={{ stroke: color }}><title>{`${dashboardTooltipDate(point.row.date, unit)}: ${money ? krw(point.row[valueKey]) : `${dashNumber(point.row[valueKey])}건`}`}</title></circle>
              <text x={point.x} y={height - 14} textAnchor="middle" className="dash-axis-label">{dashboardAxisDate(point.row.date, unit)}</text>
            </g>)}
          </svg>
          {hoveredIndex !== null && points[hoveredIndex] && <div className="dash-tooltip" role="tooltip" style={{ left: `${Math.min(plotWidth - 70, Math.max(70, points[hoveredIndex].x))}px`, top: `${Math.max(4, points[hoveredIndex].y - 54)}px` }}><span>{dashboardTooltipDate(points[hoveredIndex].row.date, unit)}</span><strong>{money ? krw(points[hoveredIndex].row[valueKey]) : `${dashNumber(points[hoveredIndex].row[valueKey])}건`}</strong></div>}
        </div>
      </div>
    </div>}
  </Wrapper>;
}

function PeriodPicker({ draft, onChange, onApply, loading }) {
  return <form className="dash-period" onSubmit={(event) => { event.preventDefault(); onApply(); }} aria-label="대시보드 조회 기간">
    <label><span>시작일</span><input type="date" value={draft.from} onChange={(event) => onChange({ ...draft, from: event.target.value })}/></label>
    <span className="dash-period-separator" aria-hidden="true">~</span>
    <label><span>종료일</span><input type="date" value={draft.to} onChange={(event) => onChange({ ...draft, to: event.target.value })}/></label>
    <button type="submit" className="primary" disabled={loading}>조회</button>
  </form>;
}

/* 식권 달력: one paper ticket per day (count above the perforation, amount below). */
function TicketCalendar({ series, unit, period, money, countSuffix = '건' }) {
  const today = kstDateParts(new Date());
  const todayYmd = `${today.year}-${today.month}-${today.day}`;
  const calendar = unit === 'day' ? ticketCalendar(series, period.from, period.to, todayYmd) : { weeks: [] };
  if (calendar.weeks.length === 0) return <p className="dash-empty">식권 달력은 31일 이하 기간에서 볼 수 있어요. 기간을 줄이거나 다른 탭을 봐 주세요.</p>;
  return <div className="ticket-calendar">
    <p className="dash-tab-note">티켓 한 장 = 하루 · 위는 {countSuffix === '건' ? '식사 건수' : '건수'}, 절취선 아래는 {money}{calendar.best ? ' · 테두리 = 기간 최다' : ''}</p>
    <div className="ticket-calendar-grid" role="grid" aria-label="식권 달력">
      <div className="ticket-calendar-row" role="row">{['월', '화', '수', '목', '금', '토', '일'].map((d) => <span key={d} role="columnheader" className={`ticket-calendar-dow${d === '일' ? ' sunday' : ''}`}>{d}</span>)}</div>
      {calendar.weeks.map((week) => <div key={week[0].key} className="ticket-calendar-row" role="row">{week.map((cell) => {
        if (cell.kind === 'blank') return <span key={cell.key} className="day-stub blank" role="gridcell" aria-hidden="true" />;
        const label = `${String(cell.month).padStart(2, '0')}.${String(cell.day).padStart(2, '0')} ${cell.dow}`;
        if (cell.kind === 'rest') return <span key={cell.key} className="day-stub rest" role="gridcell" aria-label={`${label} 집계 전`}><small>{label}</small><i /></span>;
        const empty = cell.count === 0 && cell.amount === 0;
        return <span key={cell.key} className={`day-stub ${cell.kind}${cell.best ? ' best' : ''}`} role="gridcell" aria-label={`${label} ${dashNumber(cell.count)}${countSuffix} ${krw(cell.amount)}`}>
          <small>{cell.kind === 'today' ? `TODAY ${cell.dow}` : label}</small>
          {empty ? <b className="day-stub-none">판매 없음</b> : <b>{dashNumber(cell.count)}<em>{countSuffix}</em></b>}
          <i>{empty ? '—' : krw(cell.amount)}</i>
        </span>;
      })}</div>)}
    </div>
    <ul className="ticket-calendar-legend" aria-label="달력 범례"><li className="sold">판매일</li><li className="today">오늘</li><li className="none">판매 없음</li><li className="rest">남은 날</li></ul>
  </div>;
}

/* Big dashboard card with tabs (식권 달력 | 기간별 매출 | 기간별 수량), per theme. */
function DashboardTabsCard({ tabs, labels, summary, series, period, color }) {
  const [active, setActive] = useState(tabs[0]);
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  useEffect(() => { if (!tabs.includes(active)) setActive(tabs[0]); }, [tabs, active]);
  const names = { calendar: labels.calendar, amount: labels.trendAmount.replace(/ 그래프$/, ''), count: labels.trendCount.replace(/ 그래프$/, '') };
  return <article className="dash-card dash-tabs-card">
    <div className="dash-tabs-head">
      <div className="dash-card-tabs" role="tablist" aria-label="기간 보기">{tabs.map((tab) => <button key={tab} type="button" role="tab" id={`${reactId}-${tab}`} aria-selected={active === tab} aria-controls={`${reactId}-${tab}-panel`} className={active === tab ? 'active' : ''} onClick={() => setActive(tab)}>{tab === 'calendar' ? <CalendarDays size={16}/> : <BarChart3 size={16}/>}{names[tab]}</button>)}</div>
    </div>
    <div role="tabpanel" id={`${reactId}-${active}-panel`} aria-labelledby={`${reactId}-${active}`} className="dash-tab-panel">
      {active === 'calendar' && <TicketCalendar series={series} unit={summary.unit} period={period} money={labels.calendarMoney}/>}
      {active === 'amount' && (series.length === 0 ? <p className="dash-empty">조회 기간의 데이터가 없습니다.</p> : <TrendChart embedded title={names.amount} series={series} unit={summary.unit} valueKey="amount" money color={color.amount} height={340}/>)}
      {active === 'count' && (series.length === 0 ? <p className="dash-empty">조회 기간의 데이터가 없습니다.</p> : <TrendChart embedded title={names.count} series={series} unit={summary.unit} valueKey="count" color={color.count} height={340}/>)}
    </div>
  </article>;
}

/* 12 Compact Table: number strip. */
function CompactChips({ summary, labels, series }) {
  const avg = dailyAverage(series, summary.unit);
  const delta = (value) => value === null ? '-' : `${value > 0 ? '↑' : value < 0 ? '↓' : ''} ${Math.abs(value).toLocaleString('ko-KR', { maximumFractionDigits: 1 })}%`;
  const meals = summary.by_meal_type;
  return <section className="compact-chips" aria-label="요약 숫자">
    <div><span>{labels.amount}</span><strong>{krw(summary.total_amount)}</strong><small className={summary.total_amount_delta_pct > 0 ? 'up' : summary.total_amount_delta_pct < 0 ? 'down' : ''}>전 기간 대비 {delta(summary.total_amount_delta_pct)}</small></div>
    <div><span>{labels.count}</span><strong>{dashNumber(summary.total_count)}건</strong><small className={summary.total_count_delta_pct > 0 ? 'up' : summary.total_count_delta_pct < 0 ? 'down' : ''}>전 기간 대비 {delta(summary.total_count_delta_pct)}</small></div>
    {meals.map((row) => <div key={row.label}><span>{row.label}</span><strong>{dashNumber(row.count)}건</strong><small>{row.ratio.toLocaleString('ko-KR', { maximumFractionDigits: 1 })}%</small></div>)}
    {avg && <div><span>하루 평균</span><strong>{dashNumber(avg.average)}건</strong><small>판매일 {avg.openDays}일</small></div>}
  </section>;
}

/* 12 Compact Table: one row per company with count, amount and share. */
function CompactCompanyTable({ title, rows, nameHeader }) {
  return <article className="dash-card compact-table-card">
    <div className="dash-table-heading"><h3>{title}</h3><span>매출순</span></div>
    {rows.length === 0 ? <p className="dash-empty">조회 기간의 데이터가 없습니다.</p> : <div className="dash-table-wrap"><table className="compact-company-table"><thead><tr><th>순위</th><th>{nameHeader}</th><th className="money">수량</th><th className="money">매출</th><th>매출 비중</th></tr></thead><tbody>
      {rows.map((row) => <tr key={row.name}><td>{row.rank}</td><td><strong>{row.name}</strong></td><td className="money">{row.count === null ? '-' : `${dashNumber(row.count)}건`}</td><td className="money">{row.amount === null ? '-' : krw(row.amount)}</td><td>{row.share === null ? '-' : <span className="compact-share"><i><b style={{ width: `${Math.min(100, row.share)}%` }} /></i><em>{row.share.toLocaleString('ko-KR')}%</em></span>}</td></tr>)}
    </tbody></table></div>}
    <p className="dash-tab-note">순위표는 매출·수량 상위 거래처만 보여요.</p>
  </article>;
}

function DashboardView({ kind, token, scopeId, recentPayments = null }) {
  const theme = useAdminTheme();
  const { extras } = theme;
  const layout = theme.dashboard ?? 'classic';
  const initialPeriod = useMemo(dashboardPeriodFromUrl, []);
  const [draft, setDraft] = useState(initialPeriod);
  const [applied, setApplied] = useState(initialPeriod);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  // Restaurant only: a company name clicked in a ranking table opens its revenue popup.
  const [revenuePartyName, setRevenuePartyName] = useState('');
  const revenueFetcher = useMemo(() => (path) => apiFetch(path, token), [token]);
  const scopeKey = kind === 'merchant' ? 'merchant_id' : 'company_id';
  const merchant = kind === 'merchant';

  useEffect(() => {
    if (!scopeId) { setLoading(false); setError('대시보드 조회 권한 정보를 확인할 수 없습니다.'); return undefined; }
    const controller = new AbortController();
    const params = new URLSearchParams(window.location.search);
    params.set('from', applied.from); params.set('to', applied.to); params.set(scopeKey, scopeId);
    params.delete(merchant ? 'company_id' : 'merchant_id');
    window.history.replaceState(null, '', `${window.location.pathname}?${params.toString()}${window.location.hash}`);
    setLoading(true); setError(''); setSummary(null);
    apiFetch(`/admin/dashboard/summary?from=${encodeURIComponent(applied.from)}&to=${encodeURIComponent(applied.to)}&${scopeKey}=${encodeURIComponent(scopeId)}`, token, { signal: controller.signal })
      .then(mapDashboardSummary)
      .then((data) => { if (!controller.signal.aborted) setSummary(data); })
      .catch((loadError) => { if (!controller.signal.aborted) setError(loadError.message || '대시보드를 불러오지 못했어요.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [applied, kind, reload, scopeId, scopeKey, token]);

  function applyPeriod() {
    if (!validDashboardDate(draft.from) || !validDashboardDate(draft.to) || draft.from > draft.to) { setError('올바른 조회 기간을 입력해 주세요.'); return; }
    setApplied({ ...draft });
  }

  const mealRows = summary?.by_meal_type ?? [];
  const hasDashboardData = Boolean(summary && (
    summary.total_amount !== 0 || summary.total_count !== 0
    || mealRows.some((row) => row.amount !== 0 || row.count !== 0)
    || summary.top_companies_by_amount.length > 0 || summary.top_companies_by_count.length > 0
    || summary.series.some((row) => row.amount !== 0 || row.count !== 0)
  ));
  const amountRank = !hasDashboardData ? [] : merchant ? summary.top_companies_by_amount : [
    ...mealRows.map((row, index) => ({ rank: index + 1, name: row.label, amount: row.amount })),
    { rank: '', name: '합계', amount: summary.total_amount, isTotal: true },
  ];
  const countRank = !hasDashboardData ? [] : merchant ? summary.top_companies_by_count : [
    ...mealRows.map((row, index) => ({ rank: index + 1, name: row.label, count: row.count })),
    { rank: '', name: '합계', count: summary.total_count, isTotal: true },
  ];
  const labels = merchant ? {
    amount: '총 매출', count: '총 수량',
    rankAmount: '거래처별 매출 합계', rankCount: '거래처별 수량 합계',
    trendAmount: '기간별 매출 그래프', trendCount: '기간별 수량 그래프',
    calendar: '식권 달력', calendarMoney: '매출',
  } : {
    amount: '총 이용액', count: '총 이용 수량',
    rankAmount: '식사 구분별 이용액 합계', rankCount: '식사 구분별 이용 수량 합계',
    trendAmount: '기간별 이용액 그래프', trendCount: '기간별 이용 수량 그래프',
    calendar: '식권 달력', calendarMoney: '이용액',
  };
  const series = hasDashboardData ? summary.series : [];

  return <AdminPage showHeader={false} preview={false} className="dash-page merchant-regular-weight">
    <PeriodPicker draft={draft} onChange={setDraft} onApply={applyPeriod} loading={loading}/>
    {error && <div className="dash-error" role="alert">{error}<button type="button" className="ghost" onClick={() => setReload((value) => value + 1)} disabled={loading}>다시 시도</button></div>}
    {loading && <div className="dash-loading" role="status" aria-label="대시보드를 불러오는 중"><div className="dash-summary-grid">{[0, 1, 2].map((key) => <div key={key} className="dash-card dash-skeleton" />)}</div><div className="dash-two-grid">{[0, 1, 2, 3].map((key) => <div key={key} className="dash-card dash-skeleton dash-skeleton-large" />)}</div></div>}
    {merchant && scopeId && <RevenueBasisPanel period={applied} fetcher={revenueFetcher} openName={revenuePartyName} onOpened={() => setRevenuePartyName('')}/>}
    {summary && !loading && layout === 'forest' && <section className="dash-forest">
      <SummaryCard label={labels.amount} value={summary.total_amount} delta={summary.total_amount_delta_pct} money Icon={WalletCards} tone="green"/>
      <SummaryCard label={labels.count} value={summary.total_count} delta={summary.total_count_delta_pct} Icon={BarChart3} tone="orange"/>
      <DonutCard rows={mealRows} total={summary.total_count}/>
      <DashboardTabsCard tabs={theme.trendTabs.length ? theme.trendTabs : ['amount', 'count']} labels={labels} summary={summary} series={series} period={applied} color={theme.chart}/>
      <div className="dash-forest-side"><RankTable title={labels.rankAmount} rows={amountRank} valueKey="amount" money secondHeader={merchant ? '거래처명' : '구분'} onRowClick={merchant ? setRevenuePartyName : undefined}/><RankTable title={labels.rankCount} rows={countRank} valueKey="count" secondHeader={merchant ? '거래처명' : '구분'} onRowClick={merchant ? setRevenuePartyName : undefined}/></div>
    </section>}
    {summary && !loading && layout === 'compact' && <section className="dash-compact">
      <CompactChips summary={summary} labels={labels} series={series}/>
      <TrendChart title={labels.trendAmount} series={series} unit={summary.unit} valueKey="amount" money color={theme.chart.amount} height={220}/>
      <CompactCompanyTable title={merchant ? '거래처별 현황' : '식사 구분별 현황'} nameHeader={merchant ? '거래처' : '구분'} rows={!hasDashboardData ? [] : merchant ? companyTableRows(summary.top_companies_by_amount, summary.top_companies_by_count, summary.total_amount) : companyTableRows(mealRows.map((row) => ({ name: row.label, amount: row.amount })), mealRows.map((row) => ({ name: row.label, count: row.count })), summary.total_amount)}/>
    </section>}
    {summary && !loading && layout === 'classic' && <>
      <section className="dash-summary-grid"><SummaryCard label={labels.amount} value={summary.total_amount} delta={summary.total_amount_delta_pct} money Icon={WalletCards} tone="green"/><DonutCard rows={mealRows} total={summary.total_count}/><SummaryCard label={labels.count} value={summary.total_count} delta={summary.total_count_delta_pct} Icon={BarChart3} tone="orange"/></section>
      <section className="dash-two-grid"><RankTable title={labels.rankAmount} rows={amountRank} valueKey="amount" money secondHeader={merchant ? '거래처명' : '구분'} onRowClick={merchant ? setRevenuePartyName : undefined}/><RankTable title={labels.rankCount} rows={countRank} valueKey="count" secondHeader={merchant ? '거래처명' : '구분'} onRowClick={merchant ? setRevenuePartyName : undefined}/></section>
      <section className="dash-two-grid"><TrendChart title={labels.trendAmount} series={hasDashboardData ? summary.series : []} unit={summary.unit} valueKey="amount" money color="#2FB865"/><TrendChart title={labels.trendCount} series={hasDashboardData ? summary.series : []} unit={summary.unit} valueKey="count" color="#4C8BF5"/></section>
      {extras && merchant && recentPayments && <section className="dash-two-grid theme-extra-grid"><RecentPaymentsWidget items={recentPayments}/></section>}
    </>}
  </AdminPage>;
}

function CompanyDashboard({ token, scopeId }) {
  return <DashboardView kind="company" token={token} scopeId={scopeId}/>;
}

const usageCount = (value, unit = '건') => `${value.toLocaleString('ko-KR')}${unit}`;

// 엑셀 저장: a preview popup first; the same rows go to the Excel file and to the printer.
function UsageExportDialog({ sheet, onClose }) {
  const [message, setMessage] = useState('');
  const closeRef = useRef(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  const saveExcel = () => {
    try {
      saveBlob(new Blob([usageSheetXlsx(sheet)], { type: XLSX_MIME }), sheet.filename);
      setMessage(`${sheet.filename} 파일을 저장했습니다.`);
    } catch (saveError) { setMessage(saveError.message || '엑셀 파일을 만들지 못했어요.'); }
  };
  const print = () => {
    document.querySelectorAll('iframe.usage-print-frame').forEach((frame) => frame.remove());
    const frame = document.createElement('iframe');
    frame.className = 'usage-print-frame';
    frame.setAttribute('aria-hidden', 'true');
    frame.title = `${sheet.title} 출력`;
    frame.onload = () => {
      const target = frame.contentWindow;
      if (!target) return;
      target.onafterprint = () => window.setTimeout(() => frame.remove(), 500);
      target.focus();
      target.print();
      // Printing moves keyboard focus into the hidden page; bring it back so Escape still closes the popup.
      window.focus();
      closeRef.current?.focus();
    };
    frame.srcdoc = usageSheetPrintHtml(sheet);
    document.body.appendChild(frame);
  };
  const empty = sheet.rows.length === 0;
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="invite-modal usage-export-modal" role="dialog" aria-modal="true" aria-labelledby="usage-export-title">
      <div className="modal-head"><div><span className="eyebrow">미리보기</span><h2 id="usage-export-title">{sheet.title}</h2><p className="panel-note">{sheet.companyName ? `${sheet.companyName} · ` : ''}{sheet.period}</p></div><button ref={closeRef} type="button" className="ghost" aria-label="닫기" onClick={onClose}><X size={18}/></button></div>
      <div className="usage-export-preview" tabIndex={0} aria-label={`${sheet.title} 미리보기 표`}>
        {empty ? <p className="empty-state">저장할 {sheet.empty}</p> : <table><thead><tr>{sheet.columns.map((column, index) => <th key={index} className={column.kind ? 'money' : undefined}>{column.label}</th>)}</tr></thead><tbody>
          {sheet.rows.map((cells, rowIndex) => <tr key={rowIndex}>{cells.map((cell, index) => <td key={index} className={cell !== null && typeof cell === 'object' ? 'money' : undefined}>{displayCell(cell)}</td>)}</tr>)}
          {sheet.total && <tr className="usage-total-row">{sheet.total.map((cell, index) => <td key={index} className={cell !== null && typeof cell === 'object' ? 'money' : undefined}>{cell === '' ? '' : displayCell(cell)}</td>)}</tr>}
        </tbody></table>}
      </div>
      <p className="panel-note usage-export-note">{sheet.note}</p>
      {message && <p className="usage-export-message" role="status">{message}</p>}
      <div className="usage-export-actions"><button type="button" className="ghost" onClick={onClose}>닫기</button><button type="button" className="ghost" onClick={print} disabled={empty}><Printer size={16}/> 출력</button><button type="button" className="primary" onClick={saveExcel} disabled={empty}><FileSpreadsheet size={16}/> 엑셀 저장</button></div>
    </section>
  </div>;
}

function UsageExportButton({ build, disabled }) {
  const [sheet, setSheet] = useState(null);
  const close = useCallback(() => setSheet(null), []);
  return <>
    <button type="button" className="ghost usage-export-button" onClick={() => setSheet(build())} disabled={disabled}><FileSpreadsheet size={16}/> 엑셀 저장</button>
    {sheet && <UsageExportDialog sheet={sheet} onClose={close}/>}
  </>;
}

function CompanyDailyUsage({ usage, ym, onYmChange, loading, error, retry, companyName, words }) {
  const totals = (usage?.daily ?? []).reduce((sum, row) => ({ count: sum.count + row.usedCount, amount: sum.amount + row.usageAmount }), { count: 0, amount: 0 });
  return <AdminPage title={null} description={null} showHeader={false} preview={false} className="merchant-regular-weight merchant-open-table company-usage-page">
    <CompanyUsagePeriod value={ym} onChange={onYmChange} disabled={loading}><UsageExportButton disabled={loading || !usage} build={() => dailyUsageSheet(usage, companyName, words)}/></CompanyUsagePeriod>
    <CompanyUsageState loading={loading} error={error} retry={retry}/>
    {usage && <article className="panel"><div className="panel-title"><div><h3>{formatPeriodYm(usage.periodYm)}</h3><p className="panel-note">{words.note}</p></div></div>{usage.daily.length === 0 ? <p className="empty-state">선택한 달의 {words.empty}</p> : <div className="table-wrap"><table className="usage-even-table"><thead><tr><th>날짜</th><th className="money">사원수</th><th className="money">{words.count}</th><th className="money">{words.amount}</th></tr></thead><tbody>{usage.daily.map((row) => <tr key={row.id}><td>{row.date}</td><td className="money">{row.uniqueUsers.toLocaleString('ko-KR')}명</td><td className="money">{usageCount(row.usedCount, words.unit)}</td><td className="money">{krw(row.usageAmount)}</td></tr>)}<tr className="usage-total-row"><td>합계</td><td className="money">-</td><td className="money">{usageCount(totals.count, words.unit)}</td><td className="money">{krw(totals.amount)}</td></tr></tbody></table></div>}</article>}
  </AdminPage>;
}

function CompanyEmployeeUsage({ usage, ym, onYmChange, loading, error, retry, companyName, words }) {
  return <AdminPage title={null} description={null} showHeader={false} preview={false} className="merchant-regular-weight merchant-open-table company-usage-page">
    <CompanyUsagePeriod value={ym} onChange={onYmChange} disabled={loading}><UsageExportButton disabled={loading || !usage} build={() => employeeUsageSheet(usage, companyName, words)}/></CompanyUsagePeriod>
    <CompanyUsageState loading={loading} error={error} retry={retry}/>
    {usage && <article className="panel"><div className="panel-title"><div><h3>{formatPeriodYm(usage.periodYm)}</h3><p className="panel-note">{words.note}</p></div></div>{usage.employees.length === 0 ? <p className="empty-state">선택한 달의 사원별 {words.empty}</p> : <div className="table-wrap"><table className="usage-even-table"><thead><tr><th>사원명</th><th>부서</th><th>팀</th><th>사번</th><th className="money">{words.count}</th><th className="money">{words.amount}</th></tr></thead><tbody>{usage.employees.map((row) => <tr key={row.id}><td><strong>{row.name}</strong></td><td>{row.departmentName || '-'}</td><td>{row.teamName || '-'}</td><td>{row.employeeNo || '-'}</td><td className="money">{usageCount(row.usedCount, words.unit)}</td><td className="money">{krw(row.usageAmount)}</td></tr>)}</tbody></table></div>}</article>}
  </AdminPage>;
}

// One bar per month; the tallest bar fills the plot.
// One line per chart: a point per month with its value above it. The largest month sits highest.
function UsageLineChart({ title, rows, valueKey, format }) {
  const width = 640, height = 240, left = 24, right = 24, top = 34, bottom = 34;
  const max = Math.max(...rows.map((row) => row[valueKey]), 0);
  const points = rows.map((row, index) => ({
    row,
    x: rows.length === 1 ? width / 2 : left + (index / (rows.length - 1)) * (width - left - right),
    y: top + (height - top - bottom) * (max > 0 ? 1 - Math.max(0, row[valueKey]) / max : 1),
  }));
  const dense = rows.length > 8;
  return <article className="panel usage-line-panel"><div className="panel-title"><h3>{title}</h3></div>
    <svg className="usage-line-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${title} 그래프: ${rows.map((row) => `${formatPeriodYm(row.ym)} ${format(row[valueKey])}`).join(', ')}`}>
      {[0, 0.5, 1].map((step) => <line key={step} className="usage-line-grid" x1={left} x2={width - right} y1={top + (height - top - bottom) * step} y2={top + (height - top - bottom) * step}/>)}
      {points.length > 1 && <polyline className="usage-line" points={points.map((point) => `${point.x},${point.y}`).join(' ')}/>}
      {points.map((point, index) => <g key={point.row.ym}>
        <circle className="usage-line-point" cx={point.x} cy={point.y} r="4.5" data-ym={point.row.ym}><title>{`${formatPeriodYm(point.row.ym)}: ${format(point.row[valueKey])}`}</title></circle>
        <text className="usage-line-value" x={point.x} y={point.y - 11} textAnchor={index === 0 ? 'start' : index === points.length - 1 ? 'end' : 'middle'} style={dense ? { fontSize: '11px' } : undefined}>{format(point.row[valueKey])}</text>
        <text className="usage-line-label" x={point.x} y={height - 10} textAnchor={index === 0 ? 'start' : index === points.length - 1 ? 'end' : 'middle'}>{dense ? point.row.ym.slice(2).replace('-', '.') : point.row.ym.replace('-', '.')}</text>
      </g>)}
    </svg>
  </article>;
}

// Month range picker: two years side by side. First click is the start, second click the end.
function MonthRangePicker({ from, to, max, limit, disabled, onChange }) {
  const [open, setOpen] = useState(false);
  const [leftYear, setLeftYear] = useState(() => Number(to.slice(0, 4)) - 1);
  const [anchor, setAnchor] = useState(null);   // first click of a new range
  const [hover, setHover] = useState(null);
  const rootRef = useRef(null);
  const maxYear = Number(max.slice(0, 4));
  const close = () => { setOpen(false); setAnchor(null); setHover(null); };
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event) => { if (rootRef.current && !rootRef.current.contains(event.target)) close(); };
    const onKey = (event) => { if (event.key === 'Escape') close(); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);
  const toggle = () => { if (open) { close(); return; } setLeftYear(Math.min(Number(to.slice(0, 4)), maxYear) - 1); setOpen(true); };
  // While the end is being chosen, the range follows the pointer.
  const other = anchor ? (hover ?? anchor) : null;
  const [start, end] = anchor ? (anchor <= other ? [anchor, other] : [other, anchor]) : [from, to];
  function pick(ym) {
    if (!anchor) { setAnchor(ym); setHover(null); return; }
    const [first, last] = anchor <= ym ? [anchor, ym] : [ym, anchor];
    close();
    onChange(first, last);
  }
  const panel = (year) => <div className="month-range-panel" key={year} role="group" aria-label={`${year}년`}>
    <div className="month-range-grid">{Array.from({ length: 12 }, (_, index) => {
      const ym = `${year}-${String(index + 1).padStart(2, '0')}`;
      const tooFar = anchor !== null && Math.abs(monthDistance(anchor, ym)) >= limit;
      const blocked = ym > max || tooFar;
      const edge = ym === start || ym === end;
      const inside = ym > start && ym < end;
      return <button type="button" key={ym} className={`month-range-cell${edge ? ' is-edge' : ''}${inside ? ' is-inside' : ''}${ym === start ? ' is-start' : ''}${ym === end ? ' is-end' : ''}`}
        disabled={blocked} aria-label={`${year}년 ${index + 1}월`} aria-pressed={edge || inside}
        onClick={() => pick(ym)} onMouseEnter={() => anchor && !blocked && setHover(ym)}>{index + 1}월</button>;
    })}</div>
  </div>;
  return <div className="month-range" ref={rootRef}>
    <button type="button" className="month-range-trigger" aria-label="조회 기간" aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={toggle}>
      <CalendarDays size={17} aria-hidden="true"/><span>{formatPeriodYm(from)} ~ {formatPeriodYm(to)}</span>
    </button>
    {open && <div className="month-range-popover" role="dialog" aria-label="조회 기간 선택">
      <div className="month-range-head">
        <button type="button" className="month-range-nav" aria-label="이전 해" onClick={() => setLeftYear((year) => year - 1)}>‹</button>
        <strong>{leftYear}년</strong><strong>{leftYear + 1}년</strong>
        <button type="button" className="month-range-nav" aria-label="다음 해" disabled={leftYear + 1 >= maxYear} onClick={() => setLeftYear((year) => year + 1)}>›</button>
      </div>
      <div className="month-range-panels">{panel(leftYear)}{panel(leftYear + 1)}</div>
      <p className="month-range-hint" role="status">{anchor ? `${formatPeriodYm(anchor)}부터 — 끝 월을 눌러 주세요. (최대 ${limit}개월)` : `시작 월을 누른 다음 끝 월을 눌러 주세요. (최대 ${limit}개월)`}</p>
    </div>}
  </div>;
}

const USAGE_MONTH_LIMIT = 12;
function CompanyMonthlyUsage({ token, companyName, words, loadUsage }) {
  const maxYm = currentPeriodYm();
  const [from, setFrom] = useState(() => shiftPeriodYm(maxYm, -5));
  const [to, setTo] = useState(maxYm);
  const [rows, setRows] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const months = monthRange(from, to, USAGE_MONTH_LIMIT);
  const monthsKey = months.join(',');
  useEffect(() => {
    if (!months.length) return undefined;
    const controller = new AbortController();
    setLoading(true); setError(''); setRows(null);
    Promise.all(months.map((ym) => loadUsage(ym, controller.signal)
      .then((usage) => { return { ym, usedCount: usage.summary.usedCount, usageAmount: usage.summary.usageAmount }; })))
      .then((loaded) => { if (!controller.signal.aborted) setRows(loaded); })
      .catch((loadError) => { if (!controller.signal.aborted) setError(loadError.message || '사용 내역을 불러오지 못했어요.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [loadUsage, monthsKey, reload]);
  const total = (rows ?? []).reduce((sum, row) => ({ count: sum.count + row.usedCount, amount: sum.amount + row.usageAmount }), { count: 0, amount: 0 });
  return <AdminPage title={null} description={null} showHeader={false} preview={false} className="merchant-regular-weight merchant-open-table company-usage-page">
    <div className="company-usage-period company-usage-range">
      <MonthRangePicker from={from} to={to} max={maxYm} limit={USAGE_MONTH_LIMIT} disabled={loading} onChange={(first, last) => { setFrom(first); setTo(last); }}/>
      <UsageExportButton disabled={loading || !rows?.length} build={() => monthlyUsageSheet(rows, companyName, words)}/>
    </div>
    <CompanyUsageState loading={loading} error={error} retry={() => setReload((value) => value + 1)}/>
    {rows && <>
      <article className="panel"><div className="panel-title"><div><h3>{formatPeriodYm(rows[0].ym)} ~ {formatPeriodYm(rows.at(-1).ym)}</h3><p className="panel-note">{words.note}</p></div></div>
        <div className="table-wrap"><table className="usage-month-table"><thead><tr><th>구분</th>{rows.map((row) => <th key={row.ym} className="money">{formatPeriodYm(row.ym)}</th>)}<th className="money">합계</th></tr></thead><tbody>
          <tr><th scope="row">{words.count}</th>{rows.map((row) => <td key={row.ym} className="money">{usageCount(row.usedCount, words.unit)}</td>)}<td className="money"><strong>{usageCount(total.count, words.unit)}</strong></td></tr>
          <tr><th scope="row">{words.amount}</th>{rows.map((row) => <td key={row.ym} className="money">{krw(row.usageAmount)}</td>)}<td className="money"><strong>{krw(total.amount)}</strong></td></tr>
        </tbody></table></div>
      </article>
      <section className="usage-line-grid-2">
        <UsageLineChart title={`월별 ${words.count}`} rows={rows} valueKey="usedCount" format={(value) => usageCount(value, words.unit)}/>
        <UsageLineChart title={`월별 ${words.amount}`} rows={rows} valueKey="usageAmount" format={krw}/>
      </section>
    </>}
  </AdminPage>;
}
// Restaurant 사용 내역: meals served, by day and company or by month. Read-only.
const merchantUsageDay = (parts) => `${parts.year}-${parts.month}-${parts.day}`;
function MerchantUsageCompanySelect({ companies, value, onChange, disabled }) {
  return <label className="merchant-usage-field"><span>회사 선택</span>
    <select aria-label="회사 선택" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      <option value="">전체</option>
      {companies.map((company) => <option key={company.key} value={company.key}>{company.name}</option>)}
    </select></label>;
}
function useMerchantUsage(request, query) {
  const [state, setState] = useState({ data: null, loading: true, error: '' });
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setState((current) => ({ ...current, loading: true, error: '' }));
    request(`/admin/merchant/usage${query ? `?${query}` : ''}`, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setState({ data, loading: false, error: '' }); })
      .catch((loadError) => { if (!controller.signal.aborted) setState({ data: null, loading: false, error: loadError.message || '사용 내역을 불러오지 못했어요.' }); });
    return () => controller.abort();
  }, [request, query, reload]);
  return { ...state, retry: () => setReload((value) => value + 1) };
}
function MerchantCompanyUsage({ request }) {
  const [company, setCompany] = useState('');
  const [period, setPeriod] = useState({ from: '', to: '' });       // empty = 전체
  const [draft, setDraft] = useState({ from: '', to: '' });
  const [notice, setNotice] = useState('');
  const query = [period.from && `from=${period.from}`, period.to && `to=${period.to}`, company && `company=${encodeURIComponent(company)}`].filter(Boolean).join('&');
  const { data, loading, error, retry } = useMerchantUsage(request, query);
  const rows = Array.isArray(data?.daily) ? data.daily : [];
  const total = data?.total ?? { count: 0, amount: 0 };
  function apply(event) {
    event.preventDefault();
    if (Boolean(draft.from) !== Boolean(draft.to)) { setNotice('시작일과 종료일을 함께 골라 주세요. 둘 다 비우면 전체 기간입니다.'); return; }
    if (draft.from && draft.from > draft.to) { setNotice('시작일은 종료일보다 늦을 수 없어요.'); return; }
    setNotice(''); setPeriod(draft);
  }
  const whole = !period.from;
  return <AdminPage title={null} description={null} showHeader={false} preview={false} className="merchant-regular-weight merchant-open-table merchant-usage-page">
    <form className="merchant-usage-filters" aria-label="회사별 사용내역 조회 조건" onSubmit={apply}>
      <MerchantUsageCompanySelect companies={data?.companies ?? []} value={company} onChange={setCompany} disabled={loading && !data}/>
      <label className="merchant-usage-field"><span>시작일</span><input type="date" aria-label="시작일" value={draft.from} max={merchantUsageDay(kstDateParts())} onChange={(event) => setDraft({ ...draft, from: event.target.value })}/></label>
      <span className="merchant-usage-separator" aria-hidden="true">~</span>
      <label className="merchant-usage-field"><span>종료일</span><input type="date" aria-label="종료일" value={draft.to} max={merchantUsageDay(kstDateParts())} onChange={(event) => setDraft({ ...draft, to: event.target.value })}/></label>
      <button type="submit" className="primary" disabled={loading}>조회</button>
      <button type="button" className="ghost" disabled={loading || (whole && !draft.from && !draft.to)} onClick={() => { setNotice(''); setDraft({ from: '', to: '' }); setPeriod({ from: '', to: '' }); }}>전체 기간</button>
    </form>
    {notice && <div className="alert warning" role="alert">{notice}</div>}
    <CompanyUsageState loading={loading && !data} error={error} retry={retry}/>
    {data && <article className="panel"><div className="panel-title"><div><h3>{whole ? '전체 기간' : `${period.from} ~ ${period.to}`}</h3><p className="panel-note">취소한 식사는 사용수량과 사용금액에서 뺀 값입니다. 합계 {usageCount(total.count)} · {krw(total.amount)}</p></div></div>
      {rows.length === 0 ? <p className="empty-state">조회한 조건의 사용 내역이 없습니다.</p> : <div className="table-wrap"><table className="usage-even-table merchant-usage-table">
        <thead><tr><th>일자</th><th>거래처명</th><th className="money">사용수량</th><th className="money">사용금액</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={`${row.date}-${row.key}`}><td>{row.date}</td><td>{row.name}</td><td className="money">{usageCount(row.count)}</td><td className="money">{krw(row.amount)}</td></tr>)}</tbody>
        <tfoot><tr><th scope="row" colSpan={2}>합계</th><td className="money"><strong>{usageCount(total.count)}</strong></td><td className="money"><strong>{krw(total.amount)}</strong></td></tr></tfoot>
      </table></div>}
    </article>}
  </AdminPage>;
}
function MerchantMonthlyUsage({ request }) {
  const maxYm = currentPeriodYm();
  const [company, setCompany] = useState('');
  const [from, setFrom] = useState(() => shiftPeriodYm(maxYm, -5));
  const [to, setTo] = useState(maxYm);
  const lastDay = new Date(Number(to.slice(0, 4)), Number(to.slice(5, 7)), 0).getDate();
  const query = [`from=${from}-01`, `to=${to}-${String(lastDay).padStart(2, '0')}`, company && `company=${encodeURIComponent(company)}`].filter(Boolean).join('&');
  const { data, loading, error, retry } = useMerchantUsage(request, query);
  const rows = (Array.isArray(data?.monthly) ? data.monthly : []).map((row) => ({ ym: row.ym, usedCount: Number(row.count ?? 0), usageAmount: Number(row.amount ?? 0) }));
  const total = rows.reduce((sum, row) => ({ count: sum.count + row.usedCount, amount: sum.amount + row.usageAmount }), { count: 0, amount: 0 });
  return <AdminPage title={null} description={null} showHeader={false} preview={false} className="merchant-regular-weight merchant-open-table merchant-usage-page company-usage-page">
    <div className="merchant-usage-filters" role="group" aria-label="월별 사용내역 조회 조건">
      <MerchantUsageCompanySelect companies={data?.companies ?? []} value={company} onChange={setCompany} disabled={loading && !data}/>
      <div className="merchant-usage-field"><span>기간 선택</span><MonthRangePicker from={from} to={to} max={maxYm} limit={USAGE_MONTH_LIMIT} disabled={loading} onChange={(first, last) => { setFrom(first); setTo(last); }}/></div>
    </div>
    <CompanyUsageState loading={loading && !data} error={error} retry={retry}/>
    {data && rows.length > 0 && <>
      <article className="panel"><div className="panel-title"><div><h3>{formatPeriodYm(rows[0].ym)} ~ {formatPeriodYm(rows.at(-1).ym)}</h3><p className="panel-note">취소한 식사는 사용수량과 사용금액에서 뺀 값입니다.</p></div></div>
        <div className="table-wrap"><table className="usage-month-table"><thead><tr><th>구분</th>{rows.map((row) => <th key={row.ym} className="money">{formatPeriodYm(row.ym)}</th>)}<th className="money">합계</th></tr></thead><tbody>
          <tr><th scope="row">사용수량</th>{rows.map((row) => <td key={row.ym} className="money">{usageCount(row.usedCount)}</td>)}<td className="money"><strong>{usageCount(total.count)}</strong></td></tr>
          <tr><th scope="row">사용금액</th>{rows.map((row) => <td key={row.ym} className="money">{krw(row.usageAmount)}</td>)}<td className="money"><strong>{krw(total.amount)}</strong></td></tr>
        </tbody></table></div>
      </article>
      <section className="usage-line-grid-2">
        <UsageLineChart title="월별 사용수량" rows={rows} valueKey="usedCount" format={usageCount}/>
        <UsageLineChart title="월별 사용금액" rows={rows} valueKey="usageAmount" format={krw}/>
      </section>
    </>}
  </AdminPage>;
}
// 식권충전: the restaurant admin puts vouchers into a member's wallet by hand (paid or free) and can take an unused charge back.
// The looks of the customer app, drawn small. Colours are the app's own (apps/customer/lib/theme/app_colors.dart).
const APP_THEME_SWATCHES = {
  sunny: { bg: '#F2EFEB', card: '#FFFFFF', primary: '#FADF4B', ink: '#1A1A1A', cta: '#1A1A1A', note: '밝은 노랑과 검정 버튼' },
  green: { bg: '#F4F6F8', card: '#FFFFFF', primary: '#10A05C', ink: '#17202B', cta: '#10A05C', note: '흰 바탕에 초록' },
  ticket: { bg: '#F6EFE2', card: '#FFFCF5', primary: '#E8502A', ink: '#2B2118', cta: '#E8502A', note: '크림색 종이와 주황' },
  lemon: { bg: '#FFFEF8', card: '#FFFFFF', primary: '#FFD21F', ink: '#22252B', cta: '#22252B', note: '흰 바탕에 부드러운 노랑' },
  dark: { bg: '#0A0D14', card: '#131A2A', primary: '#2C5FFF', ink: '#FFFFFF', cta: '#2C5FFF', note: '어두운 화면과 파랑' },
};

// 식당 관리 → 앱 테마. One of the five looks is always on. Customers who left the app's own setting on "선택 안 함" see it.
function MerchantAppTheme({ request }) {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [saved, setSaved] = useState('');
  useEffect(() => {
    let live = true;
    request('/admin/merchant/app-theme').then((next) => { if (live) setData(next); }).catch((error) => { if (live) setLoadError(error.message || '앱 테마 설정을 불러오지 못했어요.'); });
    return () => { live = false; };
  }, [request]);
  async function choose(id) {
    if (busy || id === data?.app_theme) return;
    setBusy(true); setProblem(''); setSaved('');
    try {
      const next = await request('/admin/merchant/app-theme', { method: 'PUT', body: JSON.stringify({ app_theme: id }) });
      setData(next);
      setSaved(`${next.options.find((option) => option.id === id)?.label ?? id} 테마로 저장했어요.`);
    } catch (error) { setProblem(error.message || '저장하지 못했어요.'); }
    finally { setBusy(false); }
  }
  const options = data?.options ?? [];
  const current = data?.app_theme ?? data?.default_app_theme ?? null;
  return <AdminPage title="앱 테마" description="손님 앱의 화면 모양을 고릅니다. 앱에서 화면 테마를 ‘선택 안 함’으로 둔 손님에게 적용됩니다." preview={false} className="app-theme-page">
    <article className="panel">
      {loadError && <div className="alert error" role="alert">{loadError}</div>}
      {data?.migration_required && <div className="alert error" role="alert">아직 저장할 수 없어요. 운영 DB에 0098_merchant_app_theme.sql 을 적용한 뒤 사용할 수 있습니다.</div>}
      {!data && !loadError && <p className="empty-state" role="status">불러오는 중입니다.</p>}
      {data && <>
        <div className="app-theme-grid" role="radiogroup" aria-label="앱 테마">
          {options.map((option) => <AppThemeChoice key={option.id} id={option.id} label={option.label} note={APP_THEME_SWATCHES[option.id]?.note ?? ''} swatch={APP_THEME_SWATCHES[option.id] ?? APP_THEME_SWATCHES.sunny} checked={current === option.id} disabled={busy} onChoose={choose}/>)}
        </div>
        {problem && <div className="alert error" role="alert">{problem}</div>}
        {saved && <div className="alert success" role="status">{saved}</div>}
        <ul className="app-theme-notes">
          <li>손님이 앱에서 직접 테마를 고른 경우에는 손님이 고른 테마가 그대로 보입니다.</li>
          <li>바꾼 테마는 손님이 앱을 다시 열거나 홈 화면을 새로 고칠 때 적용됩니다.</li>
          <li>테마 기능이 들어간 앱 버전부터 적용됩니다. 그 전 버전의 앱은 지금 모양 그대로입니다.</li>
        </ul>
      </>}
    </article>
  </AdminPage>;
}

function AppThemeChoice({ id, label, note, swatch, checked, disabled, onChoose }) {
  return <button type="button" role="radio" aria-checked={checked} className={`app-theme-choice${checked ? ' checked' : ''}`} disabled={disabled} onClick={() => onChoose(id)}>
    <span className="app-theme-swatch" aria-hidden="true" style={{ background: swatch.bg }}>
      <span className="app-theme-swatch-card" style={{ background: swatch.card }}><i style={{ background: swatch.ink }}/><i style={{ background: swatch.ink, opacity: .35, width: '46%' }}/><b style={{ background: swatch.cta }}/></span>
      <span className="app-theme-swatch-dot" style={{ background: swatch.primary }}/>
    </span>
    <span className="app-theme-name"><strong>{label}</strong><small>{note}</small></span>
    {checked && <span className="app-theme-check">적용 중</span>}
  </button>;
}

function MerchantVoucherCharge({ request }) {
  const [overview, setOverview] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [phone, setPhone] = useState('');
  const [member, setMember] = useState(null);
  const [searching, setSearching] = useState(false);
  const [form, setForm] = useState({ kind: 'paid', quantity: '1', unitPrice: '', productId: '', memo: '' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [revoking, setRevoking] = useState(null);       // charge being taken back
  const [revokeReason, setRevokeReason] = useState('');
  const keyRef = useRef(null);                           // one key per filled-in form, so a double press charges once
  useEffect(() => {
    let live = true;
    request('/admin/merchant/voucher-charge')
      .then((data) => { if (live) { setOverview(data); setLoadError(''); } })
      .catch((error) => { if (live) setLoadError(error.message || '식권충전 정보를 불러오지 못했어요.'); });
    return () => { live = false; };
  }, [request, reload]);
  const products = overview?.products ?? [];
  const product = products.find((item) => item.id === form.productId) ?? products[0] ?? null;
  useEffect(() => {
    if (!product) return;
    setForm((current) => (current.productId ? current : { ...current, productId: product.id, unitPrice: String(product.unit_price) }));
  }, [product?.id]);
  const set = (field) => (value) => { keyRef.current = null; setForm((current) => ({ ...current, [field]: value })); };
  const quantity = Number(form.quantity);
  const unitPrice = Number(form.unitPrice);
  const maxQuantity = overview?.max_quantity ?? 100;
  const quantityOk = Number.isInteger(quantity) && quantity >= 1 && quantity <= maxQuantity;
  const priceOk = form.kind === 'free' || (Number.isInteger(unitPrice) && unitPrice >= 1);
  const total = form.kind === 'paid' && quantityOk && priceOk ? quantity * unitPrice : 0;
  // An employee of a company with a subsidy contract here gets company (subsidy) vouchers, billed to the company like a purchase.
  const companyMode = member?.charge_mode === 'company';
  const companySubsidy = companyMode ? Number(member.company_subsidy_amount ?? 0) : 0;
  const restaurantSubsidy = companyMode ? Number(member.restaurant_subsidy_amount ?? 0) : 0;
  const employeePrice = (item) => Math.max(Number(item?.unit_price ?? 0) - companySubsidy - restaurantSubsidy, 0);
  const defaultPrice = (item, forMember) => {
    if (forMember?.charge_mode !== 'company') return String(item?.unit_price ?? '');
    const own = Number(item?.unit_price ?? 0) - Number(forMember.company_subsidy_amount ?? 0) - Number(forMember.restaurant_subsidy_amount ?? 0);
    return own > 0 ? String(own) : '';
  };
  // Free = old voucher exchange or service: nobody is billed (migration 0100).
  const companyCharge = quantityOk && form.kind === 'paid' ? quantity * companySubsidy : 0;

  async function search(event) {
    event.preventDefault();
    setProblem(''); setNotice(''); setMember(null); keyRef.current = null;
    const digits = phone.replace(/\D/g, '');
    if (!/^01\d{8,9}$/.test(digits)) { setProblem('휴대폰 번호를 끝까지 입력해 주세요. (예: 01012345678)'); return; }
    setSearching(true);
    try {
      const found = await request(`/admin/merchant/voucher-charge/member?phone=${encodeURIComponent(digits)}`);
      setMember(found);
      if (product) setForm((current) => ({ ...current, unitPrice: defaultPrice(product, found) }));
    }
    catch (error) { setProblem(error.message || '회원을 조회하지 못했어요.'); }
    finally { setSearching(false); }
  }
  async function charge(event) {
    event.preventDefault();
    if (!member || !product || !quantityOk || !priceOk || busy) return;
    const label = form.kind === 'paid' ? `유료 · ${companyMode ? '직원 부담 ' : ''}${krw(total)} (1장 ${krw(unitPrice)})` : `무료 지급${companyMode ? ' · 직원 부담 ₩0' : ''}`;
    const message = companyMode
      ? `${member.name}님(${member.phone})에게 회사(보조금) 식권 ${quantity}장을 넣을까요?\n\n· ${member.company_name ?? '회사'} 보조금 식권 — 앱의 회사 QR로 사용해요\n· ${label}\n· ${form.kind === 'free' ? '회사 청구 없음 (이전 식권 교환·서비스)' : `회사 청구 ${krw(companyCharge)} (1장 ${krw(companySubsidy)}, 구매한 식권처럼 회사 정산에 들어가요)${restaurantSubsidy > 0 ? `\n· 식당 부담 1장 ${krw(restaurantSubsidy)}` : ''}`}\n· 넣은 뒤에는 바로 사용할 수 있어요.`
      : `${member.name}님(${member.phone})에게 식권 ${quantity}장을 넣을까요?\n\n· ${label}\n· 넣은 뒤에는 회원이 바로 사용할 수 있어요.`;
    if (!window.confirm(message)) return;
    setBusy(true); setProblem(''); setNotice('');
    keyRef.current ??= crypto.randomUUID();
    try {
      const send = (extra = {}) => request('/admin/merchant/voucher-charge', { method: 'POST', body: JSON.stringify({
        user_id: member.user_id, product_id: product.id, quantity, kind: form.kind,
        ...(form.kind === 'paid' ? { unit_price: unitPrice } : {}), ...(form.memo.trim() ? { memo: form.memo.trim() } : {}),
        idempotency_key: keyRef.current, ...extra }) });
      let result;
      try { result = await send(); }
      catch (error) {
        // Charged within the last minute (perhaps a slow answer or a reload): ask before a second charge.
        if (error.code !== 'RECENT_CHARGE') throw error;
        if (!window.confirm(`⚠️ 중복 충전 확인\n${error.message}\n${member.name}님(${member.phone})에게 ${quantity}장을 또 넣을까요?`)) {
          setNotice('추가로 넣지 않았어요. 앞서 넣은 식권은 아래 충전 내역에서 확인해 주세요.');
          setReload((value) => value + 1);
          return;
        }
        result = await send({ confirm_repeat: true });
      }
      keyRef.current = null;
      setNotice(result.mode === 'company'
        ? `${member.name}님에게 회사(보조금) 식권 ${quantity}장을 넣었어요. 회사 식권 ${Number(result.balance ?? 0).toLocaleString('ko-KR')}장 · 회사 청구 ${krw(result.company_charge_amount ?? 0)}`
        : `${member.name}님에게 식권 ${quantity}장을 넣었어요. 보유 식권 ${Number(result.balance ?? 0).toLocaleString('ko-KR')}장`);
      setMember((current) => (current ? { ...current, voucher_balance: result.balance ?? current.voucher_balance } : current));
      setForm((current) => ({ ...current, quantity: '1', memo: '' }));
      setReload((value) => value + 1);
    } catch (error) { setProblem(error.message || '식권을 넣지 못했어요.'); }
    finally { setBusy(false); }
  }
  async function revoke(event) {
    event.preventDefault();
    if (!revoking || revokeReason.trim().length < 2 || busy) return;
    setBusy(true); setProblem(''); setNotice('');
    try {
      await request(`/admin/merchant/voucher-charge/${encodeURIComponent(revoking.order_id)}/revoke`, { method: 'POST', body: JSON.stringify({ reason: revokeReason.trim() }) });
      setNotice(`${revoking.member_name}님에게 넣은 ${revoking.mode === 'company' ? '회사 식권' : '식권'} ${revoking.quantity}장을 회수했어요.${revoking.mode === 'company' && revoking.company_charge_amount > 0 ? ` 회사 청구 ${krw(revoking.company_charge_amount ?? 0)}도 취소됐어요.` : ''}`);
      setRevoking(null); setRevokeReason(''); setMember(null);
      setReload((value) => value + 1);
    } catch (error) { setProblem(error.message || '회수하지 못했어요.'); }
    finally { setBusy(false); }
  }
  const items = overview?.items ?? [];
  return <AdminPage title={null} description={null} showHeader={false} preview={false} className="merchant-regular-weight merchant-open-table voucher-charge-page">
    {loadError && <div className="alert error" role="alert">{loadError} <button type="button" className="ghost" onClick={() => setReload((value) => value + 1)}>다시 시도</button></div>}
    {problem && <div className="alert error" role="alert">{problem}</div>}
    {notice && <div className="alert success" role="status" aria-live="polite">{notice}</div>}
    <article className="panel voucher-charge-panel"><div className="panel-title"><div><h3>식권충전</h3><p className="panel-note">휴대폰 번호로 회원을 찾아 식권을 직접 넣습니다. 누가 언제 넣었는지 아래 내역에 남습니다.</p></div></div>
      <form className="voucher-charge-search" aria-label="회원 조회" onSubmit={search}>
        <label><span>휴대폰 번호</span><input type="tel" inputMode="numeric" autoComplete="off" placeholder="01012345678" aria-label="휴대폰 번호" value={phone} onChange={(event) => setPhone(event.target.value)}/></label>
        <button type="submit" className="primary" disabled={searching}>{searching ? '조회 중…' : '조회'}</button>
      </form>
      {member && <>
        <dl className="voucher-charge-member" aria-label="조회한 회원">
          <div><dt>이름</dt><dd>{member.name}</dd></div>
          <div><dt>휴대폰</dt><dd>{member.phone}</dd></div>
          <div><dt>구분</dt><dd>{member.member_type}{member.company_name ? ` · ${member.company_name}` : ''}</dd></div>
          <div><dt>{companyMode ? '회사 식권' : '보유 식권'}</dt><dd><strong>{Number(member.voucher_balance ?? 0).toLocaleString('ko-KR')}장</strong></dd></div>
        </dl>
        {companyMode && <p className="alert info voucher-charge-company" role="note">회사 보조금 식권으로 들어가요. {member.company_name ?? '회사'} 보조금 계약 직원이라 앱의 회사 QR로 쓰는 회사 식권으로 넣어요. 유료는 1장마다 회사 보조금 {krw(companySubsidy)}이 구매한 식권처럼 회사에 청구되고{restaurantSubsidy > 0 ? ` (식당 부담 1장 ${krw(restaurantSubsidy)})` : ''}, 무료는 회사에 청구되지 않아요. 유료 1장 금액은 직원이 낸 돈(기본값 = 상품 단가 − 회사{restaurantSubsidy > 0 ? '·식당' : ''} 부담)입니다. 이전 식권을 교환해 줄 때는 무료를 고르세요.</p>}
        {products.length === 0 ? <p className="empty-state">식권 가격의 기준이 되는 판매 상품이 없습니다. 식당 관리 → 판매 상품에서 먼저 등록해 주세요.</p> :
        <form className="voucher-charge-form" aria-label="식권 넣기" onSubmit={charge}>
          <fieldset className="voucher-charge-kind"><legend>구분</legend>
            <label><input type="radio" name="voucher-charge-kind" checked={form.kind === 'paid'} onChange={() => set('kind')('paid')}/><span>유료 <small>{companyMode ? '직원 부담분을 현금·계좌이체로 받음 (매출에 포함)' : '현금·계좌이체로 받음 (매출에 포함)'}</small></span></label>
            <label><input type="radio" name="voucher-charge-kind" checked={form.kind === 'free'} onChange={() => set('kind')('free')}/><span>무료 <small>{companyMode ? '이전 식권 교환·서비스 (회사 청구 없음)' : '이전 식권 교환·서비스 (매출 아님)'}</small></span></label>
          </fieldset>
          <label><span>식권 매수</span><input type="number" min="1" max={maxQuantity} step="1" inputMode="numeric" aria-label="식권 매수" value={form.quantity} onChange={(event) => set('quantity')(event.target.value)}/></label>
          {form.kind === 'paid' && <>
            {products.length > 1 && <label><span>기준 상품</span><select aria-label="기준 상품" value={product?.id ?? ''} onChange={(event) => { const next = products.find((item) => item.id === event.target.value); keyRef.current = null; setForm((current) => ({ ...current, productId: event.target.value, unitPrice: next ? defaultPrice(next, member) : current.unitPrice })); }}>{products.map((item) => <option key={item.id} value={item.id}>{item.name} (1장 {krw(item.unit_price)}{companyMode ? ` · 직원 부담 ${krw(employeePrice(item))}` : ''})</option>)}</select></label>}
            <label><span>{companyMode ? '직원 부담 1장 금액 (원)' : '1장 금액 (원)'}</span><input type="number" min="1" step="1" inputMode="numeric" aria-label="1장 금액" value={form.unitPrice} onChange={(event) => set('unitPrice')(event.target.value)}/></label>
          </>}
          <label className="voucher-charge-memo"><span>메모 (선택)</span><input type="text" maxLength={200} aria-label="메모" placeholder={form.kind === 'paid' ? '예: 계좌이체 입금 확인' : '예: 불편 보상'} value={form.memo} onChange={(event) => set('memo')(event.target.value)}/></label>
          <div className="voucher-charge-submit"><span role="status">{!quantityOk ? `1~${maxQuantity}장 사이로 입력해 주세요.` : !priceOk ? '1장 금액을 입력해 주세요.' : companyMode ? `${form.kind === 'paid' ? `직원 부담 ${krw(total)}` : '직원 부담 ₩0'} · 회사 청구 ${krw(companyCharge)}` : form.kind === 'paid' ? `합계 ${krw(total)}` : '무료 지급 · ₩0'}</span><button type="submit" className="primary" disabled={busy || !quantityOk || !priceOk}>{busy ? '넣는 중…' : '추가'}</button></div>
        </form>}
      </>}
    </article>
    <article className="panel"><div className="panel-title"><div><h3>충전 내역</h3><p className="panel-note">최근 {items.length}건 · 아직 한 장도 쓰지 않은 충전만 회수할 수 있습니다.</p></div></div>
      {!overview && !loadError ? <p className="empty-state" role="status">충전 내역을 불러오는 중입니다.</p> : items.length === 0 ? <p className="empty-state">아직 수기로 넣은 식권이 없습니다.</p> :
      <div className="table-wrap"><table className="voucher-charge-table"><thead><tr><th>일시</th><th>회원</th><th>구분</th><th className="money">매수</th><th className="money">사용</th><th className="money">금액</th><th>메모</th><th>처리자</th><th>관리</th></tr></thead>
        <tbody>{items.map((item) => <tr key={item.order_id} className={item.status === 'revoked' ? 'voucher-charge-revoked' : undefined}>
          <td data-cell="time">{formatKoreanTimestamp(item.created_at)}</td><td data-cell="member">{item.member_name}<small> {item.member_phone}</small></td>
          <td data-cell="kind"><span className={`voucher-charge-badge ${item.kind}`}>{item.kind === 'paid' ? '유료' : '무료'}</span>{item.mode === 'company' && <small className="voucher-charge-company-tag" title={`회사 청구 ${krw(item.company_charge_amount ?? 0)}`}> 회사 식권{item.company_name ? ` · ${item.company_name}` : ''}</small>}</td>
          <td className="money" data-cell="quantity" data-label="매수">{Number(item.quantity).toLocaleString('ko-KR')}장</td><td className="money" data-cell="used" data-label="사용">{Number(item.used_count).toLocaleString('ko-KR')}장</td>
          <td className="money" data-cell="amount" data-label="금액">{krw(item.amount)}</td><td data-cell="memo" data-label="메모">{item.status === 'revoked' ? `회수: ${item.revoke_reason ?? '-'}` : item.memo || '-'}</td><td data-cell="by" data-label="처리자">{item.charged_by}</td>
          <td data-cell="action">{item.status === 'revoked' ? <span className="voucher-charge-badge revoked">회수됨</span> : item.can_revoke ? <button type="button" className="ghost" aria-label={`${item.member_name} ${item.quantity}장 회수`} disabled={busy} onClick={() => { setRevoking(item); setRevokeReason(''); setProblem(''); }}>회수</button> : <span className="panel-note">사용함</span>}</td>
        </tr>)}</tbody></table></div>}
    </article>
    {revoking && <div className="modal-backdrop" onClick={() => !busy && setRevoking(null)}><section className="invite-modal" role="dialog" aria-modal="true" aria-labelledby="voucher-revoke-title" onClick={(event) => event.stopPropagation()}>
      <h2 id="voucher-revoke-title">식권 회수</h2>
      <p>{revoking.member_name}님({revoking.member_phone})에게 넣은 식권 {revoking.quantity}장을 모두 회수합니다.{revoking.kind === 'paid' ? ` 이 충전의 ${krw(revoking.amount)}은 매출에서도 빠집니다. 받은 돈은 직접 돌려주셔야 합니다.` : ''}{revoking.mode === 'company' && revoking.company_charge_amount > 0 ? ` 회사 식권이라 회사 청구 ${krw(revoking.company_charge_amount ?? 0)}도 함께 취소됩니다.` : ''} 회수한 뒤에는 되돌릴 수 없습니다.</p>
      <form onSubmit={revoke}><label>회수 사유<input type="text" maxLength={200} autoFocus required aria-label="회수 사유" placeholder="예: 번호를 잘못 입력" value={revokeReason} onChange={(event) => setRevokeReason(event.target.value)}/></label>
        <div className="modal-actions"><button type="button" className="ghost" onClick={() => setRevoking(null)} disabled={busy}>취소</button><button type="submit" className="primary" disabled={busy || revokeReason.trim().length < 2}>{busy ? '회수 중…' : '회수'}</button></div></form>
    </section></div>}
  </AdminPage>;
}
// 식권환불: find a member by phone, one row per purchase, and refund every unused voucher of that purchase.
// The refund goes through the same endpoint as 실시간 매출 → 환불, which cancels the payment and closes the vouchers.
const REFUND_ORDER_STATES = { used_up: '환불할 식권 없음', manual: '식권충전에서 회수', processing: '환불 처리 중', refunded: '환불 완료', unavailable: '환불 불가 (결제 정보 없음)' };
const REFUND_REQUEST_STATES = { completed: '환불 완료', failed: '환불 실패', processing: '처리 중', check: '확인 필요' };
const refundCount = (value) => `${Number(value ?? 0).toLocaleString('ko-KR')}장`;
const refundMoney = (item) => [Number(item.refund_amount) > 0 || !Number(item.point_amount) ? krw(item.refund_amount) : null, Number(item.point_amount) > 0 ? `${Number(item.point_amount).toLocaleString('ko-KR')}P` : null].filter(Boolean).join(' + ');
// Kiwoom takes a cancel made on a later day out of that day's sales.
const refundProblem = (message) => (/취소가능 금액/.test(message ?? '') ? `${message} — 오늘 키움페이 매출이 환불 금액보다 적으면 거절돼요. 오늘 매출이 더 쌓인 뒤 다시 시도해 주세요.` : message);

function MerchantVoucherRefund({ request }) {
  const [recent, setRecent] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [phone, setPhone] = useState('');
  const [found, setFound] = useState(null);             // { digits, ...member, orders }
  const [searching, setSearching] = useState(false);
  const [confirming, setConfirming] = useState(null);   // purchase about to be refunded
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let live = true;
    request('/admin/merchant/voucher-refund')
      .then((data) => { if (live) { setRecent(data?.items ?? []); setLoadError(''); } })
      .catch((error) => { if (live) setLoadError(error.message || '환불 내역을 불러오지 못했어요.'); });
    return () => { live = false; };
  }, [request, reload]);
  const read = async (digits) => ({ ...await request(`/admin/merchant/voucher-refund/member?phone=${encodeURIComponent(digits)}`), digits });

  async function search(event) {
    event.preventDefault();
    setProblem(''); setNotice(''); setFound(null);
    const digits = phone.replace(/\D/g, '');
    if (!/^01\d{8,9}$/.test(digits)) { setProblem('휴대폰 번호를 끝까지 입력해 주세요. (예: 01012345678)'); return; }
    setSearching(true);
    try { setFound(await read(digits)); }
    catch (error) { setProblem(error.message || '회원을 조회하지 못했어요.'); }
    finally { setSearching(false); }
  }
  // The member may have eaten since the list was read, so the amount asked about is read again.
  async function ask(order) {
    if (busy) return;
    setBusy(true); setProblem(''); setNotice('');
    try {
      const fresh = await read(found.digits);
      setFound(fresh);
      const now = fresh.orders.find((item) => item.order_id === order.order_id);
      if (now?.state === 'refundable') setConfirming(now);
      else setProblem('그사이 식권을 사용했거나 이미 환불돼 환불할 수 없어요. 목록을 다시 확인해 주세요.');
    } catch (error) { setProblem(error.message || '환불 금액을 확인하지 못했어요.'); }
    finally { setBusy(false); }
  }
  async function refund() {
    if (!confirming || busy) return;
    setBusy(true); setProblem(''); setNotice('');
    try {
      const result = await request('/admin/merchant/refunds', { method: 'POST', body: JSON.stringify({ order_id: confirming.order_id, account_id: found.user_id }) });
      const done = { refund_amount: result?.refund_amount ?? confirming.refund_amount, point_amount: result?.point_amount ?? confirming.point_amount };
      setNotice(`${found.name}님에게 ${refundMoney(done)}을 환불했어요.`);
    } catch (error) { setProblem(refundProblem(error.message) || '환불하지 못했어요.'); }
    // Refused or done, both lists changed.
    try { setFound(await read(found.digits)); } catch { setFound(null); }
    setConfirming(null); setReload((value) => value + 1); setBusy(false);
  }
  const orders = found?.orders ?? [];
  const manualLeft = orders.some((item) => item.state === 'manual' && item.remaining_count > 0);
  return <AdminPage title={null} description={null} showHeader={false} preview={false} className="merchant-regular-weight merchant-open-table voucher-refund-page">
    {loadError && <div className="alert error" role="alert">{loadError} <button type="button" className="ghost" onClick={() => setReload((value) => value + 1)}>다시 시도</button></div>}
    {problem && <div className="alert error" role="alert">{problem}</div>}
    {notice && <div className="alert success" role="status" aria-live="polite">{notice}</div>}
    <article className="panel"><div className="panel-title"><div><h3>식권환불</h3><p className="panel-note">휴대폰 번호로 회원을 찾아 결제 건별로 환불합니다. 사용한 식권을 뺀 나머지가 모두 환불됩니다.</p></div></div>
      <form className="voucher-charge-search" aria-label="환불 회원 조회" onSubmit={search}>
        <label><span>휴대폰 번호</span><input type="tel" inputMode="numeric" autoComplete="off" placeholder="01012345678" aria-label="휴대폰 번호" value={phone} onChange={(event) => setPhone(event.target.value)}/></label>
        <button type="submit" className="primary" disabled={searching || busy}>{searching ? '조회 중…' : '조회'}</button>
      </form>
      {found && <>
        <dl className="voucher-charge-member" aria-label="조회한 회원">
          <div><dt>이름</dt><dd>{found.name}</dd></div>
          <div><dt>휴대폰</dt><dd>{found.phone}<small> {found.member_type}{found.company_name ? ` · ${found.company_name}` : ''}</small></dd></div>
          <div><dt>남은 식권</dt><dd>{refundCount(found.remaining_count)}</dd></div>
          <div><dt>환불 가능 금액</dt><dd><strong>{refundMoney({ refund_amount: found.refundable_amount, point_amount: found.refundable_points })}</strong></dd></div>
        </dl>
        {orders.length === 0 ? <p className="empty-state">이 회원이 결제한 내역이 없습니다.</p> :
        <div className="table-wrap"><table className="voucher-refund-table" aria-label="결제 목록"><thead><tr><th>결제일시</th><th>상품</th><th className="money">결제 금액</th><th className="money">사용</th><th className="money">남음</th><th className="money">환불 금액</th><th>관리</th></tr></thead>
          <tbody>{orders.map((item) => <tr key={item.order_id} className={item.state === 'refundable' ? undefined : 'voucher-refund-closed'}>
            <td>{formatKoreanTimestamp(item.purchased_at)}</td><td>{item.product_name ?? '식권'}</td>
            <td className="money">{krw(item.paid_amount)}</td><td className="money">{refundCount(item.used_count)}</td><td className="money">{refundCount(item.remaining_count)}</td>
            <td className="money">{item.state === 'refundable' ? <strong>{refundMoney(item)}</strong> : '-'}</td>
            <td>{item.state === 'refundable' ? <button type="button" className="ghost" aria-label={`${item.product_name ?? '식권'} ${refundMoney(item)} 환불`} disabled={busy} onClick={() => ask(item)}>환불</button> : <span className="panel-note">{REFUND_ORDER_STATES[item.state] ?? '-'}</span>}</td>
          </tr>)}</tbody></table></div>}
        {manualLeft && <p className="panel-note">식권충전으로 넣은 식권은 여기서 환불되지 않습니다. 식권충전 메뉴의 충전 내역에서 회수해 주세요.</p>}
      </>}
      <p className="panel-note">업체가 결제한 선구매 식권은 업체 정보 → 선구매에서 처리합니다.</p>
    </article>
    <article className="panel"><div className="panel-title"><div><h3>환불 내역</h3><p className="panel-note">최근 {(recent ?? []).length}건</p></div></div>
      {!recent && !loadError ? <p className="empty-state" role="status">환불 내역을 불러오는 중입니다.</p> : !(recent ?? []).length ? <p className="empty-state">아직 환불한 내역이 없습니다.</p> :
      <div className="table-wrap"><table className="voucher-refund-table" aria-label="환불 내역"><thead><tr><th>일시</th><th>회원</th><th>상품</th><th className="money">결제 금액</th><th className="money">매수</th><th className="money">환불 금액</th><th>처리자</th><th>결과</th></tr></thead>
        <tbody>{recent.map((item) => <tr key={item.id}>
          <td>{formatKoreanTimestamp(item.created_at)}</td><td>{item.member_name}<small> {item.member_phone}</small></td><td>{item.product_name ?? '식권'}</td>
          <td className="money">{krw(item.paid_amount)}</td><td className="money">{refundCount(item.refund_count)}</td><td className="money">{refundMoney(item)}</td><td>{item.requested_by}</td>
          <td className="voucher-refund-result"><span className={`voucher-refund-badge ${item.state}`}>{REFUND_REQUEST_STATES[item.state] ?? '-'}</span>{item.state !== 'completed' && item.failure_message && <small>{refundProblem(item.failure_message)}</small>}</td>
        </tr>)}</tbody></table></div>}
    </article>
    {confirming && <div className="modal-backdrop" onClick={() => !busy && setConfirming(null)}><section className="invite-modal" role="dialog" aria-modal="true" aria-labelledby="voucher-refund-title" onClick={(event) => event.stopPropagation()}>
      <h2 id="voucher-refund-title">{refundMoney(confirming)}을 환불할까요?</h2>
      <p>{found.name}님({found.phone})이 {formatKoreanTimestamp(confirming.purchased_at)}에 결제한 {confirming.product_name ?? '식권'}입니다.</p>
      <ul className="voucher-refund-facts">
        <li>결제 {krw(confirming.paid_amount)} · 사용 {refundCount(confirming.used_count)} · 남음 {refundCount(confirming.remaining_count)}</li>
        {confirming.total_count > 0 && <li>이 결제의 남은 식권 {refundCount(confirming.remaining_count)}은 더 이상 사용할 수 없습니다.</li>}
        {confirming.forfeited_bonus_count > 0 && <li>보너스 {refundCount(confirming.forfeited_bonus_count)}은 돈으로 돌려주지 않고 회수합니다.</li>}
        <li>결제한 방법으로 취소되며 되돌릴 수 없습니다.</li>
      </ul>
      <div className="modal-actions"><button type="button" className="ghost" onClick={() => setConfirming(null)} disabled={busy}>취소</button><button type="button" className="primary" onClick={refund} disabled={busy}>{busy ? '환불 중…' : '환불 확정'}</button></div>
    </section></div>}
  </AdminPage>;
}
// 선구매 현황: what the company bought in advance and how much is left, and 식권구매 through the payment provider.
function CompanyPrepurchaseScreen({ token }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError('');
    apiFetch('/admin/company-prepurchase', token, { signal: controller.signal })
      .then((loaded) => { if (!controller.signal.aborted) setData(loaded); })
      .catch((loadError) => { if (!controller.signal.aborted) setError(loadError.message || '선구매 현황을 불러오지 못했어요.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [token, reload]);
  const count = (value) => `${Number(value ?? 0).toLocaleString('ko-KR')}식`;
  const low = data?.low_remaining ?? 10;
  const items = data?.items ?? [];
  const several = items.length > 1;
  const canBuy = purchasableItems(data).length > 0;
  const [bought, setBought] = useState('');
  const [refundBatch, setRefundBatch] = useState(null);
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundError, setRefundError] = useState('');
  const companyRequest = (path, options) => apiFetch(path, token, options);
  const showRefund = items.some((item) => item.batches.some((batch) => batch.refund));
  async function withdrawRefund(batch) {
    if (refundBusy || !window.confirm('환불 요청을 취소할까요?')) return;
    setRefundBusy(true); setRefundError('');
    try { await companyRequest(`/admin/company-prepurchase/orders/${encodeURIComponent(batch.order_id)}/refund-request`, { method: 'DELETE' }); setBought('환불 요청을 취소했어요.'); setReload((value) => value + 1); }
    catch (withdrawError) { setBought(''); setRefundError(withdrawError.message || '환불 요청을 취소하지 못했어요.'); }
    finally { setRefundBusy(false); }
  }
  return <AdminPage title={null} description="미리 구매한 식권의 남은 수량과 구매 이력을 확인합니다." preview={false} className="merchant-regular-weight merchant-open-table company-prepurchase-page">
    {loading && <p className="empty-state" role="status">선구매 현황을 불러오는 중입니다.</p>}
    {error && <div className="alert error" role="alert">{error} <button type="button" className="ghost" onClick={() => setReload((value) => value + 1)}>다시 시도</button></div>}
    {bought && <div className="alert success" role="status" aria-live="polite">{bought}</div>}
    {refundError && <div className="alert error" role="alert">{refundError}</div>}
    {data && !error && canBuy && <div className="prepurchase-buy-bar"><PrepurchaseBuy data={data} apiBaseUrl={apiBaseUrl} request={(path, options) => apiFetch(path, token, options)} onPaid={(status) => { setBought(`식권 ${Number(status?.quantity ?? 0).toLocaleString('ko-KR')}식을 구매했어요.`); setReload((value) => value + 1); }}/></div>}
    {data && !loading && !error && <>
      {data.total_remaining === 0
        ? <div className="alert error" role="alert">남은 식권이 없어요. 지금은 회사 식권으로 결제할 수 없으니 {canBuy ? '식권구매로 충전해 주세요.' : '식당에 추가 구매를 요청해 주세요.'}</div>
        : data.total_remaining <= low && <div className="alert warning" role="status">남은 식권이 {count(data.total_remaining)}이에요. 곧 소진되니 {canBuy ? '식권구매로 충전해 주세요.' : '식당에 추가 구매를 요청해 주세요.'}</div>}
      <section className="prepurchase-summary" aria-label="선구매 요약">
        <article className="panel"><span>남은 수량</span><strong>{count(data.total_remaining)}</strong></article>
        <article className="panel"><span>사용한 수량</span><strong>{count(data.total_purchased - data.total_remaining)}</strong></article>
        <article className="panel"><span>구매한 수량</span><strong>{count(data.total_purchased)}</strong></article>
      </section>
      {items.map((item) => <article className="panel" key={item.merchant_id}>
        <div className="panel-title"><div><h3>{several ? `${item.merchant_name ?? '식당'} 구매 이력` : '구매 이력'}</h3><p className="panel-note">{several ? `남은 수량 ${count(item.remaining_quantity)} · ` : ''}먼저 구매한 식권부터 차례로 사용돼요. {canBuy ? '위 식권구매로 직접 구매하거나 식당에 등록을 요청할 수 있어요.' : '구매 등록은 식당에서 합니다.'}</p></div></div>
        {item.batches.length === 0 ? <p className="empty-state">아직 구매 이력이 없어요.</p> : <div className="table-wrap"><table className="usage-even-table"><thead><tr><th>구매일</th><th className="money">구매 수량</th><th className="money">단가</th><th className="money">구매 금액</th><th className="money">사용</th><th className="money">남음</th><th>결제 방법</th>{showRefund && <th>환불</th>}</tr></thead><tbody>
          {item.batches.map((batch) => <tr key={batch.id}><td>{String(batch.purchased_at ?? '').slice(0, 10)}</td><td className="money">{count(batch.purchase_quantity)}</td><td className="money">{krw(batch.unit_price)}</td><td className="money">{krw(batch.total_amount)}</td><td className="money">{count(batch.used_quantity)}</td><td className="money">{count(batch.remaining_quantity)}</td><td>{paidByLabel(batch.paid_by)}</td>{showRefund && <td><PrepurchaseRefundCell batch={batch} busy={refundBusy} onRequest={setRefundBatch} onWithdraw={withdrawRefund}/></td>}</tr>)}
        </tbody></table></div>}
      </article>)}
      {(data.refunded ?? []).length > 0 && <article className="panel"><div className="panel-title"><div><h3>환불 내역</h3><p className="panel-note">환불된 구매는 구매 이력과 수량 합계에서 빠집니다.</p></div></div><div className="table-wrap"><table className="usage-even-table"><thead><tr><th>환불일</th><th>식당</th><th className="money">수량</th><th className="money">환불 금액</th><th>사유</th></tr></thead><tbody>{data.refunded.map((row, index) => <tr key={`${row.refunded_at}-${index}`}><td>{new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date(row.refunded_at))}</td><td>{row.merchant_name ?? '-'}</td><td className="money">{count(row.quantity)}</td><td className="money">{krw(row.amount)}</td><td>{row.reason || '-'}</td></tr>)}</tbody></table></div></article>}
      {refundBatch && <PrepurchaseRefundDialog batch={refundBatch} request={companyRequest} onClose={() => setRefundBatch(null)} onDone={(message) => { setRefundBatch(null); setBought(message); setReload((value) => value + 1); }}/>}
      <p className="panel-note">누가 언제 사용했는지는 '사용 내역'에서 볼 수 있어요.</p>
    </>}
  </AdminPage>;
}

function CompanyTaxInvoiceScreen({ token, prepaidOnly = false }) {
  const { rows: loadedRows, error, warning, loading, reload } = useSettlementV2Rows(token, false);
  const rows = (loadedRows ?? []).filter((row) => row.tax_invoice_status !== 'not_requested');
  const [actionError, setActionError] = useState('');
  const [pendingId, setPendingId] = useState('');
  async function openDocument(row, kind) {
    if (pendingId) return;
    setPendingId(row.id); setActionError('');
    try {
      await openDocumentInNewWindow(window.open.bind(window), async () => {
        const data = await apiFetch(`/company/settlements/${encodeURIComponent(row.id)}/tax-invoice/${kind}-url`, token);
        return data?.url;
      });
    } catch (documentError) { setActionError(documentError.message); }
    finally { setPendingId(''); }
  }
  return <AdminPage title={null} description="" showHeader={false} preview={false} className="merchant-regular-weight merchant-open-table">
    {(error || actionError) && <div className="alert error" role="alert">{actionError || error} <button type="button" className="ghost" onClick={reload} disabled={loading || Boolean(pendingId)}>다시 시도</button></div>}
    {warning && <div className="alert warning" role="alert">{warning} <button type="button" className="ghost" onClick={reload} disabled={loading}>다시 시도</button></div>}
    <CompanyPrepurchaseTaxInvoices request={(path, options) => apiFetch(path, token, options)}/>
    {/* A company that is never billed monthly has no settlement invoices to list. */}
    {!prepaidOnly && <article className="panel"><div className="panel-title employee-panel-actions"><span className="badge">수신 전용</span></div>{loadedRows === null ? <SettlementV2Empty text="세금계산서 내역을 불러오는 중입니다"/> : <><div className="table-wrap"><table><thead><tr><th>정산월</th><th>작성일자</th><th className="money">합계</th><th>세금계산서 상태</th><th>발행일시</th><th>승인번호</th><th>문서</th></tr></thead><tbody>{rows.map((row) => { const documentReady = hasInvoiceDocument(row); return <tr key={row.id}><td><strong>{row.period_start.slice(0, 7)}</strong></td><td>{row.invoice?.written_at || '미확정'}</td><td className="money">{krw(row.total_amount)}</td><td><SettlementV2Status type="invoice" value={row.tax_invoice_status}/></td><td>{formatKoreanTimestamp(row.invoice?.issued_at)}</td><td>{row.invoice?.approval_number || '미수신'}</td><td>{documentReady ? <div className="row-actions"><button type="button" className="ghost settlement-v2-inline-action" disabled={Boolean(pendingId)} onClick={() => openDocument(row, 'view')}><FileText size={14}/> 보기</button><button type="button" className="ghost settlement-v2-inline-action" disabled={Boolean(pendingId)} onClick={() => openDocument(row, 'pdf')}><Download size={14}/> PDF</button></div> : <span className="panel-note">{TAX_INVOICE_STATUS[row.tax_invoice_status]} · 문서 없음</span>}</td></tr>; })}</tbody></table></div>{rows.length === 0 && <SettlementV2Empty />}</>}</article>}
  </AdminPage>;
}

function CompanyInfoScreen({ company, busy, onSave, onSettings }) {
  const emptyForm = { name: '', biz_reg_no: '', sub_biz_no: '', representative_name: '', business_type: '', business_item: '', address: '', contact_name: '', contact_phone: '', tax_invoice_email: '' };
  const valuesFrom = (item) => Object.fromEntries(Object.keys(emptyForm).map((key) => [key, item?.[key] ?? (key === 'tax_invoice_email' ? item?.contact_email ?? '' : '')]));
  const [form, setForm] = useState(() => valuesFrom(company));
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    setForm(valuesFrom(company));
    setEditing(false);
  }, [company]);
  const field = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));
  const beginEdit = () => { setForm(valuesFrom(company)); setEditing(true); };
  const cancelEdit = () => { setForm(valuesFrom(company)); setEditing(false); };
  return <AdminPage title={null} description="업체 상세에 표시할 사업자정보와 세금계산서 수신 정보를 관리합니다." actions={onSettings ? <button type="button" className="account-settings-button" onClick={onSettings} aria-label="관리자 정보 설정" title="관리자 정보 설정"><Settings size={20}/></button> : null} preview={false} className="merchant-regular-weight supplier-info-page">
    <form className="panel supplier-info-card" onSubmit={async (event) => { event.preventDefault(); await onSave(form); }}>
      <div className="panel-title supplier-info-card-title">
        <div className="supplier-edit-actions">
          <button type="button" className="ghost supplier-capsule-button" onClick={beginEdit} disabled={editing || busy}>수정</button>
          <button type="button" className="ghost supplier-capsule-button" onClick={cancelEdit} disabled={!editing || busy}>취소</button>
          <button type="submit" className="primary supplier-capsule-button" disabled={!editing || busy}>{busy ? '저장 중' : '저장'}</button>
        </div>
      </div>
      <div className="supplier-info-fields">
        <label>사업자등록번호<input value={form.biz_reg_no} onChange={field('biz_reg_no')} disabled={!editing} required /></label>
        <label>종사업장번호<input value={form.sub_biz_no} onChange={field('sub_biz_no')} disabled={!editing} inputMode="numeric" maxLength={4} pattern="[0-9]{4}" title="숫자 4자리 (예: 0001). 종사업장이 아니면 비워 두세요." placeholder="없으면 비워 두세요" /></label>
        <label>상호<input value={form.name} onChange={field('name')} disabled={!editing} required /></label>
        <label>대표자<input value={form.representative_name} onChange={field('representative_name')} disabled={!editing} /></label>
        <label>업태<input value={form.business_type} onChange={field('business_type')} disabled={!editing} /></label>
        <label>종목<input value={form.business_item} onChange={field('business_item')} disabled={!editing} /></label>
        <label className="wide">사업장주소<input value={form.address} onChange={field('address')} disabled={!editing} /></label>
        <label>담당자명<input value={form.contact_name} onChange={field('contact_name')} disabled={!editing} /></label>
        <label>연락처<input value={form.contact_phone} onChange={field('contact_phone')} disabled={!editing} /></label>
        <label className="wide">세금계산서 수신 이메일<input type="email" value={form.tax_invoice_email} onChange={field('tax_invoice_email')} disabled={!editing} /></label>
      </div>
    </form>
  </AdminPage>;
}

function CompanyMerchantsScreen({ token }) {
  const [items, setItems] = useState(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState(null);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const reload = async () => {
    try { setItems((await apiFetch('/admin/company/merchants', token)).items ?? []); }
    catch (loadError) { setError(loadError.message); setItems([]); }
  };
  useEffect(() => { reload(); }, [token]);
  const search = async (event) => {
    event.preventDefault();
    if (!query.trim()) return;
    setError('');
    try { setResults((await apiFetch(`/admin/company/merchants/search?q=${encodeURIComponent(query.trim())}`, token)).items ?? []); }
    catch (searchError) { setError(searchError.message); }
  };
  const act = async (merchant, action) => {
    if (action === 'pause' && !window.confirm(`'${merchant.name}' 이용을 중지할까요? 사원들이 이 식당에서 장부·보조금 결제를 할 수 없게 됩니다.`)) return;
    setBusyId(merchant.id); setError('');
    try {
      await apiFetch(`/admin/company/merchants/${merchant.id}/${action}`, token, { method: 'POST' });
      await reload();
      setResults((current) => current?.map((row) => row.id === merchant.id ? { ...row, link_status: action === 'link' ? 'active' : 'paused' } : row) ?? current);
    } catch (actionError) { setError(actionError.message); }
    finally { setBusyId(''); }
  };
  const statusLabel = (item) => item.link_status === 'active' ? (item.price_configured === false ? '이용 중 · 식당 단가 설정 대기' : '이용 중') : '중지됨';
  return <AdminPage title={null} description="사원들이 장부·보조금으로 이용할 식당을 회사가 직접 선택합니다. 식당은 회사를 임의로 추가할 수 없어요." preview={false} className="merchant-regular-weight">
    {error && <div className="alert error">{error}</div>}
    <article className="panel">
      <div className="panel-title"><h3>이용 식당</h3></div>
      {items === null ? <p className="empty-state">불러오는 중…</p> : items.length === 0 ? <p className="empty-state">아직 이용 중인 식당이 없어요. 아래에서 식당을 검색해 추가하세요.</p>
        : <div className="product-list">{items.map((item) => <article className="product-item" key={item.id}>
            <div className="product-copy"><strong>{item.name}</strong><span>{[item.category, item.address].filter(Boolean).join(' · ') || '-'}</span><span>{statusLabel(item)}</span></div>
            {item.link_status === 'active'
              ? <button type="button" className="ghost" disabled={busyId === item.id} onClick={() => act(item, 'pause')}>이용 중지</button>
              : <button type="button" className="primary" disabled={busyId === item.id} onClick={() => act(item, 'link')}>다시 이용</button>}
          </article>)}</div>}
    </article>
    <article className="panel">
      <div className="panel-title"><h3>식당 추가</h3></div>
      <form className="inline-form" onSubmit={search}>
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="식당 이름으로 검색" maxLength={40} />
        <button type="submit" className="primary">검색</button>
      </form>
      {results !== null && (results.length === 0 ? <p className="empty-state">검색 결과가 없어요.</p>
        : <div className="product-list">{results.map((row) => <article className="product-item" key={row.id}>
            <div className="product-copy"><strong>{row.name}</strong><span>{[row.category, row.address].filter(Boolean).join(' · ') || '-'}</span></div>
            {row.link_status === 'active' ? <span className="badge">이용 중</span>
              : <button type="button" className="primary" disabled={busyId === row.id} onClick={() => act(row, 'link')}>{row.link_status === 'paused' ? '다시 이용' : '추가'}</button>}
          </article>)}</div>)}
    </article>
  </AdminPage>;
}

function CompanyScreen({ section, company, busy, onSaveCompany, onSettings, onCompanyInfo, token, scopeId, prepaidOnly = false, subsidyOnly = false }) {
  const usageSection = ['daily-usage', 'employee-usage'].includes(section);
  const [usageYm, setUsageYm] = useState(currentPeriodYm);
  const [usage, setUsage] = useState(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState('');
  const [usageReload, setUsageReload] = useState(0);
  const words = subsidyOnly ? SUBSIDY_WORDS : USAGE_WORDS;
  const loadUsage = useCallback((ym, signal) => apiFetch(`/admin/company-usage${subsidyOnly ? '/subsidy' : ''}?ym=${encodeURIComponent(ym)}`, token, { signal })
    .then((payload) => (subsidyOnly ? mapCompanySubsidy : mapCompanyUsage)(payload, ym)), [token, subsidyOnly]);

  useEffect(() => {
    if (!usageSection) return undefined;
    const controller = new AbortController();
    setUsageLoading(true);
    setUsageError('');
    setUsage(null);
    loadUsage(usageYm, controller.signal).then((loaded) => {
      if (!controller.signal.aborted) setUsage(loaded);
    }).catch((loadError) => { if (!controller.signal.aborted) setUsageError(loadError.message || '이용 현황을 불러오지 못했어요.'); })
      .finally(() => { if (!controller.signal.aborted) setUsageLoading(false); });
    return () => controller.abort();
  }, [loadUsage, usageYm, usageReload, usageSection]);

  if (section === 'company-info') return <CompanyInfoScreen company={company} busy={busy} onSave={onSaveCompany} onSettings={onSettings} />;
  if (section === 'company-prepurchase') return <CompanyPrepurchaseScreen token={token} />;
  if (section === 'company-billing') return <CompanySettlementScreen token={token} company={company} onCompanyInfo={onCompanyInfo} />;
  if (section === 'company-tax-invoices') return <CompanyTaxInvoiceScreen token={token} company={company} prepaidOnly={prepaidOnly} />;
  if (section === 'company-merchants') return <CompanyMerchantsScreen token={token} />;
  const screens = {
    'company-dashboard': CompanyDashboard,
    'daily-usage': CompanyDailyUsage,
    'monthly-usage': CompanyMonthlyUsage,
    'employee-usage': CompanyEmployeeUsage,
  };
  const Screen = screens[section];
  return Screen ? <Screen token={token} scopeId={scopeId} companyName={company?.name} words={words} loadUsage={loadUsage} usage={usage} ym={usageYm} onYmChange={setUsageYm} loading={usageLoading} error={usageError} retry={() => setUsageReload((value) => value + 1)} /> : null;
}

function Dashboard({ session, onLogout }) {
  const token = session.access_token;
  const [me, setMe] = useState(null);
  const [accountSettingsOpen, setAccountSettingsOpen] = useState(false);
  const [accountSettingsForm, setAccountSettingsForm] = useState({ display_name: '', merchant_name: '', admin_phone: '', password: '', password_confirm: '' });
  const [requests, setRequests] = useState([]);
  const [settlements, setSettlements] = useState(null);
  const [voucherProducts, setVoucherProducts] = useState([]);
  const [voucherProductsMigrationRequired, setVoucherProductsMigrationRequired] = useState(false);
  const [coupons, setCoupons] = useState([]);
  const [couponsMigrationRequired, setCouponsMigrationRequired] = useState(false);
  const [couponLoadError, setCouponLoadError] = useState('');
  const [notifications, setNotifications] = useState([]);
  const [notificationsMigrationRequired, setNotificationsMigrationRequired] = useState(false);
  const [paymentAlertDay, setPaymentAlertDay] = useState(todayInput());
  const [unreadPaymentCount, setUnreadPaymentCount] = useState(0);
  const notifiedPaymentIdsRef = useRef(new Set());
  const paymentFeedReadyRef = useRef(false);
  const paymentAlertsVisibleRef = useRef(false);
  const transactionRefreshVersionRef = useRef(0);
  const [cropRequest, setCropRequest] = useState(null);
  const [dailyMenu, setDailyMenu] = useState(null);
  const [dailyMenuForm, setDailyMenuForm] = useState({ service_date: todayInput(), title: '오늘 뷔페 메뉴', menu_text: '', image_urls: [] });
  const [merchantCompanies, setMerchantCompanies] = useState(null);
  const [prepurchaseRefreshVersion, setPrepurchaseRefreshVersion] = useState(0);
  const [merchantSection, setMerchantSection] = useState('main');
  const [companyManagementTab, setCompanyManagementTab] = useState('company-list');
  const [restaurantManagementTab, setRestaurantManagementTab] = useState('daily-menu');
  const [merchantUsageTab, setMerchantUsageTab] = useState('usage-by-company');
  const merchantContentSection = merchantSection === 'companies'
    ? companyManagementTab
    : merchantSection === 'restaurant-management' ? restaurantManagementTab : merchantSection;
  const [companySection, setCompanySection] = useState('company-dashboard');
  const [companyUsageTab, setCompanyUsageTab] = useState('employee-usage');
  const companyContentSection = companySection === 'company-usage' ? companyUsageTab : companySection;
  const [newCompanyForm, setNewCompanyForm] = useState({ name: '', contact_email: '', contact_phone: '' });
  const [contactEmailEdit, setContactEmailEdit] = useState(null);
  const [contactPhoneEdit, setContactPhoneEdit] = useState(null);
  const [transactions, setTransactions] = useState(null);
  const [employees, setEmployees] = useState(null);
  const [mealPolicy, setMealPolicy] = useState(null);
  const [mealPolicyForm, setMealPolicyForm] = useState({ enabled: false, lunch_enabled: true, dinner_enabled: true, lunch_start: '11:00', lunch_end: '14:00', dinner_start: '17:30', dinner_end: '20:30', daily_count_limit: '' });
  const [employeeTxModal, setEmployeeTxModal] = useState(null);
  const [employeeBulkOpen, setEmployeeBulkOpen] = useState(false);
  const [employeeAddOpen, setEmployeeAddOpen] = useState(false);
  const [employeeManageModal, setEmployeeManageModal] = useState(null);
  const [employeeManageForm, setEmployeeManageForm] = useState({ department: '', display_name: '', employee_no: '', phone: '', charge_amount: '', target_balance: '' });
  const [merchantQr, setMerchantQr] = useState(null);
  const [platformMerchants, setPlatformMerchants] = useState(null);
  const [inviteModal, setInviteModal] = useState(null);
  const [contractModal, setContractModal] = useState(null);
  const [contractForm, setContractForm] = useState({ settlement_cycle: 'month_end', settlement_day: '25', unit_price: '', subsidy_enabled: false, prepurchase_enabled: false, company_subsidy_amount: '0', restaurant_subsidy_amount: '0', tax_type: 'unclassified' });
  const [busy, setBusy] = useState(false);
  const [themeId, setThemeId] = useState(readLastTheme);
  const [themeSaving, setThemeSaving] = useState(false);
  const [dashboardBooting, setDashboardBooting] = useState(true);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const isMerchantAdmin = me?.role === 'merchant_admin';
  // `acting`: a platform admin opened one company's screens (회사 정보, 사원 관리).
  const acting = me?.role === 'platform_admin' ? (me?.acting ?? null) : null;
  const isPlatformAdmin = me?.role === 'platform_admin' && !acting;
  const isCompanyAdmin = me?.role === 'company_admin' || !!acting;
  // Prepaid (선구매) companies get their own menu; billing menus go when nothing is ever billed.
  const [companyPrepurchase, setCompanyPrepurchase] = useState(null);
  useEffect(() => {
    if (me?.role !== 'company_admin') { setCompanyPrepurchase(null); return undefined; }
    let cancelled = false;
    apiFetch('/admin/company-prepurchase', token).then((data) => { if (!cancelled) setCompanyPrepurchase(data); }).catch(() => { if (!cancelled) setCompanyPrepurchase(null); });
    return () => { cancelled = true; };
  }, [token, me?.role, me?.company_id]);
  const showCompanyLegacy = isCompanyAdmin && companySection === 'legacy-employees';
  const themeContext = useMemo(() => themeContextFor(themeId), [themeId]);

  useEffect(() => { applyThemeToDocument(themeId); rememberLastTheme(themeId); }, [themeId]);

  // Theme is saved per account (app_users.admin_ui_theme). Apply first so the
  // switch feels instant; roll back if the server refuses.
  async function changeTheme(nextId) {
    const next = normalizeThemeId(nextId);
    const previous = themeId;
    if (next === previous || themeSaving) return;
    setThemeId(next); setThemeSaving(true); setError('');
    try {
      const saved = await apiFetch('/me/preferences', token, { method: 'PATCH', body: JSON.stringify({ admin_theme: next }) });
      setThemeId(normalizeThemeId(saved?.admin_theme ?? next));
      setMe((current) => current ? { ...current, admin_theme: next } : current);
    } catch (themeError) {
      setThemeId(previous);
      setError(`화면 테마를 저장하지 못했어요: ${themeError.message}`);
    } finally { setThemeSaving(false); }
  }
  const merchantRequest = useMemo(() => (path, options) => apiFetch(path, token, options), [token]);
  const inviteLink = (invite) => invite?.token ? `${window.location.origin}/?invite=${invite.token}` : '';

  async function copyInviteLink() {
    if (!inviteModal?.link) return;
    try {
      await navigator.clipboard.writeText(inviteModal.link);
      setMessage('초대링크를 복사했어요.');
    } catch {
      setError('자동 복사가 막혔어요. 링크 입력칸을 길게 눌러 직접 복사해 주세요.');
    }
  }

  const merchantPayUrl = merchantQr?.qr_token ? `${window.location.origin}/pay?qr=${encodeURIComponent(merchantQr.qr_token)}` : '';
  const merchantQrImageUrl = merchantPayUrl ? `https://api.qrserver.com/v1/create-qr-code/?size=260x260&margin=14&data=${encodeURIComponent(merchantPayUrl)}` : '';

  function playPaymentChime() {
    const audio = getPaymentSuccessAudio();
    if (!audio) return;
    audio.pause();
    audio.currentTime = 0;
    audio.volume = 1;
    audio.play().catch(() => {});
  }

  async function copyMerchantPayUrl() {
    if (!merchantPayUrl) return;
    try {
      await navigator.clipboard.writeText(merchantPayUrl);
      setMessage('결제 QR 링크를 복사했어요.');
    } catch {
      setError('자동 복사가 막혔어요. QR 링크를 직접 복사해 주세요.');
    }
  }

  function openAccountSettings() {
    setAccountSettingsForm({ display_name: me?.display_name ?? '', merchant_name: merchantQr?.merchant?.name ?? '', admin_phone: formatMobile(me?.admin_phone ?? ''), password: '', password_confirm: '' });
    setError('');
    setAccountSettingsOpen(true);
  }

  async function saveAccountSettings(event) {
    event.preventDefault();
    const displayName = accountSettingsForm.display_name.trim();
    const merchantName = accountSettingsForm.merchant_name.trim();
    const password = accountSettingsForm.password;
    if (!displayName) { setError('관리자 이름을 입력해 주세요.'); return; }
    if (isMerchantAdmin && !merchantName) { setError('식당 이름을 입력해 주세요.'); return; }
    if (password && password.length < 6) { setError('새 비밀번호는 6자 이상 입력해 주세요.'); return; }
    if (password !== accountSettingsForm.password_confirm) { setError('새 비밀번호 확인이 일치하지 않아요.'); return; }
    const adminPhone = accountSettingsForm.admin_phone.trim();
    if (adminPhone && !isMobileNumber(adminPhone)) { setError('휴대폰 번호를 010으로 시작하는 숫자로 입력해 주세요.'); return; }
    setBusy(true); setError(''); setMessage('');
    try {
      if (adminPhone && mobileDigits(adminPhone) !== (me?.admin_phone ?? '')) {
        const saved = await apiFetch('/me/admin-phone', token, { method: 'PUT', body: JSON.stringify({ phone: mobileDigits(adminPhone) }) });
        setMe((current) => ({ ...current, admin_phone: saved.admin_phone }));
      }
      if (displayName !== me?.display_name) {
        const updated = await apiFetch('/me', token, {
          method: 'PATCH', body: JSON.stringify({ display_name: displayName }),
        });
        setMe((current) => ({ ...current, display_name: updated.display_name }));
      }
      if (isMerchantAdmin && merchantName !== merchantQr?.merchant?.name) {
        const updatedMerchant = await apiFetch('/admin/merchant/profile', token, {
          method: 'PATCH', body: JSON.stringify({ name: merchantName }),
        });
        setMerchantQr((current) => ({ ...current, merchant: { ...current?.merchant, ...updatedMerchant } }));
      }
      if (password) {
        const { error: passwordError } = await supabase.auth.updateUser({ password });
        if (passwordError) throw passwordError;
      }
      setAccountSettingsOpen(false);
    } catch (settingsError) { setError(settingsError.message); }
    finally { setBusy(false); }
  }

  async function saveMerchantSupplierProfile(form) {
    setBusy(true); setError(''); setMessage('');
    try {
      const updated = await apiFetch('/admin/merchant/profile', token, {
        method: 'PATCH', body: JSON.stringify(form),
      });
      setMerchantQr((current) => ({ ...current, merchant: { ...current?.merchant, ...updated } }));
      setMessage('공급자 정보를 저장했어요.');
      return updated;
    } catch (supplierError) {
      setError(supplierError.message);
      return null;
    } finally { setBusy(false); }
  }

  async function saveCompanyProfile(form) {
    setBusy(true); setError(''); setMessage('');
    try {
      const updated = await apiFetch('/me/company', token, {
        method: 'PATCH', body: JSON.stringify(form),
      });
      setMe((current) => ({ ...current, company: updated.company }));
      setMessage('회사 정보를 저장했어요. 업체 목록 상세에도 동일하게 표시됩니다.');
    } catch (companyError) { setError(companyError.message); }
    finally { setBusy(false); }
  }

  async function copyCompanyInviteCode() {
    if (!me?.invite_code) return;
    try {
      await navigator.clipboard.writeText(me.invite_code);
      setMessage('초대코드를 복사했어요.');
    } catch {
      setError('자동 복사가 막혔어요. 초대코드를 직접 복사해 주세요.');
    }
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  }

  function downloadMerchantQrPdf() {
    if (!merchantPayUrl || !merchantQrImageUrl) return;
    const merchantName = escapeHtml(merchantQr?.merchant?.name ?? '그린잇 식당');
    const win = window.open('', '_blank', 'width=720,height=900');
    if (!win) {
      setError('팝업이 차단됐어요. 브라우저 팝업 허용 후 다시 눌러 주세요.');
      return;
    }
    win.document.write(`<!doctype html><html><head><title>${merchantName} 결제 QR</title><style>body{font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;margin:0;padding:34px;background:#f3fbf4;color:#14351f}.sheet{max-width:520px;margin:0 auto;background:white;border:2px solid #cdebd5;border-radius:28px;padding:34px;text-align:center}.brand{font-size:18px;font-weight:900;color:#2fb865;letter-spacing:.08em}.title{font-size:32px;font-weight:1000;margin:14px 0 6px}.merchant{font-size:22px;font-weight:900;margin-bottom:22px}.qr{width:300px;height:300px;border:12px solid #eaf7ec;border-radius:24px}.help{font-size:17px;font-weight:800;line-height:1.55;color:#5c7a66}.url{word-break:break-all;font-size:12px;color:#5c7a66;margin-top:18px}@media print{body{background:white}.sheet{box-shadow:none;border-color:#14351f}}</style></head><body><section class="sheet"><div class="brand">GREENEATGO PAYMENT</div><div class="title">직원 결제 QR</div><div class="merchant">${merchantName}</div><img class="qr" src="${merchantQrImageUrl}"/><p class="help">직원 앱으로 스캔하면<br/>회사 계약 단가로 바로 결제됩니다.</p><p class="url">${merchantPayUrl}</p></section><script>window.onload=()=>setTimeout(()=>window.print(),500)</script></body></html>`);
    win.document.close();
  }
  const merchantKpis = useMemo(() => merchantRecentKpis(transactions, paymentAlertDay), [transactions, paymentAlertDay]);
  const cards = useMemo(() => isPlatformAdmin ? [
    ['권한', '플랫폼 운영자', WalletCards, 'brown'],
    ['식당', platformMerchants ? `${platformMerchants.items.length}곳` : '조회 중', Coffee, 'green'],
  ] : isMerchantAdmin ? [
    ['오늘 매출 (최근 내역)', krw(merchantKpis.amount), WalletCards, 'brown'],
    ['오늘 결제 (최근 내역)', `${merchantKpis.count}건`, BarChart3, 'orange'],
    ['불러온 거래', transactions ? `${merchantKpis.loadedCount}건` : '조회 중', CreditCard, 'green'],
    ['전체 거래', merchantKpis.totalCount === null ? '조회 중' : `${merchantKpis.totalCount}건`, FileText, 'orange'],
  ] : [
    ['가입 요청', `${requests.length}명`, Users, 'orange'],
    ['직원', employees ? `${employees.items.length}명` : '조회 중', WalletCards, 'brown'],
  ], [isPlatformAdmin, isMerchantAdmin, requests.length, platformMerchants, employees, merchantKpis, transactions]);

  const recentPaymentAlerts = useMemo(() => (filterMerchantTransactions(transactions)?.items ?? [])
    .filter((item) => !['refund', 'cancel'].includes(item.kind) && item.created_at && new Date(item.created_at).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }) === paymentAlertDay)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, 10), [transactions, paymentAlertDay]);

  async function load() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const meData = await apiFetch('/me', token);
      let dailyMenuData = null;
      let requestData = { items: [] };
      let employeeData = null;
      let mealPolicyData = null;
      let settlementData = null;
      let merchantCompanyData = null;
      let transactionData = null;
      let merchantQrData = null;
      let platformMerchantData = null;
      if (meData.role === 'platform_admin' && meData.acting) {
        // Acting for a company: only what those two screens need.
        employeeData = await apiFetch('/admin/employees', token);
      } else if (meData.role === 'platform_admin') {
        platformMerchantData = await apiFetch('/admin/platform/merchants', token);
      } else {
        dailyMenuData = await apiFetch('/admin/daily-menu', token);
        if (meData.role === 'company_admin') {
          [requestData, settlementData, employeeData, mealPolicyData] = await Promise.all([
            apiFetch('/admin/join-requests', token),
            apiFetch('/admin/settlements', token),
            apiFetch('/admin/employees', token),
            apiFetch('/admin/meal-policy', token),
          ]);
        }
        if (meData.role === 'merchant_admin') {
          let voucherData;
          let couponData;
          let notificationData;
          const transactionRequestVersion = ++transactionRefreshVersionRef.current;
          [merchantCompanyData, transactionData, merchantQrData, voucherData, couponData, notificationData] = await Promise.all([
            apiFetch('/admin/merchant/companies', token),
            apiFetch('/admin/merchant/transactions', token),
            apiFetch('/admin/merchant/qr', token),
            apiFetch('/admin/voucher-products', token),
            apiFetch('/admin/coupons', token).catch((couponError) => {
              const migrationRequired = couponError.code === 'MIGRATION_REQUIRED' || couponError.status === 404;
              return {
                items: [], migration_required: migrationRequired,
                load_error: migrationRequired ? '' : couponError.message,
              };
            }),
            apiFetch('/admin/notifications', token),
          ]);
          transactionData = filterMerchantTransactions(transactionData);
          if (transactionRequestVersion === transactionRefreshVersionRef.current) {
            notifiedPaymentIdsRef.current = new Set(merchantMealPaymentIds(transactionData));
            paymentFeedReadyRef.current = true;
          } else {
            transactionData = null;
          }
          setVoucherProducts(voucherData.items ?? []);
          setVoucherProductsMigrationRequired(!!voucherData.migration_required);
          setCoupons(couponData.items ?? []);
          setCouponsMigrationRequired(!!couponData.migration_required);
          setCouponLoadError(couponData.load_error ?? '');
          setNotifications(notificationData.items ?? []);
          setNotificationsMigrationRequired(!!notificationData.migration_required);
        }
      }
      setMe(meData);
      setThemeId(normalizeThemeId(meData.admin_theme));
      setRequests(requestData.items ?? []);
      setEmployees(employeeData);
      setMealPolicy(mealPolicyData);
      if (mealPolicyData) setMealPolicyForm({
        enabled: !!mealPolicyData.enabled,
        lunch_enabled: mealPolicyData.lunch_enabled !== false,
        dinner_enabled: mealPolicyData.dinner_enabled !== false,
        lunch_start: mealPolicyData.lunch_start ?? '11:00',
        lunch_end: mealPolicyData.lunch_end ?? '14:00',
        dinner_start: mealPolicyData.dinner_start ?? '17:30',
        dinner_end: mealPolicyData.dinner_end ?? '20:30',
        daily_count_limit: mealPolicyData.daily_count_limit == null ? '' : String(mealPolicyData.daily_count_limit),
      });
      setSettlements(settlementData);
      setMerchantCompanies(merchantCompanyData);
      if (transactionData !== null || meData.role !== 'merchant_admin') setTransactions(transactionData);
      setMerchantQr(merchantQrData);
      setPlatformMerchants(platformMerchantData);
      setDailyMenu(dailyMenuData);
      setDailyMenuForm({
        service_date: dailyMenuData?.service_date ?? todayInput(),
        title: dailyMenuData?.today_menu?.title ?? '오늘 뷔페 메뉴',
        menu_text: dailyMenuData?.today_menu?.menu_text ?? '',
        image_urls: menuPhotos(dailyMenuData?.today_menu),
      });
      if (meData.role === 'merchant_admin') setPrepurchaseRefreshVersion((version) => version + 1);
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setBusy(false);
      setDashboardBooting(false);
    }
  }

  async function decide(userId, action) {
    const reason = action === 'reject' ? window.prompt('거절 사유를 입력해 주세요') : null;
    if (action === 'reject' && !reason) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await apiFetch(`/admin/join-requests/${userId}/${action}`, token, {
        method: 'POST',
        body: JSON.stringify(reason ? { reason } : {}),
      });
      setMessage(action === 'approve' ? '가입 요청을 승인했어요.' : '가입 요청을 거절했어요.');
      await load();
    } catch (decisionError) {
      setError(decisionError.message);
    } finally {
      setBusy(false);
    }
  }

  async function openEmployeeTransactions(employee) {
    setBusy(true);
    setError('');
    try {
      const [usageData, pointData] = await Promise.all([
        apiFetch(`/admin/employees/${employee.id}/transactions`, token),
        apiFetch(`/admin/employees/${employee.id}/points`, token),
      ]);
      setEmployeeTxModal({ employee, items: usageData.items ?? [], pointItems: pointData.items ?? [] });
    } catch (txError) {
      setError(txError.message);
    } finally {
      setBusy(false);
    }
  }

  function openEmployeeManage(employee) {
    setEmployeeManageModal(employee);
    setEmployeeManageForm({ department: departmentParts(employee.department).departmentName, team: departmentParts(employee.department).teamName, display_name: employee.display_name ?? '', employee_no: employee.employee_no ?? '', phone: employee.phone ?? '', charge_amount: '', target_balance: '' });
  }

  // Remove a registered-but-not-joined row (typo, person who will not join).
  async function deleteStagedEmployee(employee) {
    const name = employee.display_name ?? '직원';
    if (!window.confirm(`${name}님의 등록을 삭제할까요?\n아직 가입하지 않은 등록 정보만 지워져요.`)) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await apiFetch(`/admin/employees/bulk-invites/${encodeURIComponent(employee.id)}`, token, { method: 'DELETE' });
      await load(); // load() clears the message, so set it afterwards
      setMessage(`${name}님의 등록을 삭제했어요.`);
      setBusy(false);
    } catch (deleteError) { setError(deleteError.message); } finally { setBusy(false); }
  }

  // 사원 삭제: 회사에서만 빼고 앱 계정은 개인 회원으로 남긴다(다른 회사가 다시 연결할 수 있게).
  async function removeEmployee(employee) {
    const name = employee.display_name ?? '직원';
    const points = Number(employee.point_balance ?? 0);
    if (points > 0) { setError(`${name}님에게 포인트 ${points.toLocaleString()} P가 남아 있어요. 목표 잔액을 0으로 조정해 저장한 뒤 삭제해 주세요.`); return; }
    if (!window.confirm(`${name}님을 사원에서 삭제할까요?\n\n· 이 회사 식대·보조금으로 더는 결제할 수 없어요.\n· 앱 계정은 개인 회원으로 남고, 다른 회사에 다시 등록될 수 있어요.\n· 지난 식사·정산·식권 기록은 그대로 남아요.`)) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await apiFetch(`/admin/employees/${encodeURIComponent(employee.id)}`, token, { method: 'DELETE' });
      setEmployeeManageModal(null);
      await load(); // load() clears the message, so set it afterwards
      setMessage(`${name}님을 사원에서 삭제했어요.`);
    } catch (removeError) { setError(removeError.message); } finally { setBusy(false); }
  }

  // A registered member declined the switch in the app: offer it again.
  async function reinviteEmployee(employee) {
    setBusy(true); setError(''); setMessage('');
    try {
      await apiFetch(`/admin/employees/bulk-invites/${encodeURIComponent(employee.id)}/reinvite`, token, { method: 'POST' });
      await load(); // load() clears the message, so set it afterwards
      setMessage(`${employee.display_name ?? '직원'}님을 다시 초대했어요. 앱을 열면 전환 여부를 다시 물어봐요.`);
      setBusy(false);
    } catch (reinviteError) { setError(reinviteError.message); } finally { setBusy(false); }
  }

  async function saveEmployeeManage(event) {
    event.preventDefault();
    if (!employeeManageModal) return;
    const chargeAmount = employeeManageForm.charge_amount === '' ? null : Number(employeeManageForm.charge_amount);
    const targetBalance = employeeManageForm.target_balance === '' ? null : Number(employeeManageForm.target_balance);
    if (chargeAmount !== null && (!Number.isInteger(chargeAmount) || chargeAmount <= 0)) { setError('충전 금액을 올바르게 입력해 주세요.'); return; }
    if (targetBalance !== null && (!Number.isInteger(targetBalance) || targetBalance < 0)) { setError('목표 잔액을 올바르게 입력해 주세요.'); return; }
    setBusy(true); setError(''); setMessage('');
    try {
      await apiFetch(`/admin/employees/${employeeManageModal.id}`, token, { method: 'PATCH', body: JSON.stringify({ department: joinDepartment(employeeManageForm.department, employeeManageForm.team) || null, display_name: employeeManageForm.display_name.trim(), employee_no: employeeManageForm.employee_no.trim() || null, phone: employeeManageForm.phone.trim() || null }) });
      if (!acting && chargeAmount !== null) await apiFetch(`/admin/employees/${employeeManageModal.id}/points/charge`, token, { method: 'POST', body: JSON.stringify({ amount: chargeAmount }) });
      if (!acting && targetBalance !== null) await apiFetch(`/admin/employees/${employeeManageModal.id}/points/adjust`, token, { method: 'POST', body: JSON.stringify({ target_balance: targetBalance }) });
      setEmployeeManageModal(null);
      await load(); // load() clears the message, so set it afterwards
      setMessage(acting ? '직원 정보를 저장했어요.' : '직원 정보를 저장하고 포인트 변경을 반영했어요.');
    } catch (employeeError) { setError(employeeError.message); } finally { setBusy(false); }
  }

  // Hours in which company-paid meals (ledger, prepurchase) can be used.
  const mealPolicyProblem = !mealPolicyForm.enabled ? ''
    : !mealPolicyForm.lunch_enabled && !mealPolicyForm.dinner_enabled ? '사용 시간대를 하나 이상 켜 주세요.'
    : mealPolicyForm.lunch_enabled && mealPolicyForm.lunch_start >= mealPolicyForm.lunch_end ? '중식 종료 시간은 시작 시간보다 늦어야 해요.'
    : mealPolicyForm.dinner_enabled && mealPolicyForm.dinner_start >= mealPolicyForm.dinner_end ? '석식 종료 시간은 시작 시간보다 늦어야 해요.' : '';
  const mealCountText = String(mealPolicyForm.daily_count_limit ?? '').trim();
  const mealCountProblem = mealCountText === '' || (/^\d{1,2}$/.test(mealCountText) && Number(mealCountText) >= 1 && Number(mealCountText) <= 20)
    ? '' : '하루 사용 횟수는 1~20 사이 숫자로 입력해 주세요. 제한이 없으면 비워 두세요.';
  const mealPolicyBlocked = mealPolicyProblem || mealCountProblem;

  async function saveMealPolicy(event) {
    event.preventDefault();
    if (mealPolicyBlocked) { setError(mealPolicyBlocked); return; }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await apiFetch('/admin/meal-policy', token, {
        method: 'PUT',
        body: JSON.stringify({ ...mealPolicyForm, daily_count_limit: mealCountText === '' ? null : Number(mealCountText) }),
      });
      const countSaved = mealCountText === '' ? '' : ` 하루 사용 횟수는 ${Number(mealCountText)}번이에요.`;
      const saved = (mealPolicyForm.enabled ? '식대 사용시간 제한을 저장했어요.' : '식대 사용시간 제한을 해제했어요.') + countSaved;
      await load(); // load() clears the message, so set it afterwards
      setMessage(saved);
      setBusy(false);
    } catch (policyError) {
      setError(policyError.message);
    } finally {
      setBusy(false);
    }
  }

  function requestImageCrop(file) {
    try { validateCropSource(file); }
    catch (validationError) { setError(validationError.message); return Promise.resolve(null); }
    setError('');
    return new Promise((resolve) => {
      setCropRequest({
        sourceUrl: URL.createObjectURL(file), filename: file.name, resolve,
        onError: (message) => setError(message),
      });
    });
  }

  function finishImageCrop(file) {
    if (!cropRequest) return;
    URL.revokeObjectURL(cropRequest.sourceUrl);
    cropRequest.resolve(file);
    setCropRequest(null);
  }


  async function uploadImage(file) {
    const dataBase64 = await fileToBase64(file);
    const data = await apiFetch('/admin/images', token, {
      method: 'POST',
      body: JSON.stringify({ filename: file.name, content_type: file.type, data_base64: dataBase64 }),
    });
    return data.image_url;
  }

  async function uploadProductImage(file) {
    const dataBase64 = await fileToBase64(file);
    return (await apiFetch('/admin/product-images', token, {
      method: 'POST',
      body: JSON.stringify({ filename: file.name, content_type: file.type, data_base64: dataBase64 }),
    })).image_url;
  }

  async function deleteProductImage(imageUrl) {
    if (!imageUrl) return;
    try {
      await apiFetch('/admin/product-images', token, {
        method: 'DELETE', body: JSON.stringify({ image_url: imageUrl }),
      });
    } catch { /* best-effort cleanup after a failed product save */ }
  }


  // Several files can be picked at once; only as many as there is room for (five in all) are uploaded.
  async function selectDailyMenuImage(event) {
    const picked = Array.from(event.target.files ?? []);
    if (!picked.length) return;
    const room = photoSlotsLeft(dailyMenuForm.image_urls);
    const files = picked.slice(0, room);
    setBusy(true); setError(''); setMessage('');
    try {
      for (const file of files) {
        const imageUrl = await uploadImage(file);
        // Each photo is added as soon as it is up, so one failure does not lose the earlier ones.
        setDailyMenuForm((form) => ({ ...form, image_urls: addPhotos(form.image_urls, [imageUrl]) }));
      }
      if (picked.length > room) setError(`사진은 ${MAX_MENU_PHOTOS}장까지 올릴 수 있어요. ${picked.length - room}장은 올리지 않았어요.`);
    } catch (uploadError) { setError(uploadError.message); }
    finally { setBusy(false); event.target.value = ''; }
  }


  async function saveDailyMenu(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const saved = await apiFetch('/admin/daily-menu', token, {
        method: 'PUT',
        body: JSON.stringify({
          service_date: dailyMenuForm.service_date,
          title: dailyMenuForm.title.trim() || '오늘 뷔페 메뉴',
          menu_text: dailyMenuForm.menu_text.trim(),
          ...photoPayload(dailyMenuForm.image_urls),
          is_active: true,
        }),
      });
      const refreshed = await apiFetch('/admin/daily-menu', token);
      setDailyMenu(refreshed);
      setDailyMenuForm({
        service_date: saved.service_date,
        title: saved.title,
        menu_text: saved.menu_text,
        image_urls: menuPhotos(saved),
      });
      setMessage(`${saved.service_date} 뷔페 메뉴를 저장했어요.`);
    } catch (menuError) {
      setError(menuError.message);
    } finally {
      setBusy(false);
    }
  }

  function selectDailyMenuDate(serviceDate) {
    const saved = (dailyMenu?.menus ?? []).find((item) => item.service_date === serviceDate);
    setDailyMenuForm({
      service_date: serviceDate,
      title: saved?.title ?? '오늘 뷔페 메뉴',
      menu_text: saved?.menu_text ?? '',
      image_urls: menuPhotos(saved),
    });
  }

  async function createAndLinkCompany(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const data = await apiFetch('/admin/merchant/companies/create-and-link', token, {
        method: 'POST',
        body: JSON.stringify({
          name: newCompanyForm.name.trim(),
          contact_email: newCompanyForm.contact_email.trim(),
          contact_phone: newCompanyForm.contact_phone.trim() || null,
        }),
      });
      setNewCompanyForm({ name: '', contact_email: '', contact_phone: '' });
      await load(); // load() clears the message, so set it afterwards
      setMessage(data.invite.email_send_status === 'sent' ? '업체를 만들고 초대 문자를 보냈어요.' : `업체는 만들었지만 초대 문자 전송에 실패했어요: ${data.invite.email_error || '문자 발송 설정을 확인해 주세요.'}`);
      return true;
    } catch (createError) {
      setError(createError.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  // 업체 추가 뒤 담당자 이메일 고치기 — 가입 전이면 초대도 새 주소로 다시 나간다
  async function saveCompanyContactEmail(event) {
    event.preventDefault();
    const item = contractModal;
    const email = (contactEmailEdit ?? '').trim();
    if (!item || !email) return;
    const name = item.company?.name ?? '이 업체';
    const joined = companyInviteState(item).key === 'joined';
    const ask = joined
      ? `${name} 담당자 이메일을 ${email}(으)로 바꿀까요?\n\n업체 관리자가 이미 가입해서 로그인 계정은 그대로예요. 연락용 이메일만 바뀌어요.`
      : `${name} 담당자 이메일을 ${email}(으)로 바꿀까요?\n\n예전 초대 링크는 더 쓸 수 없게 되고, 담당자 휴대폰으로 새 초대 문자가 바로 나가요.`;
    if (!window.confirm(ask)) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const data = await apiFetch(`/admin/merchant/companies/${item.company_id}/contact-email`, token, { method: 'PATCH', body: JSON.stringify({ contact_email: email }) });
      setContactEmailEdit(null);
      setContractModal((current) => current && current.company_id === item.company_id ? { ...current, company: { ...(current.company ?? {}), ...data.company }, invite: data.invite ?? current.invite } : current);
      await load(); // load() clears the message, so set it afterwards
      setMessage(!data.invite_reissued ? '담당자 이메일을 바꿨어요.' : data.invite?.email_send_status === 'sent' ? '담당자 이메일을 바꾸고 초대 문자를 새로 보냈어요.' : `담당자 이메일은 바꿨지만 초대 문자 전송에 실패했어요: ${data.invite?.email_error || '-'}`);
    } catch (saveError) { setError(saveError.message); } finally { setBusy(false); }
  }

  // 업체 상세에서 담당자 연락처 고치기 — 문자는 나가지 않고, 대기 중인 초대는 새 번호를 따라간다
  async function saveCompanyContactPhone(event) {
    event.preventDefault();
    const item = contractModal;
    const phone = (contactPhoneEdit ?? '').trim();
    if (!item || !phone) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const data = await apiFetch(`/admin/merchant/companies/${item.company_id}/contact-phone`, token, { method: 'PATCH', body: JSON.stringify({ contact_phone: phone }) });
      setContactPhoneEdit(null);
      setContractModal((current) => current && current.company_id === item.company_id ? { ...current, company: { ...(current.company ?? {}), ...data.company } } : current);
      await load(); // load() clears the message, so set it afterwards
      setMessage(data.invite_pending ? '연락처를 바꿨어요. 초대 문자는 업체 목록의 재전송 버튼으로 새 번호에 보낼 수 있어요.' : '연락처를 바꿨어요.');
    } catch (saveError) { setError(saveError.message); } finally { setBusy(false); }
  }

  async function resendCompanyInvite(companyId, phone) {
    setBusy(true); setError(''); setMessage('');
    try {
      const data = await apiFetch(`/admin/merchant/companies/${companyId}/invite/resend`, token, { method: 'POST', body: JSON.stringify({ phone: phone || null }) });
      await load(); // load() clears the message, so set it afterwards
      setMessage(data.invite.email_send_status === 'sent' ? (data.created ? '초대 문자를 보냈어요.' : '초대 문자를 다시 보냈어요.') : `${data.created ? '초대 전송' : '재전송'}에 실패했어요: ${data.invite.email_error || '-'}`);
    } catch (resendError) { setError(resendError.message); } finally { setBusy(false); }
  }

  // End a contract, restart it, or delete a company that was never traded with.
  async function companyContractAction(kind, item) {
    const name = item.company?.name ?? '이 업체';
    const plan = {
      terminate: {
        ask: `${name}와(과)의 계약을 해지할까요?\n\n· 직원의 회사 식대 결제와 보조금 식권 새 구매가 바로 막혀요.\n· 이미 구매한 식권은 계속 쓸 수 있어요.\n· 지난 식사·정산·세금계산서는 그대로 남아요.\n· '다시 계약'으로 되돌릴 수 있어요.`,
        call: () => apiFetch(`/admin/merchant/companies/${item.company_id}/terminate`, token, { method: 'POST' }),
        done: `${name}와(과)의 계약을 해지했어요.`,
      },
      restore: {
        ask: `${name}와(과) 다시 계약할까요? 이전 계약 조건(단가·보조금)이 그대로 적용돼요.`,
        call: () => apiFetch(`/admin/merchant/companies/${item.company_id}/restore`, token, { method: 'POST' }),
        done: `${name}와(과)의 계약을 다시 시작했어요.`,
      },
      delete: {
        ask: `${name}을(를) 삭제할까요?\n\n거래 기록이 전혀 없는 업체만 삭제되고, 삭제하면 되돌릴 수 없어요.\n직원·식사·정산·식권 기록이 있으면 삭제되지 않아요.`,
        call: () => apiFetch(`/admin/merchant/companies/${item.company_id}`, token, { method: 'DELETE' }),
        done: `${name}을(를) 삭제했어요.`,
      },
    }[kind];
    if (!plan || !window.confirm(plan.ask)) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await plan.call();
      setContractModal(null);
      await load(); // load() clears the message, so set it afterwards
      setMessage(plan.done);
    } catch (actionError) { setError(actionError.message); } finally { setBusy(false); }
  }

  function openContractModal(item) {
    setError(''); // the popup shows action errors itself; do not carry an old one in
    setContactEmailEdit(null);
    setContactPhoneEdit(null);
    setContractModal(item);
    setContractForm(contractFormFromItem(item));
  }

  async function saveContract(event) {
    event.preventDefault();
    if (!contractModal) return;
    const unitPrice = Number(contractForm.unit_price);
    const companySubsidy = Number(contractForm.company_subsidy_amount);
    const restaurantSubsidy = Number(contractForm.restaurant_subsidy_amount);
    if (contractForm.subsidy_enabled && (!contractForm.unit_price || unitPrice <= 0)) { setError('보조금 계약은 0원보다 큰 단가가 필요해요.'); return; }
    if (subsidyContractInvalid(contractForm)) { setError('회사 부담액과 식당 부담액의 합계는 단가보다 작아야 해요.'); return; }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await apiFetch(`/admin/merchant/companies/${contractModal.company_id}/contract`, token, {
        method: 'PATCH',
        body: JSON.stringify({
          settlement_cycle: contractForm.settlement_cycle,
          settlement_day: contractForm.settlement_cycle === 'day' ? Number(contractForm.settlement_day) : null,
          unit_price: contractForm.unit_price === '' ? null : Number(contractForm.unit_price),
          subsidy_enabled: contractForm.subsidy_enabled,
          prepurchase_enabled: contractForm.prepurchase_enabled,
          company_subsidy_amount: contractForm.subsidy_enabled ? companySubsidy : 0,
          restaurant_subsidy_amount: contractForm.subsidy_enabled ? restaurantSubsidy : 0,
          tax_type: contractForm.tax_type,
        }),
      });
      setContractModal(null);
      setMessage('업체 계약 정보를 저장했어요.');
      await load();
    } catch (contractError) {
      setError(contractError.message);
    } finally {
      setBusy(false);
    }
  }

  // Platform admin: open / leave one company's screens.
  async function loadPlatformLateApprovals() {
    return (await apiFetch('/admin/platform/late-approvals', token)).items ?? [];
  }
  async function refundPlatformLateApproval(discrepancyId) {
    return apiFetch(`/admin/platform/late-approvals/${encodeURIComponent(discrepancyId)}/refund`, token, { method: 'POST' });
  }
  async function loadPlatformCompanies(merchantId) {
    return (await apiFetch(`/admin/platform/merchants/${merchantId}/companies`, token)).items ?? [];
  }
  async function activatePlatformCompany(merchantId, companyId) {
    return apiFetch(`/admin/platform/merchants/${merchantId}/companies/${companyId}/activate`, token, { method: 'POST' });
  }
  async function startActing(company) {
    actingCompanyId = company.company_id;
    try {
      await apiFetch('/me', token); // refused here (company gone, not allowed) -> stay on the platform screen
    } catch (actingError) {
      actingCompanyId = null;
      throw actingError;
    }
    setCompanySection('legacy-employees');
    await load();
  }
  async function stopActing() {
    actingCompanyId = null;
    setEmployees(null);
    await load();
  }
  useEffect(() => () => { actingCompanyId = null; }, []); // never carried into another login

  async function createPlatformMerchant(payload) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await apiFetch('/admin/platform/merchants', token, { method: 'POST', body: JSON.stringify(payload) });
      await load(); // load() clears the banner, so announce after it
      setMessage(`${payload.name} 식당을 등록했어요.`);
      return true;
    } catch (createError) {
      setError(createError.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function invitePlatformMerchant(merchantId, phone) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      return await apiFetch(`/admin/platform/merchants/${merchantId}/invite`, token, {
        method: 'POST',
        body: JSON.stringify({ phone }),
      });
    } catch (inviteError) {
      setError(inviteError.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { load(); }, []);

  useEffect(() => {
    const now = new Date();
    const kstNow = new Date(now.getTime() + (9 * 60 * 60 * 1000));
    const nextKstMidnight = Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth(), kstNow.getUTCDate() + 1) - (9 * 60 * 60 * 1000);
    const timer = window.setTimeout(() => setPaymentAlertDay(todayInput()), Math.max(1000, nextKstMidnight - now.getTime() + 100));
    return () => window.clearTimeout(timer);
  }, [paymentAlertDay]);

  useEffect(() => {
    const visible = merchantSection === 'restaurant-management' && merchantContentSection === 'payment-qr';
    paymentAlertsVisibleRef.current = visible;
    if (visible) setUnreadPaymentCount(0);
  }, [merchantSection, merchantContentSection]);

  useEffect(() => {
    if (!isMerchantAdmin) return undefined;
    unlockPaymentAudio();
    window.addEventListener('pointerdown', unlockPaymentAudio, { once: true, capture: true });
    window.addEventListener('keydown', unlockPaymentAudio, { once: true, capture: true });
    return () => {
      window.removeEventListener('pointerdown', unlockPaymentAudio, { capture: true });
      window.removeEventListener('keydown', unlockPaymentAudio, { capture: true });
    };
  }, [isMerchantAdmin]);

  useEffect(() => {
    if (!isMerchantAdmin) return undefined;
    let stopped = false;
    let polling = false;
    const pollRecentPayments = async () => {
      if (stopped || polling || document.visibilityState === 'hidden') return;
      polling = true;
      const refreshVersion = ++transactionRefreshVersionRef.current;
      try {
        const list = await apiFetch('/admin/merchant/transactions', token);
        if (stopped || refreshVersion !== transactionRefreshVersionRef.current) return;
        const result = reconcileMerchantPaymentFeed(list, notifiedPaymentIdsRef.current, paymentFeedReadyRef.current);
        notifiedPaymentIdsRef.current = result.nextNotifiedIds;
        if (paymentFeedReadyRef.current && result.newIds.length > 0) {
          playPaymentChime();
          if (!paymentAlertsVisibleRef.current) {
            setUnreadPaymentCount((count) => count + result.newIds.length);
          }
        }
        paymentFeedReadyRef.current = true;
        setTransactions(result.list);
      } catch {
        // Realtime이 정상 동작하는 동안 폴링 실패는 화면을 방해하지 않는다.
      } finally {
        polling = false;
      }
    };
    const timer = window.setInterval(pollRecentPayments, 5000);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') pollRecentPayments();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [isMerchantAdmin, token]);

  useEffect(() => {
    const merchantId = merchantQr?.merchant?.id;
    if (!supabase || !isMerchantAdmin || !merchantId) return undefined;
    const channel = supabase.channel(`merchant-payments-${merchantId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'meal_transactions', filter: `merchant_id=eq.${merchantId}` }, async (event) => {
        // Reconcile against the complete API feed rather than playing directly
        // from the event, so initial/current rows cannot produce duplicate sounds.
        const refreshVersion = ++transactionRefreshVersionRef.current;
        try {
          const list = await apiFetch('/admin/merchant/transactions', token);
          if (refreshVersion !== transactionRefreshVersionRef.current) return;
          const result = reconcileMerchantPaymentFeed(list, notifiedPaymentIdsRef.current, paymentFeedReadyRef.current);
          notifiedPaymentIdsRef.current = result.nextNotifiedIds;
          if (paymentFeedReadyRef.current && result.newIds.length > 0) {
            playPaymentChime();
            if (!paymentAlertsVisibleRef.current) setUnreadPaymentCount((count) => count + result.newIds.length);
          }
          paymentFeedReadyRef.current = true;
          setTransactions(result.list);
        } catch (noticeError) { setError(`결제 알림 확인 실패: ${noticeError.message}`); }
      }).subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [isMerchantAdmin, merchantQr?.merchant?.id, token]);

  if (dashboardBooting) return <main className="loading"><BrandMark /><div className="spinner"/><p className="loading-copy">운영자 권한을 확인하고 있어요...</p></main>;

  if (!me) return <main className="loading"><BrandMark /><div className="alert error">권한 정보를 불러오지 못했어요. {error}</div><button className="ghost" onClick={onLogout}>로그아웃</button></main>;

  const merchantNavGroupTitles = ['운영', '업체·정산', '식당'];
  const companyNavGroupTitles = ['홈', '청구·증빙', '사원'];
  const merchantNavGroups = [
    [['main', '대시보드', Home], ['payment-history', '실시간 매출', CreditCard], ['merchant-usage', '사용 내역', BarChart3]],
    [['companies', '업체 정보', Building2], ['settlements-by-company', '매출 정산', WalletCards], ['tax-invoices', '세금계산서', FileText]],
    [['restaurant-management', '식당 관리', Coffee], ['supplier-info', '공급자 정보', Settings]],
  ];
  const merchantUsageTabs = [['usage-by-company', '회사별 사용내역'], ['usage-monthly', '월별 사용내역']];
  const companyManagementTabs = [
    ['company-list', '업체 목록'],
    ['prepurchase', '선구매'],
  ];
  const restaurantManagementTabs = [
    ['daily-menu', '오늘 뷔페 메뉴'],
    ['vouchers', '판매 상품'],
    ['coupons', '쿠폰 관리'],
    ['payment-qr', '결제 QR'],
    ['app-theme', '앱 테마'],
    ['notifications', '알림'],
    ['announcements', '공지사항'],
    ['reviews', '리뷰'],
    ['partners', '제휴사'],
    ['partner-banners', '배너 광고 설정'],
  ];
  const prepaidMenu = companyPrepurchase?.enabled ? [['company-prepurchase', '선구매 현황', CreditCard]] : [];
  // Nothing is billed monthly to a prepaid-only company; it still asks for a tax invoice per purchase.
  const billingMenu = companyPrepurchase?.prepurchase_only ? [['company-tax-invoices', '세금계산서', FileText]] : [['company-billing', '청구 내역', WalletCards], ['company-tax-invoices', '세금계산서', FileText]];
  const companyUsageWords = companyPrepurchase?.subsidy_only ? SUBSIDY_WORDS : USAGE_WORDS;
  const companyNavGroups = [
    [['company-dashboard', '대시보드', Home], ['company-merchants', '식당 관리', Coffee], ...prepaidMenu],
    [...billingMenu, ['company-info', '회사 정보', Settings]],
    [['legacy-employees', '사원 관리', Users], ['company-usage', companyUsageWords.menu, BarChart3]],
  ];
  const companyUsageTabs = ['employee-usage', 'daily-usage', 'monthly-usage'].map((id, index) => [id, companyUsageWords.tabs[index]]);
  const shownCompanyNavGroups = acting ? [[['company-info', '회사 정보', Settings], ['legacy-employees', '사원 관리', Users]]] : companyNavGroups;
  const shownCompanyNavTitles = acting ? ['업체 대신 관리'] : companyNavGroupTitles;

  if (isPlatformAdmin) {
    return <React.Suspense fallback={<div className="boot-card">불러오는 중…</div>}>
      <PlatformAdminScreen email={session.user.email} me={me} merchants={platformMerchants} busy={busy} error={error} message={message}
        onCreate={createPlatformMerchant} onInvite={invitePlatformMerchant} onRefresh={load} onLogout={onLogout}
        onLoadCompanies={loadPlatformCompanies} onOpenCompany={startActing} onActivateCompany={activatePlatformCompany}
        onLoadLateApprovals={loadPlatformLateApprovals} onRefundLateApproval={refundPlatformLateApproval}
        themeId={themeId} themeSaving={themeSaving} onChangeTheme={changeTheme}
        onChangePassword={async (password) => { const { error: passwordError } = await supabase.auth.updateUser({ password }); if (passwordError) throw passwordError; }}
        onSavePhone={async (phone) => { const saved = await apiFetch('/me/admin-phone', token, { method: 'PUT', body: JSON.stringify({ phone }) }); setMe((current) => ({ ...current, admin_phone: saved.admin_phone })); }} />
    </React.Suspense>;
  }

  return <ThemeContext.Provider value={themeContext}><main className={`shell${isMerchantAdmin ? ' merchant-shell' : ''}${isCompanyAdmin ? ' company-shell' : ''}`}>
    <ImageCropModal request={cropRequest} onCancel={() => finishImageCrop(null)} onApply={finishImageCrop} />
    <header className={`topbar${isMerchantAdmin ? ' merchant-topbar' : ''}${isCompanyAdmin ? ' company-topbar' : ''}`}>
      <div className="top-copy">
        <div className="brand-row">
          <BrandMark place={isMerchantAdmin || isCompanyAdmin ? 'sidebar' : 'page'} />
          <span className="pill">OPERATIONS</span>
        </div>
        <p>가입 승인, 직원 상태, 식당 결제와 정산 현황을 밥대리 스타일의 카드 대시보드로 확인합니다.</p>
      </div>
    </header>

    {isMerchantAdmin && <nav className="merchant-tabs" aria-label="식당 관리자 메뉴">
      {merchantNavGroups.map((items, groupIndex) => <React.Fragment key={items[0][0]}>{groupIndex > 0 && <div className="merchant-nav-divider" role="separator" />}{themeContext.navGroups && <div className="merchant-nav-group-title" aria-hidden="true">{merchantNavGroupTitles[groupIndex]}</div>}{items.map(([id, label, Icon]) => <button key={id} type="button" className={merchantSection === id ? 'active' : ''} onClick={() => setMerchantSection(id)} aria-current={merchantSection === id ? 'page' : undefined}><Icon size={20}/><span>{label}</span>{id === 'restaurant-management' && unreadPaymentCount > 0 && <span className="merchant-nav-badge" aria-label={`새 결제 ${unreadPaymentCount}건`}>{unreadPaymentCount > 99 ? '99+' : unreadPaymentCount}</span>}</button>)}</React.Fragment>)}
      <div className="merchant-nav-divider merchant-nav-divider-before-logout" role="separator" />
      {themeContext.account && <SidebarAccount name={merchantQr?.merchant?.name ?? me?.display_name} role={`식당관리자 · ${me?.display_name ?? ''}`}/>}
      <ThemePicker value={themeId} onChange={changeTheme} disabled={themeSaving}/>
      <button type="button" className="merchant-sidebar-logout" onClick={load} disabled={busy}><RefreshCw size={18}/><span>새로고침</span></button>
      <button type="button" className="merchant-sidebar-logout" onClick={onLogout}><LogOut size={18}/><span>로그아웃</span></button>
      <div className="merchant-nav-divider merchant-nav-divider-after-logout" role="separator" />
      <button type="button" className={`merchant-voucher-charge-nav${merchantSection === 'voucher-charge' ? ' active' : ''}`} onClick={() => setMerchantSection('voucher-charge')} aria-current={merchantSection === 'voucher-charge' ? 'page' : undefined}><Ticket size={20}/><span>식권충전</span></button>
      <button type="button" className={`merchant-voucher-charge-nav${merchantSection === 'voucher-refund' ? ' active' : ''}`} onClick={() => setMerchantSection('voucher-refund')} aria-current={merchantSection === 'voucher-refund' ? 'page' : undefined}><Undo2 size={20}/><span>식권환불</span></button>
      <div className="merchant-sidebar-legal">
        <a href="/privacy.html" target="_blank" rel="noreferrer">개인정보 처리방침</a>
        <span aria-hidden="true">|</span>
        <a href="/terms.html" target="_blank" rel="noreferrer">이용약관</a>
      </div>
    </nav>}

    {isCompanyAdmin && <nav className="company-tabs" aria-label="업체 관리자 메뉴">
      {shownCompanyNavGroups.map((items, groupIndex) => <React.Fragment key={items[0][0]}>{groupIndex > 0 && <div className="merchant-nav-divider" role="separator" />}{themeContext.navGroups && <div className="merchant-nav-group-title" aria-hidden="true">{shownCompanyNavTitles[groupIndex]}</div>}{items.map(([id, label, Icon]) => <button key={id} type="button" className={companySection === id ? 'active' : ''} onClick={() => setCompanySection(id)} aria-current={companySection === id ? 'page' : undefined}><Icon size={20}/><span>{label}</span></button>)}</React.Fragment>)}
      <div className="merchant-nav-divider" role="separator" />
      {themeContext.account && <SidebarAccount name={me?.company?.name ?? me?.display_name} role={acting ? `플랫폼 관리자 · 대신 관리 중` : `회사관리자 · ${me?.display_name ?? ''}`}/>}
      {acting && <button type="button" className="merchant-sidebar-logout" onClick={stopActing} disabled={busy}><Building2 size={18}/><span>업체 선택으로</span></button>}
      {!acting && <CompanySwitcher token={token} companyId={me?.company_id ?? me?.company?.id ?? null} disabled={busy} onSwitched={() => { window.location.reload(); }}/>}
      <ThemePicker value={themeId} onChange={changeTheme} disabled={themeSaving}/>
      <button type="button" className="merchant-sidebar-logout" onClick={load} disabled={busy}><RefreshCw size={18}/><span>새로고침</span></button>
      <button type="button" className="merchant-sidebar-logout" onClick={onLogout}><LogOut size={18}/><span>로그아웃</span></button>
      <div className="merchant-sidebar-legal">
        <a href="/privacy.html" target="_blank" rel="noreferrer">개인정보 처리방침</a>
        <span aria-hidden="true">|</span>
        <a href="/terms.html" target="_blank" rel="noreferrer">이용약관</a>
      </div>
    </nav>}

    <div className={isMerchantAdmin ? `merchant-content${merchantSection === 'main' || merchantSection === 'payment-history' || merchantSection === 'merchant-usage' || merchantSection === 'voucher-charge' || merchantSection === 'voucher-refund' || ['vouchers', 'coupons', 'payment-qr', 'announcements', 'reviews'].includes(merchantContentSection) ? ' merchant-regular-weight' : ''}` : isCompanyAdmin ? 'company-content merchant-regular-weight' : undefined}>
    {isCompanyAdmin && companySection === 'company-usage' && <nav className="merchant-section-tabs" aria-label={`${companyUsageWords.menu} 페이지`}>
      {companyUsageTabs.map(([id, label]) => <button key={id} type="button" className={companyUsageTab === id ? 'active' : ''} onClick={() => setCompanyUsageTab(id)} aria-current={companyUsageTab === id ? 'page' : undefined}>{label}</button>)}
    </nav>}
    {isMerchantAdmin && merchantSection === 'merchant-usage' && <nav className="merchant-section-tabs" aria-label="사용 내역 페이지">
      {merchantUsageTabs.map(([id, label]) => <button key={id} type="button" className={merchantUsageTab === id ? 'active' : ''} onClick={() => setMerchantUsageTab(id)} aria-current={merchantUsageTab === id ? 'page' : undefined}>{label}</button>)}
    </nav>}
    {isMerchantAdmin && merchantSection === 'merchant-usage' && merchantUsageTab === 'usage-by-company' && <MerchantCompanyUsage request={merchantRequest}/>}
    {isMerchantAdmin && merchantSection === 'merchant-usage' && merchantUsageTab === 'usage-monthly' && <MerchantMonthlyUsage request={merchantRequest}/>}
    {isMerchantAdmin && merchantSection === 'voucher-charge' && <MerchantVoucherCharge request={merchantRequest}/>}
    {isMerchantAdmin && merchantSection === 'voucher-refund' && <MerchantVoucherRefund request={merchantRequest}/>}
    {isMerchantAdmin && merchantSection === 'companies' && <nav className="merchant-section-tabs" aria-label="업체 정보 페이지">
      {companyManagementTabs.map(([id, label]) => <button key={id} type="button" className={companyManagementTab === id ? 'active' : ''} onClick={() => setCompanyManagementTab(id)} aria-current={companyManagementTab === id ? 'page' : undefined}>{label}</button>)}
    </nav>}
    {isMerchantAdmin && merchantSection === 'restaurant-management' && <nav className="merchant-section-tabs" aria-label="식당 관리 페이지">
      {restaurantManagementTabs.map(([id, label]) => <button key={id} type="button" className={restaurantManagementTab === id ? 'active' : ''} onClick={() => setRestaurantManagementTab(id)} aria-current={restaurantManagementTab === id ? 'page' : undefined}>{label}</button>)}
    </nav>}
    {isMerchantAdmin && merchantSection === 'restaurant-management' && merchantContentSection === 'app-theme' && <MerchantAppTheme request={merchantRequest}/>}
    {isMerchantAdmin && merchantContentSection === 'partners' && <PartnerManagementScreen token={token}/>}
    {isMerchantAdmin && merchantContentSection === 'partner-banners' && <PartnerBannerManagementScreen token={token}/>}
    {isMerchantAdmin && ['announcements', 'reviews'].includes(merchantContentSection) && <AnnouncementReviewPanel token={token} section={merchantContentSection}/>}
    {isMerchantAdmin && <MerchantScreen section={merchantContentSection} companyItems={merchantCompanies?.items ?? []} onCompanyDetail={openContractModal} onCompanyAction={companyContractAction} companyInvite={{ form: newCompanyForm, setForm: setNewCompanyForm, onCreate: createAndLinkCompany, onSend: resendCompanyInvite, onShowLink: setInviteModal, linkOf: inviteLink }} onCompaniesChanged={load} merchant={merchantQr?.merchant} busy={busy} onSaveSupplier={saveMerchantSupplierProfile} onSettings={openAccountSettings} token={token} scopeId={me?.merchant_id} prepurchaseRefreshVersion={prepurchaseRefreshVersion} recentPayments={themeContext.extras ? (transactions?.items ?? []) : null} />}
    {acting && <div className="acting-banner" role="status">
      <p><strong>{acting.company_name ?? '업체'}</strong>의 회사 정보와 사원을 플랫폼 관리자 권한으로 대신 관리하고 있어요. 여기서 바꾼 내용은 이 업체에 바로 적용돼요.</p>
      <button type="button" className="ghost" onClick={stopActing} disabled={busy}>업체 선택으로 돌아가기</button>
    </div>}
    {isCompanyAdmin && !showCompanyLegacy && <CompanyScreen section={companyContentSection} company={me?.company} busy={busy} onSaveCompany={saveCompanyProfile} onSettings={acting ? null : openAccountSettings} onCompanyInfo={() => setCompanySection('company-info')} token={token} scopeId={me?.company_id} prepaidOnly={Boolean(companyPrepurchase?.prepurchase_only)} subsidyOnly={Boolean(companyPrepurchase?.subsidy_only)} />}

    {error && <div className="alert error">{error}</div>}
    {message && <div className="alert success">{message}</div>}


    {inviteModal && <div className="modal-backdrop" onClick={() => setInviteModal(null)}>
      <section className="invite-modal" onClick={(event) => event.stopPropagation()}>
        <div className="panel-title"><div><h2>업체관리자 초대링크</h2><p className="panel-note">{inviteModal.companyName} 담당자에게 아래 링크를 보내주세요.</p></div></div>
        <input value={inviteModal.link} readOnly onFocus={(event) => event.target.select()} />
        <div className="row-actions invite-modal-actions">
          <button className="primary" onClick={copyInviteLink}>복사하기</button>
          <button className="ghost" onClick={() => setInviteModal(null)}>닫기</button>
        </div>
      </section>
    </div>}

    {employeeAddOpen && <EmployeeAddModal token={token} onClose={() => setEmployeeAddOpen(false)} onAdded={async (name, keepOpen) => { if (!keepOpen) setEmployeeAddOpen(false); await load(); setMessage(`${name}님을 등록했어요. 앱에 가입하면 바로 연결돼요.`); }} />}
    {employeeBulkOpen && <EmployeeBulkModal token={token} onClose={() => setEmployeeBulkOpen(false)} onConfirmed={async (count) => { setEmployeeBulkOpen(false); await load(); setMessage(`직원 ${count}명의 초대를 등록했어요.`); }} />}

    {contractModal && <div className="modal-backdrop" onClick={() => setContractModal(null)}>
      <section className="invite-modal contract-modal merchant-regular-weight" onClick={(event) => event.stopPropagation()}>
        <div className="panel-title">
          <div>
            <h2>업체 상세</h2>
            <p className="panel-note">회사정보와 계약설정을 함께 확인하고 관리합니다.</p>
          </div>
          <button className="ghost icon-button" onClick={() => setContractModal(null)} aria-label="닫기"><X size={20}/></button>
        </div>
        <section className="company-detail-section">
          <h3>회사 정보</h3>
          <div className="profile-grid contract-summary">
            <span>상호</span><strong>{contractModal.company?.name ?? '-'}</strong>
            <span>사업자등록번호</span><strong>{bizNoWithBranch(contractModal.company)}</strong>
            <span>대표자</span><strong>{contractModal.company?.representative_name ?? '-'}</strong>
            <span>업태</span><strong>{contractModal.company?.business_type ?? '-'}</strong>
            <span>종목</span><strong>{contractModal.company?.business_item ?? '-'}</strong>
            <span>사업장주소</span><strong>{contractModal.company?.address ?? '-'}</strong>
            <span>담당자명</span><strong>{contractModal.company?.contact_name ?? '-'}</strong>
            <span>담당자 이메일</span>{contactEmailEdit === null
              ? <strong className="contact-email-cell">{contractModal.company?.contact_email ?? contractModal.invite?.email ?? '-'}{contractModal.status === 'active' && <button type="button" className="ghost contact-email-edit" disabled={busy} onClick={() => setContactEmailEdit(contractModal.company?.contact_email ?? contractModal.invite?.email ?? '')}>변경</button>}</strong>
              : <form className="contact-email-form" onSubmit={saveCompanyContactEmail}><input type="email" value={contactEmailEdit} onChange={(event) => setContactEmailEdit(event.target.value)} aria-label="새 담당자 이메일" placeholder="새 담당자 이메일" required autoFocus /><button className="primary" disabled={busy}>이메일 저장</button><button type="button" className="ghost" onClick={() => setContactEmailEdit(null)}>취소</button></form>}
            <span>연락처</span>{contactPhoneEdit === null
              ? <strong className="contact-email-cell">{contractModal.company?.contact_phone ?? '-'}{contractModal.status === 'active' && <button type="button" className="ghost contact-email-edit" disabled={busy} aria-label="연락처 변경" onClick={() => setContactPhoneEdit(contractModal.company?.contact_phone ?? '')}>변경</button>}</strong>
              : <form className="contact-email-form" onSubmit={saveCompanyContactPhone}><input type="tel" inputMode="numeric" value={contactPhoneEdit} onChange={(event) => setContactPhoneEdit(event.target.value)} aria-label="새 연락처" placeholder="010으로 시작하는 휴대폰 번호" maxLength="20" required autoFocus /><button className="primary" disabled={busy}>연락처 저장</button><button type="button" className="ghost" aria-label="연락처 변경 취소" onClick={() => setContactPhoneEdit(null)}>취소</button></form>}
            <span>세금계산서 이메일</span><strong>{contractModal.company?.tax_invoice_email ?? '-'}</strong>
            <span>회사 상태</span><strong>{contractModal.company?.status ?? '-'}</strong>
            <span>연결 상태</span><strong>{contractModal.status ?? '-'}</strong>
            <span>연결일</span><strong>{contractModal.created_at ? new Date(contractModal.created_at).toLocaleString('ko-KR') : '-'}</strong>
          </div>
        </section>
        <section className="company-detail-section">
          <h3>계약 설정</h3>
          {contractModal.status !== 'active' && <div className="alert warning" role="status">{contractModal.ended_at ? '계약이 해지된 업체예요.' : '이용이 중지된 업체예요.'} 계약 설정은 아래 '다시 계약'을 누른 뒤에 바꿀 수 있어요.</div>}
          <form className="contract-form" onSubmit={saveContract}>
          <fieldset className="contract-fields" disabled={contractModal.status !== 'active'}>
          <label>정산일자
            <select value={contractForm.settlement_cycle} onChange={(event) => setContractForm((form) => ({ ...form, settlement_cycle: event.target.value }))}>
              <option value="month_end">월말</option>
              <option value="day">매월 특정일</option>
            </select>
          </label>
          {contractForm.settlement_cycle === 'day' && <label>특정 날짜
            <input type="number" min="1" max="31" value={contractForm.settlement_day} onChange={(event) => setContractForm((form) => ({ ...form, settlement_day: event.target.value }))} placeholder="예: 25" required />
          </label>}
          <label>단가
            <input type="number" min="0" value={contractForm.unit_price} onChange={(event) => setContractForm((form) => ({ ...form, unit_price: event.target.value }))} placeholder="예: 8000" />
          </label>
          <label>과세 유형
            <select value={contractForm.tax_type} onChange={(event) => setContractForm((form) => ({ ...form, tax_type: event.target.value }))}><option value="unclassified">미분류(이용 차단)</option><option value="taxable">과세</option><option value="tax_free">면세</option></select>
          </label>
          <label className="subsidy-toggle"><input type="checkbox" checked={contractForm.subsidy_enabled} onChange={(event) => setContractForm((form) => ({ ...form, subsidy_enabled: event.target.checked }))} /> 보조금 계약</label>
          <label className="subsidy-toggle"><input type="checkbox" checked={contractForm.prepurchase_enabled} onChange={(event) => setContractForm((form) => ({ ...form, prepurchase_enabled: event.target.checked }))} /> 선구매</label>
          {contractForm.subsidy_enabled && <div className="subsidy-fields">
            <label>회사 부담액<input type="number" min="0" step="1" value={contractForm.company_subsidy_amount} onChange={(event) => setContractForm((form) => ({ ...form, company_subsidy_amount: event.target.value }))} required /></label>
            <label>식당 부담액<input type="number" min="0" step="1" value={contractForm.restaurant_subsidy_amount} onChange={(event) => setContractForm((form) => ({ ...form, restaurant_subsidy_amount: event.target.value }))} required /></label>
            <div className={`employee-pay-preview ${subsidyContractInvalid(contractForm) ? 'invalid' : ''}`}><span>직원 실부담액</span><strong>{krw(Math.max(0, Number(contractForm.unit_price || 0) - Number(contractForm.company_subsidy_amount || 0) - Number(contractForm.restaurant_subsidy_amount || 0)))}</strong></div>
            {subsidyContractInvalid(contractForm) && <div className="alert error subsidy-validation">회사 부담액과 식당 부담액의 합계는 단가보다 작아야 해요.</div>}
          </div>}
          </fieldset>
          <div className="row-actions invite-modal-actions">
            <button className="primary" disabled={busy || contractModal.status !== 'active' || subsidyContractInvalid(contractForm)}>저장</button>
            <button className="ghost" type="button" onClick={() => setContractModal(null)}>닫기</button>
          </div>
          </form>
        </section>
        <section className="company-detail-section company-manage-section" aria-label="계약 관리">
          <h3>계약 관리</h3>
          {error && <div className="alert error" role="alert">{error}</div>}
          {contractModal.status === 'active'
            ? <div className="company-manage-row"><p><strong>계약 해지</strong><span>직원의 회사 식대 결제와 보조금 식권 새 구매가 바로 막혀요. 지난 기록은 그대로 남고, 이미 구매한 식권은 계속 쓸 수 있어요.</span></p><button type="button" className="ghost" disabled={busy} onClick={() => companyContractAction('terminate', contractModal)}>계약 해지</button></div>
            : <div className="company-manage-row"><p><strong>다시 계약</strong><span>이전 계약 조건(단가·보조금) 그대로 다시 시작해요.</span></p><button type="button" className="primary" disabled={busy} onClick={() => companyContractAction('restore', contractModal)}>다시 계약</button></div>}
          <div className="company-manage-row"><p><strong>삭제</strong><span>직원·식사·정산·식권 기록이 전혀 없는 업체만 지울 수 있고, 되돌릴 수 없어요.</span></p><button type="button" className="ghost danger-text" disabled={busy} onClick={() => companyContractAction('delete', contractModal)}>삭제</button></div>
        </section>
      </section>
    </div>}

    {employeeManageModal && <div className="modal-backdrop" onClick={() => setEmployeeManageModal(null)}>
      <section className="invite-modal contract-modal" onClick={(event) => event.stopPropagation()}>
        <div className="panel-title"><div><h2>직원 관리</h2><p className="panel-note">직원 정보와 포인트를 한 번에 변경합니다.</p></div><button className="ghost icon-button" onClick={() => setEmployeeManageModal(null)} aria-label="닫기"><X size={20}/></button></div>
        <form className="contract-form" onSubmit={saveEmployeeManage}>
          <label>부서<input value={employeeManageForm.department} maxLength="60" onChange={(event) => setEmployeeManageForm((form) => ({ ...form, department: event.target.value }))} /></label>
          <label>팀<input value={employeeManageForm.team ?? ''} maxLength="50" onChange={(event) => setEmployeeManageForm((form) => ({ ...form, team: event.target.value }))} /></label>
          <label>이름<input value={employeeManageForm.display_name} maxLength="80" required onChange={(event) => setEmployeeManageForm((form) => ({ ...form, display_name: event.target.value }))} /></label>
          <label>사번<input value={employeeManageForm.employee_no} maxLength="40" onChange={(event) => setEmployeeManageForm((form) => ({ ...form, employee_no: event.target.value }))} /></label>
          <label>전화번호<input value={employeeManageForm.phone} maxLength="40" onChange={(event) => setEmployeeManageForm((form) => ({ ...form, phone: event.target.value }))} /></label>
          {acting && <p className="panel-note">포인트 충전과 조정은 업체 관리자만 할 수 있어요.</p>}
          {!acting && <label>즉시 포인트 충전<input type="number" min="1" step="1" value={employeeManageForm.charge_amount} placeholder="충전하지 않으면 비워두세요" onChange={(event) => setEmployeeManageForm((form) => ({ ...form, charge_amount: event.target.value }))} /></label>}
          {!acting && <label>조정 후 목표 잔액<input type="number" min="0" step="1" value={employeeManageForm.target_balance} placeholder={`현재 ${Number(employeeManageModal.point_balance ?? 0).toLocaleString()} P · 조정하지 않으면 비워두세요`} onChange={(event) => setEmployeeManageForm((form) => ({ ...form, target_balance: event.target.value }))} /></label>}
          <div className="row-actions invite-modal-actions"><button className="primary" disabled={busy}>저장</button><button className="ghost" type="button" onClick={() => setEmployeeManageModal(null)}>닫기</button></div>
        </form>
        <div className="company-manage-row employee-remove-row"><p><strong>사원 삭제</strong><span>이 회사에서만 빠지고 앱 계정은 개인 회원으로 남아요. 지난 기록은 그대로예요.{Number(employeeManageModal.point_balance ?? 0) > 0 ? ' 남은 포인트를 0으로 조정한 뒤 삭제할 수 있어요.' : ''}</span></p><button type="button" className="ghost danger-text" disabled={busy || Number(employeeManageModal.point_balance ?? 0) > 0} onClick={() => removeEmployee(employeeManageModal)}>사원 삭제</button></div>
      </section>
    </div>}

    {employeeTxModal && <div className="modal-backdrop" onClick={() => setEmployeeTxModal(null)}>
      <section className="invite-modal employee-history-modal" onClick={(event) => event.stopPropagation()}>
        <div className="panel-title"><div><h2>직원 이용내역</h2><p className="panel-note">{employeeTxModal.employee.display_name ?? '직원'}님의 최근 이용내역입니다.</p></div><button className="ghost icon-button" onClick={() => setEmployeeTxModal(null)} aria-label="닫기"><X size={20}/></button></div>
        <h3>식대 이용내역</h3>
        {(employeeTxModal.items?.length ?? 0) === 0 ? <p className="empty-state">아직 이용내역이 없어요.</p> : <div className="table-wrap"><table><thead><tr><th>일시</th><th>식당</th><th>내역</th><th>구분</th><th>금액</th></tr></thead><tbody>{employeeTxModal.items.map((item) => <tr key={item.id}><td>{item.created_at ? new Date(item.created_at).toLocaleString('ko-KR') : '-'}</td><td>{item.merchant_name ?? '-'}</td><td>{item.product_name ?? item.tx_code ?? '-'}</td><td>{item.kind}</td><td>{krw(Math.abs(Number(item.amount ?? 0)))}</td></tr>)}</tbody></table></div>}
        <h3>포인트 내역</h3>
        {(employeeTxModal.pointItems?.length ?? 0) === 0 ? <p className="empty-state">아직 포인트 내역이 없어요.</p> : <div className="table-wrap"><table><thead><tr><th>일시</th><th>구분</th><th>금액</th><th>변경 후 잔액</th></tr></thead><tbody>{employeeTxModal.pointItems.map((item) => <tr key={item.id}><td>{item.created_at ? new Date(item.created_at).toLocaleString('ko-KR') : '-'}</td><td>{item.type === 'charge' ? '충전' : item.type === 'use' ? '사용' : '조정'}</td><td>{`${Number(item.amount ?? 0) > 0 ? '+' : ''}${Number(item.amount ?? 0).toLocaleString()} P`}</td><td>{`${Number(item.balance_after ?? 0).toLocaleString()} P`}</td></tr>)}</tbody></table></div>}
      </section>
    </div>}

    {showCompanyLegacy && <section className="inline-summary-row" aria-label="사원 관리 요약">
      {!acting && <div><Bell size={20}/><span>가입요청</span><strong>{requests.length}명</strong></div>}
      <div><Users size={20}/><span>직원</span><strong>{employees ? `${employees.items.length}명` : '조회 중'}</strong></div>
      <div><QrCode size={20}/><span>초대코드</span><strong>{me?.invite_code ?? '-'}</strong><button type="button" className="ghost" onClick={copyCompanyInviteCode} disabled={!me?.invite_code}>복사</button></div>
    </section>}

    {isMerchantAdmin && merchantSection === 'payment-history' && <PaymentHistoryDashboard request={merchantRequest}/>}

    {showCompanyLegacy && mealPolicy && <section className="panel meal-policy-panel merchant-regular-weight" aria-labelledby="meal-policy-title">
      <div className="panel-title">
        <div><h2 id="meal-policy-title">식대 사용시간 설정</h2><p className="panel-note">회사 장부·선구매 식사를 쓸 수 있는 시간을 정합니다. 직원이 직접 구매한 식권은 시간 제한을 받지 않아요.</p></div>
        <span className="badge">{[mealPolicy.enabled ? '시간 제한 사용 중' : '', mealPolicy.daily_count_limit ? `하루 ${mealPolicy.daily_count_limit}번` : ''].filter(Boolean).join(' · ') || '제한 없음'}</span>
      </div>
      <form className="meal-policy-form" onSubmit={saveMealPolicy}>
        <label className="policy-toggle"><input type="checkbox" checked={mealPolicyForm.enabled} onChange={(event) => setMealPolicyForm((form) => ({ ...form, enabled: event.target.checked }))} /> 사용시간 제한 켜기</label>
        <div className="meal-policy-windows">
          {[['lunch', '중식'], ['dinner', '석식']].map(([key, label]) => <fieldset key={key} disabled={!mealPolicyForm.enabled}>
            <legend><label className="policy-toggle"><input type="checkbox" checked={mealPolicyForm[`${key}_enabled`]} onChange={(event) => setMealPolicyForm((form) => ({ ...form, [`${key}_enabled`]: event.target.checked }))} /> {label} 사용</label></legend>
            <label>{label} 시작<input type="time" value={mealPolicyForm[`${key}_start`]} disabled={!mealPolicyForm.enabled || !mealPolicyForm[`${key}_enabled`]} onChange={(event) => setMealPolicyForm((form) => ({ ...form, [`${key}_start`]: event.target.value }))} required /></label>
            <label>{label} 종료<input type="time" value={mealPolicyForm[`${key}_end`]} disabled={!mealPolicyForm.enabled || !mealPolicyForm[`${key}_enabled`]} onChange={(event) => setMealPolicyForm((form) => ({ ...form, [`${key}_end`]: event.target.value }))} required /></label>
          </fieldset>)}
        </div>
        <div className="meal-policy-count">
          <label htmlFor="meal-daily-count">하루 사용 횟수</label>
          <div><input id="meal-daily-count" type="number" inputMode="numeric" min="1" max="20" step="1" placeholder="제한 없음" value={mealPolicyForm.daily_count_limit} onChange={(event) => setMealPolicyForm((form) => ({ ...form, daily_count_limit: event.target.value }))} /><span>번</span></div>
          <p className="muted">직원 한 명이 하루에 회사 식대로 먹을 수 있는 횟수예요. 비워 두면 제한이 없어요. 한 번에 여러 끼를 결제하면 그 수만큼 셉니다. 직원이 직접 구매한 식권은 세지 않아요.</p>
        </div>
        {mealPolicyBlocked && <p className="meal-policy-problem" role="alert">{mealPolicyBlocked}</p>}
        <div className="actions"><button type="submit" className="primary" disabled={busy || Boolean(mealPolicyBlocked)}>사용시간 저장</button><span className="muted">{mealPolicyForm.enabled ? '설정한 시간 밖에는 회사 식대로 결제되지 않고, 내 식권이 있는 직원은 그것으로 결제할 수 있어요.' : '지금은 언제든 회사 식대로 결제할 수 있어요.'}</span></div>
      </form>
    </section>}
    {showCompanyLegacy && <section className="panel employee-panel merchant-regular-weight merchant-open-table">
      <div className="panel-title">
        <div><p className="panel-note titleless-guidance">직원 정보, 포인트 잔액과 이번 달 이용 현황을 확인합니다.</p></div>
        <div className="employee-panel-actions"><button type="button" className="primary" onClick={() => setEmployeeAddOpen(true)} disabled={employees?.bulk_migration_required}>+ 직원 추가</button><button className="ghost bulk-open-button" onClick={() => setEmployeeBulkOpen(true)} disabled={employees?.bulk_migration_required}>직원 일괄등록</button><span className="badge">{employees?.items?.length ?? 0}명</span></div>
      </div>
      {employees?.bulk_migration_required && <div className="alert error">0017_employee_bulk_invites.sql 적용 후 직원 일괄등록을 사용할 수 있어요.</div>}
      {(employees?.items?.length ?? 0) === 0 ? <p className="empty-state">등록된 직원이 없어요. 직원을 추가하거나 일괄등록하면 앱에 가입할 때 바로 연결되고, 명단에 없는 직원은 초대코드로 가입하면 여기에 표시됩니다.</p> : <div className="table-wrap"><table><thead><tr><th>상태</th><th>부서</th><th>팀</th><th>이름</th><th>사번</th><th>전화번호</th><th>포인트 잔액</th><th>관리</th></tr></thead><tbody>{employees.items.map((employee) => <tr key={employee.id}><td><span className={`badge${employee.is_staged && employee.status === 'declined' ? ' badge-declined' : ''}`}>{employee.is_staged ? (employee.status === 'declined' ? '직원 거절' : '초대대기') : employee.status === 'active' ? '사용중' : employee.status}</span></td><td>{departmentParts(employee.department).departmentName || '-'}</td><td>{departmentParts(employee.department).teamName || '-'}</td><td><strong>{employee.display_name || '이름 없음'}</strong></td><td>{employee.employee_no || '-'}</td><td>{employee.phone || '-'}</td><td>{employee.is_staged ? '-' : `${Number(employee.point_balance ?? 0).toLocaleString()} P`}</td><td>{employee.is_staged ? (employee.status === 'declined'
        ? <span className="staged-declined"><span className="muted">직원이 전환을 거절했어요{employee.declined_at ? ` (${new Date(employee.declined_at).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' })})` : ''}</span><button type="button" className="ghost" disabled={busy} onClick={() => reinviteEmployee(employee)}>다시 초대</button><button type="button" className="ghost danger-text" disabled={busy} onClick={() => deleteStagedEmployee(employee)} aria-label={`${employee.display_name ?? '직원'} 등록 삭제`}>삭제</button></span>
        : <span className="staged-declined"><span className="muted">최초 가입 대기</span><button type="button" className="ghost danger-text" disabled={busy} onClick={() => deleteStagedEmployee(employee)} aria-label={`${employee.display_name ?? '직원'} 등록 삭제`}>삭제</button></span>) : <button className="ghost icon-button" disabled={busy} onClick={() => openEmployeeManage(employee)} aria-label={`${employee.display_name ?? '직원'} 관리`} title="직원 관리"><Settings size={18}/></button>}</td></tr>)}</tbody></table></div>}
    </section>}




    {isMerchantAdmin && merchantContentSection === 'vouchers' && <VoucherProductsPanel items={voucherProducts} migrationRequired={voucherProductsMigrationRequired} token={token} busy={busy} cropImage={requestImageCrop} uploadImage={uploadProductImage} deleteImage={deleteProductImage} onChanged={load} setBusy={setBusy} setError={setError} setMessage={setMessage} />}

    {isMerchantAdmin && merchantContentSection === 'coupons' && <CouponManagementPanel token={token} items={coupons} migrationRequired={couponsMigrationRequired} loadError={couponLoadError} busy={busy} onChanged={load} setBusy={setBusy} setError={setError} setMessage={setMessage} />}

    {isMerchantAdmin && merchantContentSection === 'payment-qr' && <PaymentQrPanel recentPaymentAlerts={recentPaymentAlerts} merchantQr={merchantQr} merchantQrImageUrl={merchantQrImageUrl} merchantPayUrl={merchantPayUrl} onDownload={downloadMerchantQrPdf} onCopy={copyMerchantPayUrl} />}

    {isMerchantAdmin && merchantContentSection === 'notifications' && <NotificationPanel token={token} history={notifications} migrationRequired={notificationsMigrationRequired} onSent={load} setMessage={setMessage} />}

    {isMerchantAdmin && merchantContentSection === 'daily-menu' && <section className="panel daily-menu-panel">
      <div className="panel-title">
        <div><p className="panel-note titleless-guidance">날짜를 선택해 오늘과 이후의 뷔페 메뉴를 미리 저장할 수 있어요.</p></div>
        <span className="badge">{dailyMenuForm.service_date}</span>
      </div>
      {dailyMenu?.migration_required && <div className="alert error">오늘 메뉴 DB 마이그레이션이 아직 적용되지 않아 기본 메뉴만 표시 중이에요. 0006_merchant_daily_menus.sql 적용 후 저장이 활성화됩니다.</div>}
      <div className="daily-menu-editor">
      <form className="daily-menu-form" onSubmit={saveDailyMenu}>
        <label>메뉴 날짜<input type="date" min={todayInput()} value={dailyMenuForm.service_date} onChange={(event) => selectDailyMenuDate(event.target.value)} required /></label>
        <input value={dailyMenuForm.title} onChange={(event) => setDailyMenuForm((form) => ({ ...form, title: event.target.value }))} placeholder="제목" required />
        <textarea value={dailyMenuForm.menu_text} onChange={(event) => setDailyMenuForm((form) => ({ ...form, menu_text: event.target.value }))} placeholder="예: 김치찌개, 제육볶음, 현미밥, 계절 샐러드, 반찬 4종" required rows={4} />
        <div className="menu-photo-editor">
          <label className="image-picker">메뉴 사진 (최대 {MAX_MENU_PHOTOS}장, 한 장에 5MB까지)<input type="file" multiple accept="image/jpeg,image/png,image/webp,image/gif" onChange={selectDailyMenuImage} disabled={busy || photoSlotsLeft(dailyMenuForm.image_urls) === 0}/></label>
          {dailyMenuForm.image_urls.length > 0 && <ul className="menu-photo-editor-list" aria-label="올린 메뉴 사진">
            {dailyMenuForm.image_urls.map((url, index) => <li className="menu-photo-editor-item" key={url}>
              <img src={url} alt={`메뉴 사진 ${index + 1}`} />
              <span className="menu-photo-editor-badge">{index === 0 ? '1 · 대표' : index + 1}</span>
              <div className="menu-photo-editor-actions">
                <button type="button" className="ghost" aria-label={`사진 ${index + 1} 앞으로`} disabled={busy || index === 0} onClick={() => setDailyMenuForm((form) => ({ ...form, image_urls: movePhoto(form.image_urls, index, -1) }))}>←</button>
                <button type="button" className="ghost" aria-label={`사진 ${index + 1} 뒤로`} disabled={busy || index === dailyMenuForm.image_urls.length - 1} onClick={() => setDailyMenuForm((form) => ({ ...form, image_urls: movePhoto(form.image_urls, index, 1) }))}>→</button>
                <button type="button" className="ghost" aria-label={`사진 ${index + 1} 빼기`} disabled={busy} onClick={() => setDailyMenuForm((form) => ({ ...form, image_urls: removePhoto(form.image_urls, index) }))}>빼기</button>
              </div>
            </li>)}
          </ul>}
          <p className="menu-photo-editor-note">{dailyMenuForm.image_urls.length === 0
            ? '사진을 여러 장 올리면 손님 앱에서 좌우로 넘겨 볼 수 있어요.'
            : `${dailyMenuForm.image_urls.length}/${MAX_MENU_PHOTOS}장 · 첫 번째 사진이 대표 사진이에요. 순서를 바꾸거나 뺀 뒤 아래 저장을 눌러야 반영돼요.`}</p>
        </div>
        <button className="primary" disabled={busy || dailyMenu?.migration_required}>선택 날짜 메뉴 저장</button>
      </form>
      {themeContext.extras && <DailyMenuPhonePreview form={dailyMenuForm}/>}
      </div>
      <div className="daily-menu-schedule">
        <h3>저장된 메뉴 일정</h3>
        {(dailyMenu?.menus?.length ?? 0) === 0
          ? <p className="empty-state">오늘 이후에 저장된 메뉴가 없어요.</p>
          : <div className="product-list">{dailyMenu.menus.map((menu) => <article className="product-item" key={menu.id}>
              {menuPhotos(menu)[0] ? <img className="product-image-preview" src={menuPhotos(menu)[0]} alt="" /> : <div className="product-image-placeholder">이미지 없음</div>}
              <div className="product-copy"><strong>{menu.service_date} · {menu.title}</strong><span>{menu.menu_text}</span>{menuPhotos(menu).length > 1 && <span>사진 {menuPhotos(menu).length}장</span>}</div>
              <button type="button" className="ghost" onClick={() => selectDailyMenuDate(menu.service_date)}>수정</button>
            </article>)}</div>}
      </div>
    </section>}



    {showCompanyLegacy && !acting && <section className="panel">
      <div className="panel-title">
        <h2>가입 요청 승인</h2>
        <span className="badge">pending {requests.length}</span>
      </div>
      {requests.length === 0 ? <p className="empty-state">승인 대기 중인 직원이 없어요. 오늘 운영은 깔끔해요 🌱</p> : <div className="table-wrap">
        <table>
          <thead><tr><th>이름</th><th>그룹</th><th>요청일</th><th>처리</th></tr></thead>
          <tbody>
            {requests.map((request) => <tr key={request.id}>
              <td><strong>{request.display_name}</strong></td>
              <td>{request.group_id?.slice(0, 8) ?? '-'}</td>
              <td>{request.created_at ? new Date(request.created_at).toLocaleString('ko-KR') : '-'}</td>
              <td className="row-actions">
                <button className="approve" onClick={() => decide(request.id, 'approve')} disabled={busy}><CheckCircle2 size={16}/> 승인</button>
                <button className="reject" onClick={() => decide(request.id, 'reject')} disabled={busy}><XCircle size={16}/> 거절</button>
              </td>
            </tr>)}
          </tbody>
        </table>
      </div>}
    </section>}
    {(isMerchantAdmin || me?.role === 'company_admin') && accountSettingsOpen && <div className="modal-backdrop account-settings-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setAccountSettingsOpen(false); }}>
      <section className="invite-modal account-settings-modal" role="dialog" aria-modal="true" aria-labelledby="account-settings-title">
        <div className="panel-title"><div><span className="eyebrow">ACCOUNT</span><h2 id="account-settings-title">관리자 정보 설정</h2><p className="panel-note">{isMerchantAdmin ? '식당 이름, 관리자 이름, 휴대폰 번호와 로그인 비밀번호를 변경할 수 있어요.' : '관리자 이름, 휴대폰 번호와 로그인 비밀번호를 변경할 수 있어요.'}</p></div><button type="button" className="icon-button" onClick={() => setAccountSettingsOpen(false)} disabled={busy} aria-label="닫기"><X size={20}/></button></div>
        {error && <div className="alert error">{error}</div>}
        <form className="account-settings-form" onSubmit={saveAccountSettings}>
          <label>로그인 이메일<input type="email" value={session.user.email ?? ''} disabled/></label>
          {isMerchantAdmin && <label>식당 이름<input value={accountSettingsForm.merchant_name} maxLength="80" onChange={(event) => setAccountSettingsForm((form) => ({ ...form, merchant_name: event.target.value }))} required/></label>}
          <label>관리자 이름<input value={accountSettingsForm.display_name} maxLength="80" onChange={(event) => setAccountSettingsForm((form) => ({ ...form, display_name: event.target.value }))} required autoFocus/></label>
          <label>휴대폰 번호 (비밀번호 찾기용)<input type="tel" inputMode="tel" value={accountSettingsForm.admin_phone} placeholder="010-1234-5678" autoComplete="tel" onChange={(event) => setAccountSettingsForm((form) => ({ ...form, admin_phone: event.target.value }))}/></label>
          <p className="panel-note account-phone-note">비밀번호를 잊으면 이 번호로 인증번호 문자를 보내 드려요. 등록하지 않으면 비밀번호를 직접 찾을 수 없어요.</p>
          <label>새 비밀번호<input type="password" value={accountSettingsForm.password} minLength="6" autoComplete="new-password" placeholder="변경할 때만 입력 (6자 이상)" onChange={(event) => setAccountSettingsForm((form) => ({ ...form, password: event.target.value }))}/></label>
          <label>새 비밀번호 확인<input type="password" value={accountSettingsForm.password_confirm} minLength="6" autoComplete="new-password" placeholder="새 비밀번호를 다시 입력" onChange={(event) => setAccountSettingsForm((form) => ({ ...form, password_confirm: event.target.value }))}/></label>
          <div className="row-actions"><button type="button" className="ghost" onClick={() => setAccountSettingsOpen(false)} disabled={busy}>취소</button><button className="primary" disabled={busy}>{busy ? '저장 중...' : '변경사항 저장'}</button></div>
        </form>
        <LegalLinks />
      </section>
    </div>}
    </div>
  </main></ThemeContext.Provider>;
}

function App() {
  const missingEnv = assertEnv();
  const [session, setSession] = useState(null);
  const [booting, setBooting] = useState(true);
  const inviteToken = new URLSearchParams(window.location.search).get('invite');
  const [resetToken, setResetToken] = useState(() => new URLSearchParams(window.location.search).get('reset'));

  useEffect(() => {
    if (!supabase) {
      setBooting(false);
      return;
    }
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setBooting(false);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => setSession(nextSession));
    return () => listener.subscription.unsubscribe();
  }, []);

  // This device only. The default (global) scope ends the account's sessions everywhere,
  // which logged the restaurant's counter screen out whenever the admin logged out on a PC.
  async function logout() {
    await supabase.auth.signOut({ scope: 'local' });
    setSession(null);
  }

  if (booting) return <main className="loading"><BrandMark /><div className="spinner"/></main>;
  if (inviteToken) return <InviteClaimScreen token={inviteToken} missingEnv={missingEnv} session={session} onClaimed={() => { window.history.replaceState({}, '', '/'); supabase.auth.getSession().then(({ data }) => setSession(data.session)); }} />;
  // A mailed reset link wins over an open session: the person holding it wants a new password.
  if (resetToken) return <ResetPasswordScreen token={resetToken} onDone={async () => {
    window.history.replaceState({}, '', '/');
    if (session) await supabase?.auth.signOut();
    setResetToken(null);
  }} />;
  if (!session) return <LoginScreen missingEnv={missingEnv} onLogin={setSession} />;
  return <Dashboard session={session} onLogout={logout} />;
}

// /charge: 식권충전 only. For a counter PC or tablet that should put vouchers in and do nothing else:
// the same login, the same screen and the same server rules as 식당 관리 → 식권충전, without the rest of the admin page.
// "홈 화면에 추가": opens the browser's own question where there is one (Chrome on Android),
// and shows where the menu item is everywhere else (iPhone has no such question).
// A small house at the top left of the login screen only. Not drawn once the page was opened from the home-screen icon.
function ChargeInstallButton() {
  const [prompt, setPrompt] = useState(null);
  const [installed, setInstalled] = useState(() => openedFromHomeScreen());
  const [guide, setGuide] = useState(null);
  useEffect(() => onInstallPrompt(setPrompt), []);
  useEffect(() => {
    const done = () => setInstalled(true);
    window.addEventListener('appinstalled', done);
    return () => window.removeEventListener('appinstalled', done);
  }, []);
  if (installed) return null;
  async function add() {
    if (prompt && await askInstall() !== 'unavailable') return;
    setGuide(installGuide(navigator.userAgent, navigator.maxTouchPoints));
  }
  return <>
    <button type="button" className="charge-install-button" aria-label="홈 화면에 추가" title="홈 화면에 추가" onClick={add}><Home size={20} aria-hidden="true"/></button>
    {guide && <div className="modal-backdrop charge-install-backdrop" onClick={() => setGuide(null)}>
      <section className="invite-modal charge-install-sheet" role="dialog" aria-modal="true" aria-labelledby="charge-install-title" onClick={(event) => event.stopPropagation()}>
        <h2 id="charge-install-title">{guide.title}</h2>
        <p>홈 화면에 식권충전 아이콘을 만들어 두면 앱처럼 바로 열 수 있어요.</p>
        <ol>{guide.steps.map((step) => <li key={step}>{step}</li>)}</ol>
        <div className="modal-actions"><button type="button" className="primary" onClick={() => setGuide(null)}>확인</button></div>
      </section></div>}
  </>;
}

function ChargeOnlyApp() {
  const missingEnv = assertEnv();
  const [session, setSession] = useState(null);
  const [booting, setBooting] = useState(true);
  const [me, setMe] = useState(null);
  const [merchantName, setMerchantName] = useState('');
  const [problem, setProblem] = useState('');
  const [attempt, setAttempt] = useState(0);
  const token = session?.access_token ?? null;
  // "홈 화면에 추가" on a phone gives a 식권충전 icon that opens this page without the browser bars.
  useEffect(() => {
    const previousTitle = document.title;
    document.title = '밥대리 식권충전';
    const added = [
      Object.assign(document.createElement('link'), { rel: 'manifest', href: '/charge/manifest.webmanifest' }),
      Object.assign(document.createElement('link'), { rel: 'apple-touch-icon', href: '/charge/apple-touch-icon.png' }),
      Object.assign(document.createElement('meta'), { name: 'apple-mobile-web-app-title', content: '식권충전' }),
      Object.assign(document.createElement('meta'), { name: 'mobile-web-app-capable', content: 'yes' }),
    ];
    added.forEach((el) => document.head.appendChild(el));
    return () => { added.forEach((el) => el.remove()); document.title = previousTitle; };
  }, []);
  useEffect(() => {
    if (!supabase) { setBooting(false); return undefined; }
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setBooting(false); });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => setSession(next));
    return () => listener.subscription.unsubscribe();
  }, []);
  useEffect(() => {
    setMe(null); setMerchantName(''); setProblem('');
    if (!token) return undefined;
    let live = true;
    apiFetch('/me', token)
      .then((data) => {
        if (!live) return;
        setMe(data);
        // The name is only a label: the screen works without it.
        if (data?.role === 'merchant_admin') apiFetch('/admin/merchant/qr', token).then((qr) => { if (live) setMerchantName(qr?.merchant?.name ?? ''); }).catch(() => {});
      })
      .catch((error) => { if (live) setProblem(error.message || '계정 정보를 불러오지 못했어요.'); });
    return () => { live = false; };
  }, [token, attempt]);
  const request = useMemo(() => (path, options) => apiFetch(path, token, options), [token]);
  // This device only (see App.logout).
  async function logout() {
    await supabase.auth.signOut({ scope: 'local' });
    setSession(null);
  }
  if (booting) return <main className="loading"><BrandMark /><div className="spinner"/></main>;
  if (!session) return <LoginScreen missingEnv={missingEnv} onLogin={setSession} purpose="charge" extra={<ChargeInstallButton />} />;
  const account = session.user?.email ?? '';
  const bar = <header className="charge-only-bar">
    <BrandMark />
    <div className="charge-only-who"><strong>{merchantName || '식권충전'}</strong><span>{account}</span></div>
    <button type="button" className="ghost" onClick={logout}>로그아웃</button>
  </header>;
  if (problem) return <main className="charge-only">{bar}<div className="alert error" role="alert">{problem} <button type="button" className="ghost" onClick={() => setAttempt((value) => value + 1)}>다시 시도</button></div></main>;
  if (!me) return <main className="loading" role="status"><BrandMark /><div className="spinner"/></main>;
  // The server refuses everyone else as well; this only says so before a button is pressed.
  if (me.role !== 'merchant_admin') return <main className="charge-only">{bar}
    <article className="panel charge-only-denied" role="alert"><h3>식당관리자 계정만 사용할 수 있어요</h3>
      <p className="panel-note">식권충전은 식당관리자 계정으로 로그인해야 합니다. 로그아웃한 뒤 식당관리자 계정으로 다시 로그인해 주세요.</p>
      <button type="button" onClick={logout}>로그아웃</button></article></main>;
  return <main className="charge-only">{bar}<MerchantVoucherCharge request={request}/></main>;
}

const routePath = window.location.pathname.replace(/\/+$/, '') || '/';
if (routePath === '/charge') watchInstallPrompt();   // the browser offers it early, before the screen is drawn
createRoot(document.getElementById('root')).render(
  routePath === '/shop' ? <React.Suspense fallback={<main className="loading" role="status">구매 화면 불러오는 중…</main>}><PurchaseApp supabase={supabase} apiBaseUrl={apiBaseUrl} /></React.Suspense>
  : routePath === '/counter' ? <React.Suspense fallback={<main className="loading" role="status">카운터 화면 불러오는 중…</main>}><CounterScanApp supabase={supabase} apiBaseUrl={apiBaseUrl} /></React.Suspense>
  : routePath === '/charge' ? <ChargeOnlyApp />
  : <App />);
