import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  RefreshCw, Settings, AlertTriangle, BarChart3, ExternalLink, X, SearchX, Plus, Upload, LogIn, Database, Pencil,
} from 'lucide-react';
import { toast } from 'sonner';
import { blobUrl } from '../data/repo';
import type { EmailTemplate } from '../data/defaultTemplates';
import {
  loadConfig, saveConfig, configReady, hasToken, signIn, signOut, datasetLocation, createDataset, BqError,
  type BqConfig,
} from '../data/bigquery';
import {
  loadSends, insertSends, updateSend, deleteSend, createTable, type SendRow, type SendInput,
} from '../data/sends';
import { toPeriods, rate, pct, int, periodLabel, type Period, type Variant } from '../data/performance';
import { VariantCard, Trend, seriesColor } from './PerfCharts';
import { AddSendDialog, EditSendDialog, ImportDialog } from './SendForm';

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
      <div className="perf-row2">
        <label className="perf-field">
          <span className="text-form-label">GA4 데이터셋</span>
          <input className="perf-input text-input-md" value={c.gaDataset} onChange={set('gaDataset')} placeholder="analytics_…" autoComplete="off" />
        </label>
        <label className="perf-field">
          <span className="text-form-label">발송 기록 데이터셋</span>
          <input className="perf-input text-input-md" value={c.sendsDataset} onChange={set('sendsDataset')} autoComplete="off" />
        </label>
      </div>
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
  | 'no-table'     // 발송 기록 테이블이 아직 없다
  | 'ready';

