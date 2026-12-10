// Platform admin screen built on the astryx design system (pilot, D-27).
// Loaded lazily from main.jsx so the other admin roles never download astryx.
import { useMemo, useState } from 'react';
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
function SettingsDialog({ isOpen, onClose, email, themeId, themeSaving, onChangeTheme, onChangePassword }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [done, setDone] = useState('');
  const close = () => { setPassword(''); setConfirm(''); setProblem(''); setDone(''); onClose(); };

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
function CompanyPicker({ merchants, busy, onLoadCompanies, onOpenCompany }) {
  const [merchantId, setMerchantId] = useState('');
  const [companies, setCompanies] = useState(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState('');
  const [opening, setOpening] = useState('');

  async function choose(id) {
    setMerchantId(id); setCompanies(null); setProblem('');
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
          { key: 'staff', header: '사원', width: proportional(2), renderCell: (c) => <Text>{`가입 ${c.employee_count}명 · 등록 대기 ${c.staged_count}명`}</Text> },
          { key: 'admin', header: '업체 관리자', width: pixel(136), renderCell: (c) => <Badge variant={c.admin_count > 0 ? 'success' : 'neutral'} label={c.admin_count > 0 ? '있음' : '없음'} /> },
          { key: 'open', header: '관리', width: pixel(186), renderCell: (c) => <Button variant="secondary" label={opening === c.company_id ? '여는 중…' : '업체 화면 열기'} onClick={() => open(c)} isDisabled={busy || !!opening || c.link_status !== 'active'} /> },
        ]}
      />}
    </VStack>
  </Panel>;
}

export default function PlatformAdminScreen({ email, me, merchants, busy, error, message, onCreate, onInvite, onRefresh, onLogout, onLoadCompanies, onOpenCompany, themeId = 'default', themeSaving = false, onChangeTheme, onChangePassword }) {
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

          {onLoadCompanies && <CompanyPicker merchants={items} busy={busy} onLoadCompanies={onLoadCompanies} onOpenCompany={onOpenCompany} />}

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
        themeId={themeId} themeSaving={themeSaving} onChangeTheme={onChangeTheme} onChangePassword={onChangePassword} />}
      </div>
    </Theme>
  </InternationalizationProvider>;
}
