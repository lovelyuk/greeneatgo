// Platform admin screen built on the astryx design system (pilot, D-27).
// Loaded lazily from main.jsx so the other admin roles never download astryx.
import { useEffect, useMemo, useState } from 'react';
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import '@astryxdesign/theme-matcha/theme.css';
import './platformAdmin.css';
import { Theme } from '@astryxdesign/core/theme';
import { matchaTheme } from '@astryxdesign/theme-matcha/built';
import { InternationalizationProvider } from '@astryxdesign/core/i18n';
import koKR from '@astryxdesign/core/locales/ko-KR.json';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Card } from '@astryxdesign/core/Card';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Table, proportional, pixel } from '@astryxdesign/core/Table';
import { Dialog } from '@astryxdesign/core/Dialog';
import { ADMIN_THEMES, themeById } from './themes.js';

const EMPTY_FORM = { name: '', owner_phone: '', category: '', avg_price: '' };
const STATUS_LABEL = { active: ['success', '운영 중'], paused: ['warning', '중지'], inactive: ['neutral', '비활성'] };

export function platformMerchantPayload(form) {
  const avg = String(form.avg_price ?? '').replace(/[^0-9]/g, '');
  return {
    name: form.name.trim(),
    owner_phone: form.owner_phone.trim() || null,
    category: form.category.trim() || null,
    avg_price: avg ? Number(avg) : null,
  };
}

function Panel({ children }) {
  return <Card><div style={{ padding: 20 }}>{children}</div></Card>;
}

function Stat({ label, value }) {
  return <Panel>
    <VStack gap={1}>
      <Text color="secondary" size="sm">{label}</Text>
      <Heading level={3}>{value}</Heading>
    </VStack>
  </Panel>;
}

// 설정: the platform admin's own screen theme and login password.
function SettingsDialog({ isOpen, onClose, email, adminPhone, themeId, themeSaving, onChangeTheme, onChangePassword, onSavePhone }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [done, setDone] = useState('');
  const [phone, setPhone] = useState(adminPhone ?? '');
  const [phoneNote, setPhoneNote] = useState(null);
  const close = () => { setPassword(''); setConfirm(''); setProblem(''); setDone(''); setPhoneNote(null); onClose(); };

  async function savePhone(event) {
    event.preventDefault();
    const digits = phone.replace(/\D/g, '');
    if (!/^01[016789][0-9]{7,8}$/.test(digits)) { setPhoneNote({ status: 'error', title: '휴대폰 번호를 010으로 시작하는 숫자로 입력해 주세요.' }); return; }
    setSaving(true); setPhoneNote(null);
    try { await onSavePhone(digits); setPhoneNote({ status: 'success', title: '휴대폰 번호를 저장했어요.' }); }
    catch (phoneError) { setPhoneNote({ status: 'error', title: phoneError.message || '휴대폰 번호를 저장하지 못했어요.' }); } finally { setSaving(false); }
  }

  async function submit(event) {
    event.preventDefault();
    setDone('');
    if (password.length < 8) { setProblem('새 비밀번호는 8자 이상으로 정해 주세요.'); return; }
    if (password !== confirm) { setProblem('두 비밀번호가 서로 달라요.'); return; }
    setSaving(true); setProblem('');
    try {
      await onChangePassword(password);
      setPassword(''); setConfirm('');
      setDone('비밀번호를 바꿨어요. 다음 로그인부터 새 비밀번호를 써 주세요.');
    } catch (passwordError) { setProblem(passwordError.message || '비밀번호를 바꾸지 못했어요.'); } finally { setSaving(false); }
  }

  return <Dialog isOpen={isOpen} onOpenChange={(open) => { if (!open) close(); }} width={480} maxHeight="94vh" purpose="form" aria-label="설정">
    <VStack gap={4}>
      <HStack gap={2} align="center">
        <Heading level={2}>설정</Heading>
        <div style={{ flex: 1 }} />
        <Button variant="ghost" label="닫기" onClick={close} />
      </HStack>

      <VStack gap={2}>
        <Heading level={3}>화면 테마</Heading>
        <select className="platform-select" aria-label="화면 테마" value={themeId} disabled={themeSaving} onChange={(event) => onChangeTheme(event.target.value)}>
          {ADMIN_THEMES.map((theme) => <option key={theme.id} value={theme.id}>{theme.label} · {theme.description}</option>)}
        </select>
        <Text color="secondary" size="sm">고르면 바로 저장돼요. 이 화면에는 밝은 바탕·어두운 바탕만 적용되고, 메뉴와 표 모양까지 바뀌는 것은 '업체 대신 관리'로 연 업체 화면이에요.</Text>
      </VStack>

      {onSavePhone && <form onSubmit={savePhone}>
        <VStack gap={3}>
          <Heading level={3}>비밀번호 찾기용 휴대폰 번호</Heading>
          <Text color="secondary" size="sm">비밀번호를 잊으면 이 번호로 인증번호 문자를 보내 드려요.</Text>
          <TextInput label="휴대폰 번호" type="tel" value={phone} onChange={setPhone} placeholder="010-1234-5678" autoComplete="tel" />
          {phoneNote && <Banner status={phoneNote.status} title={phoneNote.title} />}
          <HStack gap={2}>
            <Button type="submit" variant="secondary" label="번호 저장" isDisabled={saving || !phone} />
          </HStack>
        </VStack>
      </form>}

      <form onSubmit={submit}>
        <VStack gap={3}>
          <Heading level={3}>비밀번호 변경</Heading>
          <Text color="secondary" size="sm">로그인 이메일: {email}</Text>
          <TextInput label="새 비밀번호" type="password" value={password} onChange={setPassword} placeholder="8자 이상" autoComplete="new-password" />
          <TextInput label="새 비밀번호 확인" type="password" value={confirm} onChange={setConfirm} placeholder="한 번 더 입력" autoComplete="new-password" />
          {problem && <Banner status="error" title={problem} />}
          {done && <Banner status="success" title={done} />}
          <HStack gap={2}>
            <Button type="submit" variant="primary" label={saving ? '바꾸는 중…' : '비밀번호 바꾸기'} isDisabled={saving || !password || !confirm} />
          </HStack>
        </VStack>
      </form>
    </VStack>
  </Dialog>;
}