type Dialog = { kind: 'add' } | { kind: 'edit'; row: SendRow } | { kind: 'import' } | null;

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
  const [dialog, setDialog] = useState<Dialog>(null);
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
        return `이 구글 계정에 BigQuery 권한이 없습니다. 프로젝트에서 「BigQuery 작업 사용자」와 「BigQuery 데이터 편집자」 역할을 받아야 합니다. (${e.message})`;
      }
      return e.message;
    }
    return e instanceof Error ? e.message : String(e);
  };

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await loadSends(conf);
      cache = { rows: r, at: Date.now() };
      setRows(r);
      setLoadedAt(cache.at);
      setStatus('ready');
    } catch (e) {
      // 발송 기록 테이블(또는 그 데이터셋)이 없을 때만 「만들기」로 안내한다. GA 쪽이 없으면 설정 오류다.
      const missingSends = e instanceof BqError && e.status === 404
        && (e.message.includes('coldmail_sends') || e.message.includes(`:${conf.sendsDataset}`) || e.message.includes(`${conf.sendsDataset} was not found`));
      if (missingSends) {
        setStatus('no-table');
      } else {
        setStatus(e instanceof BqError && e.status === 401 ? 'signin' : (cache ? 'ready' : 'signin'));
        setError(explain(e));
      }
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

  const makeTable = async () => {
    setBusy(true);
    setError(null);
    try {
      // 발송 기록은 GA 데이터와 같은 위치에 있어야 한 쿼리로 함께 셀 수 있다
      const loc = await datasetLocation(conf, conf.gaDataset);
      if (!loc) throw new Error(`GA4 데이터셋 ${conf.gaDataset} 을 찾지 못했습니다. 설정을 확인하세요.`);
      if (!(await datasetLocation(conf, conf.sendsDataset))) await createDataset(conf, conf.sendsDataset, loc);
      await createTable(conf);
      toast.success('발송 기록 테이블을 만들었습니다');
      await load();
    } catch (e) {
      setError(explain(e));
      setBusy(false);
    }
  };

  /** 쓰고 나서 다시 센다 */
  const write = async (job: () => Promise<void>, done: string) => {
    try {
      await job();
      toast.success(done);
      setDialog(null);
      await load();
    } catch (e) {
      toast.error(explain(e));
    }
  };

  const all = useMemo(() => (rows ? toPeriods(rows) : []), [rows]);
  const periods = useMemo(
    () => all.map(p => inScope(p, scope)).filter((p): p is Period => p !== null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [all, scopeKey],
  );
  const selected = periods.find(p => p.id === selectedId) ?? periods[0];
  const campaigns = useMemo(() => [...new Set((rows ?? []).map(r => r.campaign))].sort(), [rows]);

  // 메일 성과에서 「추가」를 누르면 그 메일의 시안·캠페인을 미리 채운다
  const preset = useMemo(() => {
    if (scope.kind !== 'entry') return undefined;
    const byV = (v: string) => scope.templates.find(t => (t.variant ?? 'A').toUpperCase() === v)?.key;
    return { campaign: scope.templates[0]?.utm?.campaign, templateA: byV('A'), templateB: byV('B') };
  }, [scope]);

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
  const canRecord = isCategory ? scope.name === '콜드메일' : scope.templates[0]?.category === '콜드메일';
  const edit = (v: Variant) => setDialog({ kind: 'edit', row: v.source });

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
        {ready && isCategory && scope.name === '콜드메일' && (
          <button onClick={() => setDialog({ kind: 'import' })} className="btn btn--ghost btn--sm text-button-sm"
            title="예전 구글 시트를 CSV 로 받아 한 번에 옮깁니다">
            <Upload className="ico-sm" />CSV 가져오기
          </button>
        )}
        {ready && canRecord && (
          <button onClick={() => setDialog({ kind: 'add' })} className="btn btn--primary btn--sm text-button-sm">
            <Plus className="ico-sm" />발송 기록
          </button>
        )}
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

        {status === 'no-table' && (
          <div className="perf-panel empty-state">
            <div className="empty-state__icon" aria-hidden><Database /></div>
            <div className="empty-state__body">
              <p className="empty-state__title text-body">발송 기록 테이블이 아직 없습니다</p>
              <p className="empty-state__description text-body perf-muted">
                {conf.projectId}.{conf.sendsDataset}.coldmail_sends 를 GA4 데이터와 같은 위치에 만듭니다.
              </p>
            </div>
            <div className="empty-state__actions">
              <button onClick={makeTable} disabled={busy} className="btn btn--primary btn--md text-button-md">
                {busy ? '만드는 중…' : '테이블 만들기'}
              </button>
            </div>
          </div>
        )}

        {ready && periods.length === 0 && (
          <div className="perf-panel empty-state">
            <div className="empty-state__icon" aria-hidden><SearchX /></div>
            <div className="empty-state__body">
              <p className="empty-state__title text-body">
                {isCategory
                  ? scope.name === '콜드메일' ? '발송 기록이 아직 없습니다' : `${scope.name} 성과는 기록하지 않습니다`
                  : /^\d{2}\.\d{2}\.\d{2}\s*~/.test(scope.title)
                    ? `${scope.title} 기간에 보낸 기록이 아직 없습니다`
                    : '이 메일을 보낸 기록을 찾지 못했습니다'}
              </p>
              <p className="empty-state__description text-body perf-muted">
                {!canRecord
                  ? '발송 기록은 콜드메일만 적습니다.'
                  : isCategory
                    ? '「발송 기록」으로 하나씩 넣거나, 예전 시트를 「CSV 가져오기」로 옮기세요.'
                    : '「발송 기록」을 누르면 이 메일의 시안을 골라 둔 채로 넣을 수 있습니다.'}
              </p>
            </div>
          </div>
        )}

        {ready && selected && (
          <>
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
                    onEdit={edit}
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

            <section className="perf-section">
              <h3 className="text-card-title perf-section__title">{isCategory ? '전체 기간' : '보낸 기간'}</h3>
              <div className="perf-panel perf-table-wrap">
                <table className="perf-table">
                  <thead>
                    <tr className="text-table-header-sm">
                      <th>기간</th><th>캠페인</th><th>시안</th><th>테스트 항목</th><th className="perf-subject-col">제목</th>
                      <th className="num">전송</th><th className="num">오픈</th><th className="num">오픈률</th>
                      <th className="num">유입</th><th className="num">신청 유입</th><th className="num">신청 완료</th><th className="num">전환율</th>
                      <th>템플릿</th><th aria-label="고치기" />
                    </tr>
                  </thead>
                  <tbody>
                    {periods.map(p => p.variants.map((v, i) => (
                      <tr
                        key={v.id}
                        className={`text-table-cell-sm${p === selected ? ' perf-row--on' : ''}${i === 0 ? ' perf-row--first' : ''}`}
                        onClick={() => setSelectedId(p.id)}
                      >
                        {i === 0 && <td rowSpan={p.variants.length} className="perf-cell-period">{periodLabel(p)}</td>}
                        {i === 0 && <td rowSpan={p.variants.length}>{p.campaign || '–'}</td>}
                        <td>
                          <span className="perf-legend__swatch" style={{ background: seriesColor(v.variant) }} />{v.variant}
                        </td>
                        <td>{v.test || '–'}</td>
                        <td className="perf-subject-col" title={v.subject}>{v.subject || '–'}</td>
                        <td className="num">{int(v.sent)}</td>
                        <td className="num">{int(v.opened)}</td>
                        <td className="num">{pct(rate(v.opened, v.sent))}</td>
                        <td className="num">{int(v.visits)}</td>
                        <td className="num">{int(v.formStarts)}</td>
                        <td className="num">{int(v.formEnds)}</td>
                        <td className="num">{pct(rate(v.formEnds, v.opened), 2)}</td>
                        <td onClick={e => e.stopPropagation()}>
                          {v.template
                            ? <button onClick={() => onOpenTemplate(v.template!.key)} className="perf-link" title="미리보기">{v.template.key}</button>
                            : <span className="perf-muted">–</span>}
                        </td>
                        <td onClick={e => e.stopPropagation()}>
                          <button onClick={() => edit(v)} className="icon-on--sm perf-icon-btn" aria-label={`${periodLabel(p)} 시안 ${v.variant} 고치기`} title="고치기">
                            <Pencil />
                          </button>
                        </td>
                      </tr>
                    )))}
                  </tbody>
                </table>
              </div>
              <p className="text-helper perf-helper perf-foot">
                줄을 누르면 위에서 그 기간을 봅니다. 유입·신청은 BigQuery(GA4)에서 셉니다.
                전환율은 신청 완료 ÷ 오픈입니다.
              </p>
            </section>
          </>
        )}
      </div>

      {dialog?.kind === 'add' && (
        <AddSendDialog
          campaigns={campaigns}
          preset={preset}
          onClose={() => setDialog(null)}
          onSubmit={rs => write(() => insertSends(conf, rs), `발송 기록 ${rs.length}줄을 넣었습니다`)}
        />
      )}
      {dialog?.kind === 'edit' && (
        <EditSendDialog
          row={dialog.row}
          campaigns={campaigns}
          onClose={() => setDialog(null)}
          onSubmit={(x: SendInput) => write(() => updateSend(conf, dialog.row.id, x), '고쳤습니다')}
          onDelete={() => write(() => deleteSend(conf, dialog.row.id), '지웠습니다')}
        />
      )}
      {dialog?.kind === 'import' && (
        <ImportDialog
          existing={rows ?? []}
          onClose={() => setDialog(null)}
          onSubmit={rs => write(() => insertSends(conf, rs), `${rs.length}줄을 가져왔습니다`)}
        />
      )}
    </div>
  );
}
