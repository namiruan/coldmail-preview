import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  RefreshCw, Settings, AlertTriangle, ChartLine, ExternalLink, Trophy, Eye, X, SearchX,
} from 'lucide-react';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts';
import { toast } from 'sonner';
import { blobUrl } from '../data/repo';
import type { EmailTemplate } from '../data/defaultTemplates';
import {
  fetchSheet, loadSettings, saveSettings, toPeriods, rate, pct, int, periodLabel, ERROR_KO,
  type Period, type Settings as Conf, type Variant, type SheetRow,
} from '../data/performance';

/** A·B 시리즈 색. dataviz 검증기 통과(ΔE 32, B 는 흰 바탕 대비 낮아 표·라벨을 함께 둔다). */
const SERIES = { A: 'var(--color-blue-500)', B: 'var(--color-orange-500)' } as const;
const seriesColor = (v: string) => (v === 'B' ? SERIES.B : SERIES.A);

const SETUP_DOC = 'apps-script/README.md';

/* ══════════════════════════════════════════
   설정 — 웹 앱 주소와 키
══════════════════════════════════════════ */
function SettingsForm({ initial, onSave, onCancel }: {
  initial: Conf; onSave: (s: Conf) => void; onCancel?: () => void;
}) {
  const [url, setUrl] = useState(initial.url);
  const [key, setKey] = useState(initial.key);
  const valid = /^https:\/\/script\.google(usercontent)?\.com\//.test(url.trim()) && key.trim() !== '';
  return (
    <form
      className="perf-settings"
      onSubmit={e => { e.preventDefault(); if (valid) onSave({ url, key }); }}
    >
      <label className="perf-field">
        <span className="text-form-label">앱스 스크립트 웹 앱 주소</span>
        <input
          className="perf-input text-input-md"
          value={url}
          onChange={e => setUrl(e.target.value)}
          placeholder="https://script.google.com/macros/s/…/exec"
          autoComplete="off"
        />
      </label>
      <label className="perf-field">
        <span className="text-form-label">키</span>
        <input
          className="perf-input text-input-md"
          type="password"
          value={key}
          onChange={e => setKey(e.target.value)}
          placeholder="스크립트 속성 API_KEY 값"
          autoComplete="off"
        />
        <span className="text-helper perf-helper">이 브라우저에만 저장됩니다.</span>
      </label>
      <div className="perf-settings__actions">
        <a href={blobUrl(SETUP_DOC)} target="_blank" rel="noopener noreferrer" className="btn btn--ghost btn--sm text-button-sm">
          설정 방법 <ExternalLink className="ico-sm" />
        </a>
        <span className="perf-spacer" />
        {onCancel && (
          <button type="button" onClick={onCancel} className="btn btn--secondary btn--sm text-button-sm">취소</button>
        )}
        <button type="submit" disabled={!valid} className={`btn btn--primary btn--sm text-button-sm${valid ? '' : ' btn--disabled'}`}>
          저장하고 불러오기
        </button>
      </div>
    </form>
  );
}

/* ══════════════════════════════════════════
   A/B 카드 — 선택한 기간
══════════════════════════════════════════ */
type StepKey = 'sent' | 'opened' | 'visits' | 'formStarts' | 'formEnds';
const STEPS: { key: StepKey; label: string }[] = [
  { key: 'sent', label: '전송' },
  { key: 'opened', label: '오픈' },
  { key: 'visits', label: '사이트 유입' },
  { key: 'formStarts', label: '신청 유입' },
  { key: 'formEnds', label: '신청 완료' },
];

function Funnel({ v, max }: { v: Variant; max: number }) {
  return (
    <ol className="perf-funnel">
      {STEPS.map((s, i) => {
        const n = v[s.key];
        const prev = i > 0 ? v[STEPS[i - 1].key] : null;
        const w = n === null || max === 0 ? 0 : Math.max(n / max, n > 0 ? 0.01 : 0);
        return (
          <li key={s.key} className="perf-funnel__step">
            <span className="perf-funnel__label text-meta">{s.label}</span>
            <span className="perf-funnel__track">
              <span className="perf-funnel__bar" style={{ width: `${w * 100}%`, background: seriesColor(v.variant) }} />
            </span>
            <span className="perf-funnel__num text-table-cell-md">{int(n)}</span>
            <span className="perf-funnel__rate text-meta">{i > 0 ? pct(rate(n, prev)) : ''}</span>
          </li>
        );
      })}
    </ol>
  );
}