// Pick a restaurant, then one of its companies, to manage that company's profile and staff.
function CompanyPicker({ merchants, busy, onLoadCompanies, onOpenCompany, onActivateCompany }) {
  const [merchantId, setMerchantId] = useState('');
  const [companies, setCompanies] = useState(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState('');
  const [opening, setOpening] = useState('');
  const [activating, setActivating] = useState('');
  const [notice, setNotice] = useState('');

  // 'invited' is the state every company starts in when a restaurant registers it, whether or not an invitation was
  // ever sent: it only means no admin has signed up. So the screen says 활성화 전, not 초대 중. Until it is active, staff on its registered list
  // are not linked when they sign up in the app, so the platform admin can open it first.
  async function activate(company) {
    if (!window.confirm(`${company.name} 업체를 활성화할까요?\n\n활성화하면 등록된 사원이 앱에 가입할 때 이 업체 직원으로 연결돼요. 업체 관리자 계정은 만들어지지 않고, 문자도 보내지 않아요.`)) return;
    setActivating(company.company_id); setProblem(''); setNotice('');
    try {
      await onActivateCompany(merchantId, company.company_id);
      setCompanies(await onLoadCompanies(merchantId));
      setNotice(`${company.name} 업체를 활성화했어요.`);
    } catch (activateError) { setProblem(activateError.message); } finally { setActivating(''); }
  }

  async function choose(id) {
    setMerchantId(id); setCompanies(null); setProblem(''); setNotice('');
    if (!id) return;
    setLoading(true);
    try { setCompanies(await onLoadCompanies(id)); } catch (loadError) { setProblem(loadError.message); } finally { setLoading(false); }
  }
  async function open(company) {
    setOpening(company.company_id); setProblem('');
    try { await onOpenCompany(company); } catch (openError) { setProblem(openError.message); setOpening(''); }
  }

  return <Panel>
    <VStack gap={4}>
      <VStack gap={1}>
        <Heading level={2}>업체 대신 관리</Heading>
        <Text color="secondary">식당과 업체를 고르면 그 업체의 회사 정보와 사원을 업체 관리페이지처럼 등록·수정할 수 있어요.</Text>
      </VStack>
      <label style={{ display: 'grid', gap: 6, maxWidth: 360 }}>
        <Text size="sm" color="secondary">식당 선택</Text>
        <select className="platform-select" aria-label="식당 선택" value={merchantId} onChange={(event) => choose(event.target.value)}>
          <option value="">식당을 선택해 주세요</option>
          {merchants.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      </label>
      {problem && <Banner status="error" title={problem} />}
      {notice && <Banner status="success" title={notice} />}
      {loading && <Text color="secondary">업체 목록을 불러오는 중이에요.</Text>}
      {companies && companies.length === 0 && <Text color="secondary">이 식당에 연결된 업체가 없어요.</Text>}
      {companies && companies.length > 0 && <Table
        data={companies}
        dividers="rows"
        hasHover
        verticalAlign="middle"
        columns={[
          { key: 'name', header: '업체', width: proportional(2), renderCell: (c) => <VStack gap={0}><Text weight="semibold">{c.name}</Text><Text color="secondary" size="sm">{c.biz_reg_no ?? '-'}{c.sub_biz_no ? ` (종사업장 ${c.sub_biz_no})` : ''}</Text></VStack> },
          { key: 'type', header: '계약', width: pixel(124), renderCell: (c) => <Badge variant={c.subsidy_enabled ? 'success' : c.prepurchase_enabled ? 'warning' : 'neutral'} label={c.subsidy_enabled ? '보조금' : c.prepurchase_enabled ? '선구매' : '후불'} /> },
          { key: 'state', header: '상태', width: pixel(124), renderCell: (c) => c.company_status === 'active'
            ? <Badge variant="success" label="사용 중" />
            : c.company_status === 'invited'
              ? <VStack gap={2}><Badge variant="warning" label="활성화 전" />{onActivateCompany && <Button variant="secondary" label={activating === c.company_id ? '처리 중…' : '활성화'} onClick={() => activate(c)} isDisabled={busy || !!activating || !!opening} />}</VStack>
              : <Badge variant="neutral" label={c.company_status ?? '-'} /> },
          { key: 'staff', header: '사원', width: proportional(2), renderCell: (c) => <Text>{`가입 ${c.employee_count}명 · 등록 대기 ${c.staged_count}명`}</Text> },
          { key: 'admin', header: '업체 관리자', width: pixel(136), renderCell: (c) => <Badge variant={c.admin_count > 0 ? 'success' : 'neutral'} label={c.admin_count > 0 ? '있음' : '없음'} /> },
          { key: 'open', header: '관리', width: pixel(186), renderCell: (c) => <Button variant="secondary" label={opening === c.company_id ? '여는 중…' : '업체 화면 열기'} onClick={() => open(c)} isDisabled={busy || !!opening || c.link_status !== 'active'} /> },
        ]}
      />}
    </VStack>
  </Panel>;
}

// 취소 후 승인(자동환불): Kiwoom approvals that arrived after the buyer had given up the order (0096).
export const LATE_APPROVAL_STATUS = {
  not_attempted: ['warning', '환불 대기'],
  provider_in_flight: ['warning', '환불 요청 중 · 결과 확인 필요'],
  succeeded: ['success', '자동 환불됨'],
  failed: ['error', '환불 실패'],
  reconciliation_required: ['error', '결과 확인 필요'],
  review_required: ['warning', '확인 필요'],
};
export const LATE_APPROVAL_REVIEW_REASON = {
  CPID_MISMATCH: '다른 가맹점(CPID) 거래',
  ORDER_NOT_FOUND: '주문 없음',
  ORDER_NOT_CANCELED: '주문이 취소·실패 상태가 아님',
  AMOUNT_MISMATCH: '금액 불일치',
  PAYMENT_METHOD_MISMATCH: '결제수단 불일치',
  ORDER_HAS_APPROVAL: '같은 주문에 다른 승인 있음',
  VOUCHERS_ISSUED: '식권이 발급됨',
  ORDER_HAS_REFUND: '같은 주문에 환불 기록 있음',
  ORDER_STOP_UNPROVEN: '취소·포기 기록 없음',
};

function kstTime(value) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime())
    ? date.toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '-';
}

