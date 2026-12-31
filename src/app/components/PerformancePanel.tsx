import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  RefreshCw, Settings, AlertTriangle, BarChart3, ExternalLink, X, SearchX, LogIn, Pencil,
} from 'lucide-react';
import { toast } from 'sonner';
import { blobUrl, editUrl, DOC_PATH } from '../data/repo';
import type { EmailTemplate } from '../data/defaultTemplates';
import {
  loadConfig, saveConfig, configReady, hasToken, signIn, signOut, BqError,
  type BqConfig,
} from '../data/bigquery';
import { loadTemplateStats, type SendRow } from '../data/sends';
import { toPeriods, rate, pct, int, periodLabel, COLD_SPECS, type Period } from '../data/performance';
import { VariantCard, Trend } from './PerfCharts';

const SETUP_DOC = 'docs/performance-setup.md';

/* ══════════════════════════════════════════
   설정 — OAuth 클라이언트 ID·프로젝트·데이터셋
══════════════════════════════════════════ */
function SettingsForm({ initial, onSave, onCancel, onSignOut }: {
  initial: BqConfig; onSave: (c: BqConfig) => void; onCancel?: () => void; onSignOut?: () => void;
}) {
  const [c, setC] = useState(initial);
  const set = (k: keyof BqConfig) => (e: React.ChangeEvent<HTMLInputElement>) => setC({ ...c, [k]: e.target.value });
  const valid = configReady({ ...c, clientId: c.clientId.trim() }) && /\.apps\.googleusercontent\.com$/.test(c.clientId.trim());
  return (
    <form className="perf-settings" onSubmit={e => { e.preventDefault(); if (valid) onSave(c); }}>
      <label className="perf-field">
        <span className="text-form-label">OAuth 클라이언트 ID</span>
        <input className="perf-input text-input-md" value={c.clientId} onChange={set('clientId')}
          placeholder="…apps.googleusercontent.com" autoComplete="off" />
      </label>
      <label className="perf-field">
        <span className="text-form-label">GCP 프로젝트 ID</span>
        <input className="perf-input text-input-md" value={c.projectId} onChange={set('projectId')} autoComplete="off" />
      </label>
      <label className="perf-field">
        <span className="text-form-label">GA4 데이터셋</span>
          <input className="perf-input text-input-md" value={c.gaDataset} onChange={set('gaDataset')} placeholder="analytics_…" autoComplete="off" />
      </label>
      <span className="text-helper perf-helper">이 브라우저에만 저장됩니다. 비밀번호가 아니라 이름표라, 알려져도 BigQuery 권한 없이는 아무것도 볼 수 없습니다.</span>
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

/** 무엇의 성과를 볼지. 목록 항목(시안 묶음) 하나, 또는 분류(콜드메일·발신템플릿) 전체. */
export type PerfScope =
  | { kind: 'entry'; title: string; templates: EmailTemplate[] }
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
export function PerformancePanel({ scope, onOpenTemplate, onClose }: {
  scope: PerfScope;
  /** 시안 미리보기로 가기 */
  onOpenTemplate: (key: string) => void;
  onClose: () => void;
}) {
  const [conf, setConf] = useState<BqConfig>(loadConfig);
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState<SendRow[] | null>(cache?.rows ?? null);
  const [loadedAt, setLoadedAt] = useState<number | null>(cache?.at ?? null);
  const [status, setStatus] = useState<Status>(() =>
    !configReady(conf) ? 'setup' : !hasToken() ? 'signin' : cache ? 'ready' : 'loading');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const isCategory = scope.kind === 'category';
  const title = isCategory ? `${scope.name} 전체 성과` : `${scope.title} 성과`;
  const scopeKey = isCategory ? `c:${scope.name}` : `e:${scope.templates.map(t => t.key).join(',')}`;
  useEffect(() => { setSelectedId(null); }, [scopeKey]);

  /** BigQuery 오류를 사람 말로 */
  const explain = (e: unknown): string => {
    if (e instanceof BqError) {
      if (e.status === 401) return '로그인이 끝났습니다. 다시 로그인하세요.';
      if (e.status === 403) {
        return `이 구글 계정에 BigQuery 권한이 없습니다. 프로젝트에서 「BigQuery 작업 사용자」와 「BigQuery 데이터 뷰어」 역할을 받아야 합니다. (${e.message})`;
      }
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
      setStatus(e instanceof BqError && e.status === 401 ? 'signin' : (cache ? 'ready' : 'signin'));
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

  const saveConf = (c: BqConfig) => {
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
          {isCategory && ready && <span className="text-meta perf-muted">기간 {periods.length}개</span>}
        </div>
        <span className="perf-spacer" />
        {ready && stamp && <span className="text-meta perf-stamp">{stamp}에 셈</span>}
        {ready && (
          <button onClick={load} disabled={busy} title="BigQuery 에서 다시 셉니다"
            className="btn btn--ghost btn--sm text-button-sm">
            <RefreshCw className={`ico-sm${busy ? ' perf-spin' : ''}`} />{busy ? '세는 중…' : '새로고침'}
          </button>
        )}
        <a href={`${editUrl(DOC_PATH)}`} target="_blank" rel="noopener noreferrer"
          title="templates/README.md 의 「전송·오픈」 표를 GitHub 에서 고칩니다" className="btn btn--secondary btn--sm text-button-sm">
          <Pencil className="ico-sm" />전송·오픈 고치기
        </a>
        {status !== 'setup' && (
          <button onClick={() => setEditing(v => !v)} title="BigQuery 연결 설정" aria-label="BigQuery 연결 설정"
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
                <h2 className="text-card-title">BigQuery 에 연결하세요</h2>
                <p className="text-body perf-muted">
                  성과는 BigQuery 에서 바로 셉니다. 처음 한 번, GCP 에서 만든 OAuth 클라이언트 ID 와
                  프로젝트·데이터셋 이름을 넣어 주세요.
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
                BigQuery 권한이 있는 계정이어야 숫자가 보입니다. 로그인은 이 탭에서 한 시간 동안 유지됩니다.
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
          <p className="perf-loading text-body perf-muted">BigQuery 에서 세는 중…</p>
        )}

        {ready && periods.length === 0 && (
          <div className="perf-panel empty-state">
            <div className="empty-state__icon" aria-hidden><SearchX /></div>
            <div className="empty-state__body">
              <p className="empty-state__title text-body">{scope.kind === 'category' ? scope.name : scope.title} 성과는 세지 않습니다</p>
              <p className="empty-state__description text-body perf-muted">성과는 콜드메일만 셉니다.</p>
            </div>
          </div>
        )}

        {ready && selected && (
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
                    max={Math.max(0, ...selected.variants.map(x => x.sent ?? 0))}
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

            <p className="text-helper perf-helper perf-foot">
              <b>전송·오픈</b>만 저장소 문서(templates/README.md 「전송·오픈」 표)에 직접 적습니다. 커밋하면 1~2분 뒤 반영됩니다.
              기간·시안·캠페인은 시안 목록에서, 유입·신청은 GA4 에서 자동으로 가져옵니다. 전환율은 신청 완료 ÷ 오픈입니다.
            </p>
          </>
        )}
      </div>

    </div>
  );
}
