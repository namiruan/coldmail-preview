import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  RefreshCw, Settings, AlertTriangle, BarChart3, ExternalLink, X, SearchX, LogIn,
} from 'lucide-react';
import { toast } from 'sonner';
import { blobUrl } from '../data/repo';
import type { EmailTemplate } from '../data/defaultTemplates';
import {
  loadConfig, saveConfig, configReady, validClientId, validPropertyId, hasToken, signIn, signOut, GaError,
  type GaConfig,
} from '../data/ga4';
import { loadTemplateStats, type SendRow } from '../data/sends';
import { toPeriods, rate, pct, int, periodLabel, COLD_SPECS, type Period } from '../data/performance';
import { VariantCard, Trend, CompareCards } from './PerfCharts';

const SETUP_DOC = 'docs/performance-setup.md';

/* ══════════════════════════════════════════
   설정 — OAuth 클라이언트 ID·GA4 속성 ID
══════════════════════════════════════════ */
function SettingsForm({ initial, onSave, onCancel, onSignOut }: {
  initial: GaConfig; onSave: (c: GaConfig) => void; onCancel?: () => void; onSignOut?: () => void;
}) {
  const [c, setC] = useState(initial);
  const set = (k: keyof GaConfig) => (e: React.ChangeEvent<HTMLInputElement>) => setC({ ...c, [k]: e.target.value });
  const valid = validClientId(c.clientId) && validPropertyId(c.propertyId);
  return (
    <form className="perf-settings" onSubmit={e => { e.preventDefault(); if (valid) onSave(c); }}>
      <label className="perf-field">
        <span className="text-form-label">OAuth 클라이언트 ID</span>
        <input className="perf-input text-input-md" value={c.clientId} onChange={set('clientId')}
          placeholder="…apps.googleusercontent.com" autoComplete="off" />
      </label>
      <label className="perf-field">
        <span className="text-form-label">GA4 속성 ID</span>
        <input className="perf-input text-input-md" value={c.propertyId} onChange={set('propertyId')}
          placeholder="숫자 9자리 안팎" inputMode="numeric" autoComplete="off" />
      </label>
      <span className="text-helper perf-helper">이 브라우저에만 저장됩니다. 비밀번호가 아니라 이름표라, 알려져도 GA4 권한 없이는 아무것도 볼 수 없습니다.</span>
      <div className="perf-settings__actions">
        <a href={blobUrl(SETUP_DOC)} target="_blank" rel="noopener noreferrer" className="btn btn--ghost btn--sm text-button-sm">
          설정 방법 <ExternalLink className="ico-sm" />
        </a>
        {onSignOut && <button type="button" onClick={onSignOut} className="btn btn--ghost btn--sm text-button-sm">로그아웃</button>}
        <span className="perf-spacer" />
        {onCancel && <button type="button" onClick={onCancel} className="btn btn--secondary btn--sm text-button-sm">취소</button>}
        <button type="submit" disabled={!valid} className={`btn btn--primary btn--sm text-button-sm${valid ? '' : ' btn--disabled'}`}>
          저장
        </button>
      </div>
    </form>
  );
}

/* ══════════════════════════════════════════
   범위 — 메일 하나, 또는 분류 전체
══════════════════════════════════════════ */

/** 무엇의 성과를 볼지. 목록 항목(시안 묶음) 하나, 소분류(안면인식서비스·퇴직공제 …), 또는 분류(콜드메일) 전체. */
export type PerfScope =
  | { kind: 'entry'; title: string; templates: EmailTemplate[] }
  | { kind: 'group'; name: string }
  | { kind: 'category'; name: string };

/**
 * 발송 기록은 콜드메일만 적는다. 그래서 콜드메일 분류는 기록 전체이고(시안을 못 이은
 * 줄도 콜드메일이다), 다른 분류는 시안이 이어진 줄만 본다.
 */
function inScope(p: Period, scope: PerfScope): Period | null {
  if (scope.kind === 'category') {
    if (scope.name === '콜드메일') return p;
    return p.variants.some(v => v.template?.category === scope.name) ? p : null;
  }
  if (scope.kind === 'group') return p.variants.some(v => v.template?.group === scope.name) ? p : null;
  const keys = new Set(scope.templates.map(t => t.key));
  return p.variants.some(v => v.template && keys.has(v.template.key)) ? p : null;
}

// 패널을 닫았다 열어도 다시 부르지 않게 모듈에 둔다. 「새로고침」으로만 다시 센다.
let cache: { rows: SendRow[]; at: number } | null = null;

type Status =
  | 'setup'        // 설정값이 없다
  | 'signin'       // 로그인 전
  | 'loading'
  | 'ready';