export function lateApprovalResultMessage(result) {
  const status = result?.status;
  if (status === 'succeeded') return result.attempted ? '키움페이 결제를 취소(환불)했어요.' : '이미 환불된 거래예요.';
  if (status === 'review_required') return `자동 환불 대상이 아니에요: ${LATE_APPROVAL_REVIEW_REASON[result.review_reason] ?? result.review_reason ?? '확인 필요'}. 키움페이 관리자에서 직접 확인해 주세요.`;
  if (status === 'failed') return `키움페이가 취소를 거절했어요: ${result.failure_message ?? result.failure_code ?? ''}`.trim();
  if (status === 'reconciliation_required' || status === 'provider_in_flight') return '취소 결과를 확인하지 못했어요. 다시 보내지 말고 키움페이 관리자에서 거래 상태를 확인해 주세요.';
  return '처리 결과를 확인하지 못했어요.';
}

function LateApprovalPanel({ busy, onLoad, onRefund }) {
  const [items, setItems] = useState(null);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [sending, setSending] = useState('');

  async function load() {
    setProblem('');
    try { setItems(await onLoad()); } catch (loadError) { setItems([]); setProblem(loadError.message); }
  }
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function refund(item) {
    const order = item.order?.order_id ?? '주문 없음';
    if (!window.confirm(`거래 ${item.transaction_id} (${order}, ${Number(item.amount).toLocaleString('ko-KR')}원)을 키움페이에서 취소(환불)할까요?\n주문 상태를 다시 확인하고, 자동 환불 대상일 때만 취소를 보내요.`)) return;
    setSending(item.id); setProblem(''); setNotice('');
    try {
      const result = await onRefund(item.id);
      await load();
      (result?.status === 'succeeded' ? setNotice : setProblem)(lateApprovalResultMessage(result));
    } catch (refundError) { setProblem(refundError.message); } finally { setSending(''); }
  }

  const list = items ?? [];
  return <Panel>
    <VStack gap={4}>
      <HStack gap={2} align="center">
        <Heading level={2}>취소 후 승인(자동환불)</Heading>
        <Badge variant={list.some((i) => i.status !== 'succeeded') ? 'warning' : 'neutral'} label={`${list.length}건`} />
        <div style={{ flex: 1 }} />
        <Button variant="secondary" label="취소 후 승인 다시 조회" onClick={load} isDisabled={busy || !!sending} />
      </HStack>
      <Text color="secondary">앱에서 결제를 취소한 뒤 은행 이체 등이 늦게 승인된 거래예요. 취소·포기가 확인된 주문은 자동으로 키움페이 취소(환불)하고, 판단할 수 없는 건은 「확인 필요」로 남겨요.</Text>
      {problem && <Banner status="error" title={problem} />}
      {notice && <Banner status="success" title={notice} />}
      {items === null
        ? <Text color="secondary">불러오는 중이에요.</Text>
        : list.length === 0
          ? <Text color="secondary">취소 후 승인된 거래가 없어요.</Text>
          : <Table
              data={list}
              dividers="rows"
              verticalAlign="middle"
              columns={[
                { key: 'received_at', header: '승인 수신', width: pixel(150), renderCell: (i) => <Text>{kstTime(i.received_at)}</Text> },
                { key: 'order', header: '주문', width: proportional(3), renderCell: (i) => <VStack gap={0}><Text weight="semibold">{i.order?.product_name ?? '-'}</Text><Text color="secondary" size="sm">{i.order?.order_id ?? '-'} · {i.order?.merchant_name ?? ''}</Text></VStack> },
                { key: 'transaction', header: '거래', width: proportional(2), renderCell: (i) => <VStack gap={0}><Text>{`${Number(i.amount).toLocaleString('ko-KR')}원 · ${i.payment_method}${i.bank_name ? ` (${i.bank_name})` : ''}`}</Text><Text color="secondary" size="sm">{i.transaction_id}</Text></VStack> },
                { key: 'status', header: '상태', width: proportional(2), renderCell: (i) => { const [variant, label] = LATE_APPROVAL_STATUS[i.status] ?? ['neutral', i.status]; return <VStack gap={1}><Badge variant={variant} label={label} />{i.refund?.review_reason && <Text color="secondary" size="sm">{LATE_APPROVAL_REVIEW_REASON[i.refund.review_reason] ?? i.refund.review_reason}</Text>}{i.refund?.failure_message && <Text color="secondary" size="sm">{i.refund.failure_message}</Text>}</VStack>; } },
                { key: 'action', header: '처리', width: pixel(150), renderCell: (i) => i.can_retry
                  ? <Button variant="secondary" label={sending === i.id ? '환불 요청 중…' : i.status === 'not_attempted' ? '환불하기' : '환불 재시도'} onClick={() => refund(i)} isDisabled={busy || !!sending} />
                  : <Text color="secondary" size="sm">{i.status === 'succeeded' ? kstTime(i.refund?.completed_at) : '키움페이에서 확인'}</Text> },
              ]}
            />}
    </VStack>
  </Panel>;
}