function VariantCard({ v, others, max, onOpen }: {
  v: Variant; others: Variant[]; max: number; onOpen: (key: string) => void;
}) {
  const open = rate(v.opened, v.sent);
  const conv = rate(v.formEnds, v.opened);
  const best = (f: (x: Variant) => number | null) => {
    const mine = f(v);
    if (mine === null || !others.length) return false;
    return others.every(o => { const x = f(o); return x !== null && mine > x; });
  };
  const winOpen = best(x => rate(x.opened, x.sent));
  const winConv = best(x => rate(x.formEnds, x.opened));

  return (
    <article className="perf-card">
      <header className="perf-card__head">
        <span className="perf-card__chip" style={{ background: seriesColor(v.variant) }} aria-hidden />
        <h3 className="text-card-title">시안 {v.variant}</h3>
        {v.test && <span className="badge badge--neutral badge--md text-badge">{v.test}</span>}
        <span className="perf-spacer" />
        {v.template && (
          <button onClick={() => onOpen(v.template!.key)} className="btn btn--ghost btn--xs text-button-sm" title={`${v.template.path} 미리보기`}>
            <Eye className="ico-sm" />{v.template.key} 보기
          </button>
        )}
      </header>
      {v.subject && <p className="perf-card__subject text-body" title={v.subject}>{v.subject}</p>}

      <div className="perf-kpis">
        <div className="perf-kpi">
          <span className="text-meta perf-kpi__label">오픈률 {winOpen && <Trophy className="ico-badge perf-win" aria-label="더 높음" />}</span>
          <span className="perf-kpi__value">{pct(open)}</span>
        </div>
        <div className="perf-kpi">
          <span className="text-meta perf-kpi__label">전환율 {winConv && <Trophy className="ico-badge perf-win" aria-label="더 높음" />}</span>
          <span className="perf-kpi__value">{pct(conv, 2)}</span>
          <span className="text-helper perf-helper">신청 완료 ÷ 오픈</span>
        </div>
      </div>

      <Funnel v={v} max={max} />

      {v.bqError && (
        <p className="perf-card__warn text-meta"><AlertTriangle className="ico-sm" />시트에 BigQuery 오류로 적혀 있습니다. 「지금 갱신」을 다시 눌러 보세요.</p>
      )}
    </article>
  );
}