/* ══════════════════════════════════════════
   패널
══════════════════════════════════════════ */
export function PerformancePanel({ scope, onOpenTemplate, onOpenDetail, onClose }: {
  scope: PerfScope;
  /** 시안 미리보기로 가기 */
  onOpenTemplate: (key: string) => void;
  /** 목록 표에서 메일을 눌렀을 때 — 그 메일의 상세 성과로 */
  onOpenDetail: (key: string) => void;
  onClose: () => void;
}) {
  const [conf, setConf] = useState<GaConfig>(loadConfig);
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState<SendRow[] | null>(cache?.rows ?? null);
  const [loadedAt, setLoadedAt] = useState<number | null>(cache?.at ?? null);
  const [status, setStatus] = useState<Status>(() =>
    !configReady(conf) ? 'setup' : !hasToken() ? 'signin' : cache ? 'ready' : 'loading');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const isCategory = scope.kind === 'category';
  const isGroup = scope.kind === 'group';
  /** 분류·소분류는 메일 목록 표로 비교하고, 줄을 누르면 그 메일의 상세로 간다 */
  const listView = isCategory || isGroup;
  const title = scope.kind === 'category' ? `${scope.name} 전체 성과`
    : scope.kind === 'group' ? `${scope.name} 메일 성과 비교` : `${scope.title} 성과`;
  const scopeKey = scope.kind === 'entry' ? `e:${scope.templates.map(t => t.key).join(',')}` : `${scope.kind[0]}:${scope.name}`;
  useEffect(() => { setSelectedId(null); }, [scopeKey]);

  /** GA4 오류를 사람 말로 */
  const explain = (e: unknown): string => {
    if (e instanceof GaError) {
      if (e.status === 401) return '로그인이 끝났습니다. 다시 로그인하세요.';
      if (e.status === 403) {
        if (/has not been used|is disabled|SERVICE_DISABLED/i.test(e.message)) {
          return `OAuth 클라이언트를 만든 GCP 프로젝트에서 「Google Analytics Data API」를 사용 설정해야 합니다. (${e.message})`;
        }
        return `이 구글 계정에 GA4 속성 권한이 없습니다. GA4 관리 → 속성 액세스 관리에서 「뷰어」 이상을 받아야 합니다. (${e.message})`;
      }
      if (e.status === 404 || e.status === 400) return `GA4 속성 ID 를 확인하세요. (${e.message})`;
      if (e.status === 429) return `GA4 호출 한도를 넘었습니다. 잠시 뒤 새로고침하세요. (${e.message})`;
      return e.message;
    }
    return e instanceof Error ? e.message : String(e);
  };

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await loadTemplateStats(conf, COLD_SPECS());
      cache = { rows: r, at: Date.now() };
      setRows(r);
      setLoadedAt(cache.at);
      setStatus('ready');
    } catch (e) {
      setStatus(e instanceof GaError && e.status === 401 ? 'signin' : (cache ? 'ready' : 'signin'));
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }, [conf]);

  // 이미 로그인한 탭에서 처음 열면 바로 센다
  useEffect(() => { if (status === 'loading') load(); }, [status, load]);

  const login = async () => {
    setError(null);
    try {
      await signIn(conf);
      setStatus(cache ? 'ready' : 'loading');
    } catch (e) { setError(explain(e)); }
  };

  const all = useMemo(() => (rows ? toPeriods(rows) : []), [rows]);
  const periods = useMemo(
    () => all.map(p => inScope(p, scope)).filter((p): p is Period => p !== null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [all, scopeKey],
  );
  const selected = periods.find(p => p.id === selectedId) ?? periods[0];

  const saveConf = (c: GaConfig) => {
    const next = saveConfig(c);
    cache = null;
    setConf(next);
    setRows(null);
    setEditing(false);
    setStatus(!hasToken() ? 'signin' : 'loading');
  };

  const stamp = loadedAt
    ? new Date(loadedAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
    : null;
  const ready = status === 'ready';
  
  return (
    <div className="perf">
      <header className="perf-bar">
        <div className="perf-bar__title">
          <BarChart3 className="ico-md perf-bar__icon" />
          <h2 className="text-card-title">{title}</h2>
          {(isCategory || isGroup) && ready && <span className="text-meta perf-muted">기간 {periods.length}개</span>}
        </div>
        <span className="perf-spacer" />
        {ready && stamp && <span className="text-meta perf-stamp">{stamp}에 셈</span>}
        {ready && (
          <button onClick={load} disabled={busy} title="GA4 에서 다시 셉니다"
            className="btn btn--ghost btn--sm text-button-sm">
            <RefreshCw className={`ico-sm${busy ? ' perf-spin' : ''}`} />{busy ? '세는 중…' : '새로고침'}
          </button>
        )}
        {status !== 'setup' && (
          <button onClick={() => setEditing(v => !v)} title="GA4 연결 설정" aria-label="GA4 연결 설정"
            className="icon-on--md perf-icon-btn">
            <Settings />
          </button>
        )}
        <button onClick={onClose} title="미리보기로 돌아가기" aria-label="성과 닫기" className="icon-on--md perf-icon-btn">
          <X />
        </button>
      </header>

      <div className="perf-body">
        {(status === 'setup' || editing) && (
          <section className="perf-panel perf-setup">
            {status === 'setup' && (
              <div className="perf-setup__intro">
                <div className="empty-state__icon" aria-hidden><BarChart3 /></div>
                <h2 className="text-card-title">GA4 에 연결하세요</h2>
                <p className="text-body perf-muted">
                  성과는 GA4 에서 바로 셉니다. 처음 한 번, GCP 에서 만든 OAuth 클라이언트 ID 와
                  GA4 속성 ID 를 넣어 주세요.
                </p>
              </div>
            )}
            <SettingsForm
              initial={conf}
              onSave={saveConf}
              onCancel={status !== 'setup' ? () => setEditing(false) : undefined}
              onSignOut={hasToken() ? () => { signOut(); cache = null; setRows(null); setEditing(false); setStatus('signin'); } : undefined}
            />
          </section>
        )}

        {error && (
          <div className="banner banner--error" role="alert">
            <span className="banner__icon icon--md"><AlertTriangle /></span>
            <div className="banner__body"><p className="banner__message text-body">{error}</p></div>
            <button className="perf-icon-btn icon-on--md" onClick={() => setError(null)} aria-label="닫기"><X /></button>
          </div>
        )}

        {status === 'signin' && !editing && (
          <div className="perf-panel empty-state">
            <div className="empty-state__icon" aria-hidden><LogIn /></div>
            <div className="empty-state__body">
              <p className="empty-state__title text-body">구글 계정으로 로그인하세요</p>
              <p className="empty-state__description text-body perf-muted">
                GA4 속성 권한이 있는 계정이어야 숫자가 보입니다. 로그인은 이 탭에서 한 시간 동안 유지됩니다.
              </p>
            </div>
            <div className="empty-state__actions">
              <button onClick={login} className="btn btn--primary btn--md text-button-md">
                <LogIn className="ico-sm" />구글로 로그인
              </button>
            </div>
          </div>
        )}

        {status === 'loading' && (
          <p className="perf-loading text-body perf-muted">GA4 에서 세는 중…</p>
        )}

        {ready && periods.length === 0 && (
          <div className="perf-panel empty-state">
            <div className="empty-state__icon" aria-hidden><SearchX /></div>
            <div className="empty-state__body">
              <p className="empty-state__title text-body">{scope.kind === 'entry' ? scope.title : scope.name} 성과는 세지 않습니다</p>
              <p className="empty-state__description text-body perf-muted">성과는 콜드메일만 셉니다.</p>
            </div>
          </div>
        )}

        {ready && listView && periods.length > 0 && (
          <>
            <section className="perf-section">
              <CompareCards periods={[...periods].reverse()} showGroup={isCategory} onOpen={onOpenDetail} />
            </section>
            {periods.length > 1 && (
              <section className="perf-section perf-trends">
                <Trend periods={periods} title="오픈률 추이" digits={1} metric={v => rate(v.opened, v.sent)} />
                <Trend periods={periods} title="전환율 추이" digits={2} metric={v => rate(v.formEnds, v.opened)} />
              </section>
            )}
          </>
        )}

        {ready && !listView && selected && (
          <>
            {periods.length > 1 && (
              <div className="perf-periods" role="tablist" aria-label="기간">
                {periods.map(p => (
                  <button key={p.id} role="tab" aria-selected={p === selected}
                    onClick={() => setSelectedId(p.id)}
                    className={`perf-period-chip text-button-sm${p === selected ? ' perf-period-chip--on' : ''}`}>
                    {periodLabel(p)}
                  </button>
                ))}
              </div>
            )}
            <section className="perf-section">
              <div className="perf-section__head">
                <h3 className="text-page-title perf-period">{periodLabel(selected)}</h3>
                {selected.campaign && <span className="badge badge--brand badge--md text-badge">{selected.campaign}</span>}
                {!selected.end && <span className="badge badge--success badge--md text-badge">발송 중</span>}
              </div>
              <div className="perf-cards">
                {selected.variants.map(v => (
                  <VariantCard
                    key={v.id}
                    v={v}
                    others={selected.variants.filter(o => o !== v)}
                    max={Math.max(0, ...selected.variants.map(x => x.visits ?? 0))}
                    onOpen={onOpenTemplate}
                  />
                ))}
              </div>
            </section>

            {periods.length > 1 && (
              <section className="perf-section perf-trends">
                <Trend periods={periods} title="오픈률 추이" digits={1} metric={v => rate(v.opened, v.sent)} />
                <Trend periods={periods} title="전환율 추이" digits={2} metric={v => rate(v.formEnds, v.opened)} />
              </section>
            )}

          </>
        )}
      </div>

    </div>
  );
}