export default function PlatformAdminScreen({ email, me, merchants, busy, error, message, onCreate, onInvite, onRefresh, onLogout, onLoadCompanies, onOpenCompany, onActivateCompany, onLoadLateApprovals, onRefundLateApproval, themeId = 'default', themeSaving = false, onChangeTheme, onChangePassword, onSavePhone }) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The astryx screen follows only the light/dark side of the chosen admin theme.
  const dark = themeById(themeId).scheme === 'dark';
  const [form, setForm] = useState(EMPTY_FORM);
  const [invitePhone, setInvitePhone] = useState({});
  const [invite, setInvite] = useState(null);
  const [copied, setCopied] = useState(false);
  const items = merchants?.items ?? [];
  const activeCount = useMemo(() => items.filter((m) => m.status === 'active').length, [items]);
  const set = (key) => (value) => setForm((f) => ({ ...f, [key]: value }));

  async function submit(event) {
    event.preventDefault();
    if (!form.name.trim()) return;
    if (await onCreate(platformMerchantPayload(form))) setForm(EMPTY_FORM);
  }

  async function sendInvite(merchant) {
    const phone = (invitePhone[merchant.id] ?? '').trim();
    if (!phone) return;
    const row = await onInvite(merchant.id, phone);
    if (row?.token) {
      setInvitePhone((p) => ({ ...p, [merchant.id]: '' }));
      setCopied(false);
      setInvite({ merchant: merchant.name, phone, link: `${window.location.origin}/?invite=${row.token}` });
    }
  }

  async function copyInvite() {
    try { await navigator.clipboard.writeText(invite.link); setCopied(true); } catch { setCopied(false); }
  }

  return <InternationalizationProvider locale="ko-KR" messages={{ 'ko-KR': koKR }}>
    <Theme theme={matchaTheme} mode={dark ? 'dark' : 'light'}>
      <div id="platform-admin" data-mode={dark ? 'dark' : 'light'}><main style={{ maxWidth: 1040, margin: '0 auto', padding: '24px 20px 48px' }}>
        <VStack gap={5}>
          <HStack gap={3} align="center">
            <img src={dark ? '/brand/bapdaeri_lockup_light.png' : '/brand/bapdaeri_lockup.png'} alt="밥대리" style={{ height: 36 }} />
            <VStack gap={0}>
              <Heading level={1}>플랫폼 관리</Heading>
              <Text color="secondary">식당을 등록하고 사장님에게 식당관리자 초대를 보냅니다.</Text>
            </VStack>
            <div style={{ flex: 1 }} />
            {onChangePassword && <Button variant="secondary" label="설정" onClick={() => setSettingsOpen(true)} />}
            <Button variant="secondary" label="새로고침" onClick={onRefresh} isDisabled={busy} />
            <Button variant="ghost" label="로그아웃" onClick={onLogout} />
          </HStack>

          {error && <Banner status="error" title={error} />}
          {message && <Banner status="success" title={message} />}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16 }}>
            <Stat label="등록 식당" value={merchants ? `${items.length}곳` : '조회 중'} />
            <Stat label="운영 중" value={merchants ? `${activeCount}곳` : '조회 중'} />
            <Stat label="권한" value="플랫폼관리자" />
          </div>

          <Panel>
            <form onSubmit={submit}>
              <VStack gap={4}>
                <Heading level={2}>식당 등록</Heading>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
                  <TextInput label="식당명" isRequired value={form.name} onChange={set('name')} placeholder="예: 그린잇" />
                  <TextInput label="사장님 연락처" isOptional value={form.owner_phone} onChange={set('owner_phone')} placeholder="010-0000-0000" inputMode="tel" />
                  <TextInput label="카테고리" isOptional value={form.category} onChange={set('category')} placeholder="예: 한식" />
                  <TextInput label="평균가(원)" isOptional value={form.avg_price} onChange={set('avg_price')} placeholder="예: 8000" inputMode="numeric" />
                </div>
                <HStack gap={2}>
                  <Button type="submit" variant="primary" label="식당 등록" isDisabled={busy || !form.name.trim()} />
                </HStack>
              </VStack>
            </form>
          </Panel>

          <Panel>
            <VStack gap={4}>
              <HStack gap={2} align="center">
                <Heading level={2}>식당 목록</Heading>
                <Badge variant="neutral" label={`${items.length}곳`} />
              </HStack>
              {items.length === 0
                ? <Text color="secondary">{merchants ? '등록된 식당이 없어요.' : '불러오는 중이에요.'}</Text>
                : <Table
                    data={items}
                    dividers="rows"
                    hasHover
                    verticalAlign="middle"
                    columns={[
                      { key: 'name', header: '식당', width: proportional(2), renderCell: (m) => <VStack gap={0}><Text weight="semibold">{m.name}</Text><Text color="secondary" size="sm">{m.category ?? '기본'}</Text></VStack> },
                      { key: 'owner_phone', header: '사장님 연락처', width: proportional(2), renderCell: (m) => <Text>{m.owner_phone ?? '-'}</Text> },
                      { key: 'status', header: '상태', width: pixel(110), renderCell: (m) => { const [variant, label] = STATUS_LABEL[m.status] ?? ['neutral', m.status ?? '-']; return <Badge variant={variant} label={label} />; } },
                      { key: 'invite', header: '식당관리자 초대', width: proportional(4), renderCell: (m) => <HStack gap={2} align="center">
                          <div style={{ flex: 1, minWidth: 160 }}><TextInput label={`${m.name} 초대 연락처`} isLabelHidden value={invitePhone[m.id] ?? ''} onChange={(v) => setInvitePhone((p) => ({ ...p, [m.id]: v }))} placeholder="초대할 연락처" inputMode="tel" /></div>
                          <Button variant="secondary" label="초대 링크 만들기" onClick={() => sendInvite(m)} isDisabled={busy || !(invitePhone[m.id] ?? '').trim()} />
                        </HStack> },
                    ]}
                  />}
              {invite && <Banner
                status="info"
                title={`${invite.merchant} 식당관리자 초대 링크 (7일 유효)`}
                description={<VStack gap={2}>
                  <Text>{invite.phone}로 아래 링크를 보내 주세요. 링크에서 이메일·비밀번호를 정하면 식당관리자 계정이 만들어집니다.</Text>
                  <HStack gap={2} align="center">
                    <div style={{ flex: 1 }}><TextInput label="초대 링크" isLabelHidden isReadOnly value={invite.link} /></div>
                    <Button variant="primary" label={copied ? '복사됨' : '링크 복사'} onClick={copyInvite} />
                  </HStack>
                </VStack>}
                isDismissable
                onDismiss={() => setInvite(null)}
              />}
            </VStack>
          </Panel>

          {onLoadLateApprovals && onRefundLateApproval && <LateApprovalPanel busy={busy} onLoad={onLoadLateApprovals} onRefund={onRefundLateApproval} />}

          {onLoadCompanies && <CompanyPicker merchants={items} busy={busy} onLoadCompanies={onLoadCompanies} onOpenCompany={onOpenCompany} onActivateCompany={onActivateCompany} />}

          <Panel>
            <VStack gap={3}>
              <Heading level={2}>로그인 정보</Heading>
              <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr', rowGap: 10 }}>
                <Text color="secondary">이메일</Text><Text weight="semibold">{email}</Text>
                <Text color="secondary">이름</Text><Text weight="semibold">{me?.display_name ?? '-'}</Text>
                <Text color="secondary">상태</Text><Text weight="semibold">{me?.status === 'active' ? '사용 중' : me?.status ?? '-'}</Text>
              </div>
            </VStack>
          </Panel>

          <HStack gap={2}>
            <a href="/privacy.html" target="_blank" rel="noreferrer"><Text color="secondary" size="sm">개인정보 처리방침</Text></a>
            <Text color="secondary" size="sm">|</Text>
            <a href="/terms.html" target="_blank" rel="noreferrer"><Text color="secondary" size="sm">이용약관</Text></a>
          </HStack>
        </VStack>
      </main>
      {onChangePassword && settingsOpen && <SettingsDialog isOpen onClose={() => setSettingsOpen(false)} email={email}
        themeId={themeId} themeSaving={themeSaving} onChangeTheme={onChangeTheme} onChangePassword={onChangePassword} adminPhone={me?.admin_phone} onSavePhone={onSavePhone} />}
      </div>
    </Theme>
  </InternationalizationProvider>;
}