/* ══════════════════════════════════════════
   추이 — 기간별 A/B
══════════════════════════════════════════ */
function Trend({ periods, metric, title, digits }: {
  periods: Period[];
  metric: (v: Variant) => number | null;
  title: string;
  digits: number;
}) {
  const data = [...periods].reverse().map(p => {
    const d: Record<string, string | number | null> = { name: p.start.slice(2).replace(/-/g, '.'), full: periodLabel(p) };
    for (const v of p.variants) {
      const r = metric(v);
      d[v.variant] = r === null ? null : +(r * 100).toFixed(digits + 1);
    }
    return d;
  });
  const keys = ['A', 'B'].filter(k => data.some(d => d[k] !== undefined && d[k] !== null));
  if (data.length < 2) return null;

  return (
    <figure className="perf-trend">
      <figcaption className="perf-trend__head">
        <span className="text-card-title">{title}</span>
        <span className="perf-legend">
          {keys.map(k => (
            <span key={k} className="perf-legend__item text-meta">
              <span className="perf-legend__swatch" style={{ background: seriesColor(k) }} />시안 {k}
            </span>
          ))}
        </span>
      </figcaption>
      <div className="perf-trend__plot">
        <ResponsiveContainer width="100%" height={200}>
          <LineChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: -8 }}>
            <CartesianGrid vertical={false} stroke="var(--color-border-faint)" />
            <XAxis dataKey="name" tickLine={false} axisLine={{ stroke: 'var(--color-border-subtle)' }}
              tick={{ fontSize: 12, fill: 'var(--color-text-subtle)' }} />
            <YAxis tickLine={false} axisLine={false} unit="%" width={48}
              tick={{ fontSize: 12, fill: 'var(--color-text-subtle)' }} />
            <Tooltip
              formatter={(val: number, name: string) => [`${val}%`, `시안 ${name}`]}
              labelFormatter={(_, p) => (p?.[0]?.payload?.full as string) ?? ''}
              contentStyle={{ borderRadius: 8, border: '1px solid var(--color-border-subtle)', fontSize: 13 }}
            />
            {keys.map(k => (
              <Line key={k} type="monotone" dataKey={k} stroke={seriesColor(k)} strokeWidth={2}
                dot={{ r: 4, strokeWidth: 2, fill: 'var(--color-surface-base)' }}
                activeDot={{ r: 5 }} connectNulls isAnimationActive={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

/* ══════════════════════════════════════════
   데이터 — 패널을 닫았다 열어도 다시 부르지 않게 모듈에 둔다
══════════════════════════════════════════ */
let cache: { rows: SheetRow[]; updatedAt: string | null } | null = null;

/** 무엇의 성과를 볼지. 목록 항목(시안 묶음) 하나, 또는 분류(콜드메일·발신템플릿) 전체. */
export type PerfScope =
  | { kind: 'entry'; title: string; templates: EmailTemplate[] }
  | { kind: 'category'; name: string };

/**
 * 시트는 콜드메일만 적는다. 그래서 콜드메일 분류는 시트 전체이고(시안을 못 이은 줄도
 * 콜드메일이다), 다른 분류는 시안이 이어진 줄만 본다 — 지금은 없다.
 */
function inScope(p: Period, scope: PerfScope): Period | null {
  if (scope.kind === 'category') {
    if (scope.name === '콜드메일') return p;
    return p.variants.some(v => v.template?.category === scope.name) ? p : null;
  }
  const keys = new Set(scope.templates.map(t => t.key));
  return p.variants.some(v => v.template && keys.has(v.template.key)) ? p : null;
}

/* ══════════════════════════════════════════
   패널
══════════════════════════════════════════ */
export function PerformancePanel({ scope, onOpenTemplate, onClose }: {
  scope: PerfScope;
  /** 시안 미리보기로 가기 */
  onOpenTemplate: (key: string) => void;
  onClose: () => void;
}) {
  const [conf, setConf] = useState<Conf>(loadSettings);
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState<SheetRow[] | null>(cache?.rows ?? null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(cache?.updatedAt ?? null);
  const [loading, setLoading] = useState<'load' | 'update' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<string[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const ready = conf.url !== '' && conf.key !== '';
  const isCategory = scope.kind === 'category';
  const title = isCategory ? `${scope.name} 전체 성과` : `${scope.title} 성과`;

  // 보는 대상이 바뀌면 고른 기간을 처음(가장 최근)으로
  const scopeKey = isCategory ? `c:${scope.name}` : `e:${scope.templates.map(t => t.key).join(',')}`;
  useEffect(() => { setSelectedId(null); }, [scopeKey]);

  const run = useCallback(async (action?: 'update') => {
    if (!ready) return;
    setLoading(action ?? 'load');
    setError(null);
    try {
      const res = await fetchSheet(conf, action);
      if (!res.ok) throw new Error(ERROR_KO[res.error ?? ''] ?? res.error ?? '알 수 없는 오류');
      cache = { rows: res.rows ?? [], updatedAt: res.updatedAt ?? null };
      setRows(cache.rows);
      setUpdatedAt(cache.updatedAt);
      if (action === 'update') {
        setLog(res.log ?? []);
        toast.success('BigQuery 숫자를 다시 셌습니다');
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg === 'Failed to fetch'
        ? '웹 앱에 닿지 못했습니다. 주소가 맞는지, 배포 액세스가 「모든 사용자」인지 확인하세요.'
        : msg);
    } finally {
      setLoading(null);
    }
  }, [conf, ready]);

  // 처음 한 번만 부른다. 그 뒤로는 「지금 갱신」이나 새로고침으로.
  useEffect(() => { if (!cache) run(); }, [run]);

  const all = useMemo(() => (rows ? toPeriods(rows) : []), [rows]);
  const periods = useMemo(
    () => all.map(p => inScope(p, scope)).filter((p): p is Period => p !== null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [all, scopeKey],
  );
  const selected = periods.find(p => p.id === selectedId) ?? periods[0];

  const saveConf = (s: Conf) => {
    saveSettings(s);
    cache = null;
    setConf(loadSettings());
    setEditing(false);
  };

  const stamp = updatedAt
    ? new Date(updatedAt).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : null;

  return (
    <div className="perf">
      <header className="perf-bar">
        <div className="perf-bar__title">
          <ChartLine className="ico-md perf-bar__icon" />
          <h2 className="text-card-title">{title}</h2>
          {isCategory && <span className="text-meta perf-muted">기간 {periods.length}개</span>}
        </div>
        <span className="perf-spacer" />
        {ready && stamp && <span className="text-meta perf-stamp">BigQuery 갱신 {stamp}</span>}
        {ready && (
          <button
            onClick={() => run('update')}
            disabled={loading !== null}
            title="시트 N열에 체크된 줄을 BigQuery 로 다시 셉니다. 1~2분 걸릴 수 있습니다."
            className={`btn btn--primary btn--sm text-button-sm${loading === 'update' ? ' btn--loading' : ''}`}
          >
            <RefreshCw className={`ico-sm${loading === 'update' ? ' perf-spin' : ''}`} />
            {loading === 'update' ? '세는 중…' : '지금 갱신'}
          </button>
        )}
        {ready && (
          <button
            onClick={() => setEditing(v => !v)}
            title="웹 앱 주소·키 설정"
            aria-label="웹 앱 주소·키 설정"
            className="icon-on--md perf-icon-btn"
          >
            <Settings />
          </button>
        )}
        <button onClick={onClose} title="미리보기로 돌아가기" aria-label="성과 닫기" className="icon-on--md perf-icon-btn">
          <X />
        </button>
      </header>

      <div className="perf-body">
        {(!ready || editing) && (
          <section className="perf-panel perf-setup">
            {!ready && (
              <div className="perf-setup__intro">
                <div className="empty-state__icon" aria-hidden><ChartLine /></div>
                <h2 className="text-card-title">콜드메일 성과 시트를 연결하세요</h2>
                <p className="text-body perf-muted">
                  성과 숫자는 지금처럼 구글 시트와 앱스 스크립트가 셉니다. 시트의 앱스 스크립트를
                  웹 앱으로 배포한 뒤, 그 주소와 키를 넣으면 이 화면이 시트를 읽어 옵니다.
                </p>
              </div>
            )}
            <SettingsForm initial={conf} onSave={saveConf} onCancel={ready ? () => setEditing(false) : undefined} />
          </section>
        )}

        {ready && error && (
          <div className="banner banner--error" role="alert">
            <span className="banner__icon icon--md"><AlertTriangle /></span>
            <div className="banner__body"><p className="banner__message text-body">{error}</p></div>
          </div>
        )}

        {log && (
          <div className="banner banner--success" role="status">
            <span className="banner__icon icon--md"><RefreshCw /></span>
            <div className="banner__body">
              <p className="banner__title text-body">갱신 결과</p>
              {log.length
                ? <ul className="perf-log text-meta">{log.map((l, i) => <li key={i}>{l}</li>)}</ul>
                : <p className="banner__message text-body">시트 N열(불러오기)에 체크된 줄이 없습니다.</p>}
            </div>
            <button className="perf-icon-btn icon-on--md" onClick={() => setLog(null)} aria-label="닫기"><X /></button>
          </div>
        )}

        {ready && rows === null && loading === 'load' && (
          <p className="perf-loading text-body perf-muted">시트를 불러오는 중…</p>
        )}

        {ready && rows !== null && periods.length === 0 && (
          <div className="perf-panel empty-state">
            <div className="empty-state__icon" aria-hidden><SearchX /></div>
            <div className="empty-state__body">
              <p className="empty-state__title text-body">
                {isCategory
                  ? `${scope.name} 성과가 시트에 없습니다`
                  : /^\d{2}\.\d{2}\.\d{2}\s*~/.test(scope.title)
                    ? `시트에 ${scope.title} 기간에 보낸 줄이 아직 없습니다`
                    : '시트에서 이 메일을 보낸 기간을 찾지 못했습니다'}
              </p>
              <p className="empty-state__description text-body perf-muted">
                {isCategory || scope.templates[0]?.category !== '콜드메일'
                  ? '성과 시트는 콜드메일만 기록합니다.'
                  : '시안 이름이 기간(26.06.23~26.12.31)이거나 문서의 campaign 이 시트 O열과 같아야 이어집니다.'}
              </p>
            </div>
          </div>
        )}

        {selected && (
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
                    key={v.row}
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

            <section className="perf-section">
              <h3 className="text-card-title perf-section__title">{isCategory ? '전체 기간' : '보낸 기간'}</h3>
              <div className="perf-panel perf-table-wrap">
                <table className="perf-table">
                  <thead>
                    <tr className="text-table-header-sm">
                      <th>기간</th><th>캠페인</th><th>시안</th><th>테스트 항목</th><th className="perf-subject-col">제목</th>
                      <th className="num">전송</th><th className="num">오픈</th><th className="num">오픈률</th>
                      <th className="num">유입</th><th className="num">신청 유입</th><th className="num">신청 완료</th><th className="num">전환율</th>
                      <th>템플릿</th>
                    </tr>
                  </thead>
                  <tbody>
                    {periods.map(p => p.variants.map((v, i) => (
                      <tr
                        key={v.row}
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
                        <td className="num">{v.bqError ? '오류' : int(v.visits)}</td>
                        <td className="num">{v.bqError ? '오류' : int(v.formStarts)}</td>
                        <td className="num">{v.bqError ? '오류' : int(v.formEnds)}</td>
                        <td className="num">{pct(rate(v.formEnds, v.opened), 2)}</td>
                        <td onClick={e => e.stopPropagation()}>
                          {v.template
                            ? <button onClick={() => onOpenTemplate(v.template!.key)} className="perf-link" title="미리보기">{v.template.key}</button>
                            : <span className="perf-muted">–</span>}
                        </td>
                      </tr>
                    )))}
                  </tbody>
                </table>
              </div>
              <p className="text-helper perf-helper perf-foot">
                줄을 누르면 위에서 그 기간을 봅니다. 전환율은 신청 완료 ÷ 오픈입니다(시트 K열과 같음).
              </p>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
