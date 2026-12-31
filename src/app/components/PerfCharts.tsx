import {
  Eye, Pencil, AlertTriangle, ChevronRight,
} from 'lucide-react';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts';
import { rate, pct, int, periodLabel, type Period, type Variant } from '../data/performance';

/** 트로피 — 면(채운) 모양. 잔·받침은 채우고 손잡이만 선으로 */
function TrophyFill({ className, ...rest }: { className?: string; 'aria-label'?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} role="img" {...rest}>
      <path fill="currentColor" d="M6.5 2.5h11v6.5a5.5 5.5 0 0 1-11 0z" />
      <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
        d="M6.5 4.5H5a2 2 0 0 0-2 2v.5a4 4 0 0 0 4 4M17.5 4.5H19a2 2 0 0 1 2 2v.5a4 4 0 0 1-4 4" />
      <path fill="currentColor" d="M10.75 14h2.5v3.5h-2.5z" />
      <path fill="currentColor" d="M7.5 19.5a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2v2h-9z" />
    </svg>
  );
}

/**
 * A·B 는 회색 두 단계로만 가른다(A 진하게, B 연하게) — 색은 「이긴 쪽」에만 쓴다.
 * 트로피가 붙은 막대와 트로피만 브랜드색. 추이 선은 B 를 점선으로 겹쳐 가른다.
 */
const SERIES = { A: 'var(--color-gray-700)', B: 'var(--color-gray-400)' } as const;
export const seriesColor = (v: string) => (v === 'B' ? SERIES.B : SERIES.A);
const WIN = 'var(--color-blue-500)';
/** 이긴 값이면 브랜드색, 아니면 시안의 회색 */
const barColor = (variant: string, won: boolean) => (won ? WIN : seriesColor(variant));

/* ══════════════════════════════════════════
   A/B 카드 — 선택한 기간
══════════════════════════════════════════ */
// 전송·오픈은 위 오픈률 칸(전송 N 중 M)이 말하므로 퍼널은 사이트 유입부터
type StepKey = 'visits' | 'formStarts' | 'formEnds';
const STEPS: { key: StepKey; label: string }[] = [
  { key: 'visits', label: '사이트 유입' },
  { key: 'formStarts', label: '신청 유입' },
  { key: 'formEnds', label: '신청 완료' },
];

export function Funnel({ v, max }: { v: Variant; max: number }) {
  return (
    <ol className="perf-funnel">
      {STEPS.map((s, i) => {
        const n = v[s.key];
        // 사이트 유입의 비율은 오픈한 사람 가운데 몫
        const prev = i > 0 ? v[STEPS[i - 1].key] : v.opened;
        const w = n === null || max === 0 ? 0 : Math.max(n / max, n > 0 ? 0.01 : 0);
        return (
          <li key={s.key} className="perf-funnel__item">
            <div className="perf-funnel__step">
              <span className="perf-funnel__label text-meta">{s.label}</span>
              <span className="perf-funnel__track">
                <span className="perf-funnel__bar" style={{ width: `${w * 100}%`, background: seriesColor(v.variant) }} />
              </span>
              <span className="perf-funnel__num text-table-cell-md">{int(n)}</span>
              <span className="perf-funnel__rate text-meta">{pct(rate(n, prev))}</span>
            </div>
            {s.key === 'visits' && v.buttons.length > 0 && <Buttons v={v} />}
          </li>
        );
      })}
    </ol>
  );
}

export function VariantCard({ v, others, max, onOpen, onEdit }: {
  v: Variant; others: Variant[]; max: number;
  onOpen: (key: string) => void;
  onEdit?: (v: Variant) => void;
}) {
  const open = rate(v.opened, v.sent);
  const conv = rate(v.formEnds, v.opened);
  const best = (f: (x: Variant) => number | null) => {
    const mine = f(v);
    if (mine === null || !others.length) return false;
    return others.every(o => { const x = f(o); return x !== null && mine > x; });
  };
  const winOpen = best(x => rate(x.opened, x.sent));
  const maxConv = Math.max(0, ...[v, ...others].map(x => rate(x.formEnds, x.opened) ?? 0));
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
        {onEdit && (
          <button onClick={() => onEdit(v)} className="icon-on--md perf-icon-btn" title="발송 기록 고치기" aria-label={`시안 ${v.variant} 발송 기록 고치기`}>
            <Pencil />
          </button>
        )}
      </header>
      {v.subject && <p className="perf-card__subject text-body" title={v.subject}>{v.subject}</p>}

      <div className="perf-kpis">
        <div className="perf-kpi">
          <span className="text-meta perf-kpi__label">오픈률 {winOpen && <TrophyFill className="ico-badge perf-win" aria-label="더 높음" />}</span>
          <span className="perf-kpi__value">{pct(open)}</span>
          {/* 미터 — 꽉 찬 길이가 전송 전체, 채운 길이가 오픈 */}
          <Meter ratio={open} color={barColor(v.variant, winOpen)} label={`전송 대비 오픈 ${pct(open)}`} />
          {open !== null && <span className="text-helper perf-helper">전송 {int(v.sent)} 중 {int(v.opened)}</span>}
        </div>
        <div className="perf-kpi">
          <span className="text-meta perf-kpi__label">전환율 {winConv && <TrophyFill className="ico-badge perf-win" aria-label="더 높음" />}</span>
          <span className="perf-kpi__value">{pct(conv, 2)}</span>
          {/* 1% 안팎이라 오픈 전체 대비로는 보이지 않는다 — 같은 기간 A·B 가운데 높은 쪽을 꽉 찬 길이로 */}
          <Meter ratio={conv === null || !maxConv ? null : conv / maxConv} color={barColor(v.variant, winConv)}
            label={`전환율 ${pct(conv, 2)}`} />
          {conv !== null && <span className="text-helper perf-helper">오픈 {int(v.opened)} 중 {int(v.formEnds)}</span>}
        </div>
      </div>

      <Funnel v={v} max={max} />

      {v.thresholded && (
        <p className="perf-card__warn text-helper">
          <AlertTriangle className="ico-sm" aria-hidden />
          GA4 가 작은 숫자를 가렸을 수 있습니다(데이터 기준점).
        </p>
      )}

    </article>
  );
}

/* ══════════════════════════════════════════
   미터 — 비율 하나를 전체 길이에 견준다
══════════════════════════════════════════ */

function Meter({ ratio, color, label, size = 'md' }: {
  ratio: number | null; color: string; label: string; size?: 'sm' | 'md';
}) {
  if (ratio === null) return null;
  const w = Math.min(Math.max(ratio, 0), 1);
  return (
    <span className={`perf-meter perf-meter--${size}`} role="img" aria-label={label} title={label}>
      <span className="perf-meter__fill" style={{ width: `${w * 100}%`, minWidth: w > 0 ? 3 : 0, background: color }} />
    </span>
  );
}

/* ══════════════════════════════════════════
   버튼별 유입 — 사이트 유입 아래, 캠페인 × 도착 페이지
══════════════════════════════════════════ */

function Buttons({ v }: { v: Variant }) {
  return (
    <ul className="perf-funnel__subs" aria-label={`시안 ${v.variant} 버튼별 사이트 유입`}>
      {v.buttons.map(b => (
        <li key={`${b.campaign}|${b.path}|${b.label}`} className="perf-funnel__sub"
          title={`${b.path} · utm_campaign=${b.campaign || '없음'}`}>
          <span className="perf-funnel__sublabel text-meta">{b.label}</span>
          {b.visits === null
            ? <span className="perf-funnel__na text-meta">측정 안 됨</span>
            : <>
                <span className="perf-funnel__num text-table-cell-md">{int(b.visits)}</span>
                <span className="perf-funnel__rate text-meta">{pct(rate(b.visits, v.visits))}</span>
              </>}
        </li>
      ))}
    </ul>
  );
}

/* ══════════════════════════════════════════
   메일 비교 — 분류·소분류. 기간마다 카드 하나, 오래된 기간부터
══════════════════════════════════════════ */
export function CompareCards({ periods, showGroup, onOpen }: {
  /** 오래된 기간부터 놓는다 */
  periods: Period[];
  /** 분류 전체에서는 소분류(안면인식서비스·퇴직공제 …)도 보여 준다 */
  showGroup?: boolean;
  /** 시안을 누르면 — 그 메일의 상세 성과로 */
  onOpen: (key: string) => void;
}) {
  const all = periods.flatMap(p => p.variants);
  const openRate = (v: Variant) => rate(v.opened, v.sent);
  const convRate = (v: Variant) => rate(v.formEnds, v.opened);
  const nums = (f: (v: Variant) => number | null) => all.map(f).filter((x): x is number => x !== null);
  // 가장 높은 오픈률·전환율에 트로피 — 견줄 메일이 둘 이상일 때만
  const best = (f: (v: Variant) => number | null) => { const xs = nums(f); return xs.length > 1 ? Math.max(...xs) : null; };
  const bestOpen = best(openRate);
  const bestConv = best(convRate);
  // 전환율 막대는 가장 높은 메일을 꽉 찬 길이로 — 1% 안팎이라 전체 대비로는 보이지 않는다
  const maxConv = Math.max(0, ...nums(convRate));

  // 합계 — 전송·오픈이 적힌 메일만(비율의 분자·분모가 같은 메일에서 오게)
  const counted = all.filter(v => v.sent !== null && v.opened !== null);
  const tot = counted.reduce((a, v) => ({
    sent: a.sent + (v.sent ?? 0), opened: a.opened + (v.opened ?? 0), formEnds: a.formEnds + (v.formEnds ?? 0),
  }), { sent: 0, opened: 0, formEnds: 0 });
  const win = (on: boolean) => on && <TrophyFill className="ico-badge perf-win" aria-label="가장 높음" />;

  return (
    <div className="perf-cmp">
      {counted.length > 0 && (
        <div className="perf-kpis perf-kpis--4" aria-label="합계">
          <div className="perf-kpi"><span className="text-meta perf-kpi__label">전송 합계</span><span className="perf-kpi__value">{int(tot.sent)}</span></div>
          <div className="perf-kpi"><span className="text-meta perf-kpi__label">오픈 합계</span><span className="perf-kpi__value">{int(tot.opened)}</span></div>
          <div className="perf-kpi">
            <span className="text-meta perf-kpi__label">전체 오픈률</span>
            <span className="perf-kpi__value">{pct(rate(tot.opened, tot.sent))}</span>
            <Meter ratio={rate(tot.opened, tot.sent)} color="var(--color-gray-500)" label={`전체 오픈률 ${pct(rate(tot.opened, tot.sent))}`} />
          </div>
          <div className="perf-kpi">
            <span className="text-meta perf-kpi__label">전체 전환율</span>
            <span className="perf-kpi__value">{pct(rate(tot.formEnds, tot.opened), 2)}</span>
          </div>
        </div>
      )}

      <div className="perf-cmp__list">
        {periods.map(p => (
          <article key={p.id} className="perf-cmp__card">
            <header className="perf-cmp__head">
              <h3 className="text-card-title perf-cmp__period">{periodLabel(p)}</h3>
              {showGroup && p.variants[0]?.template?.group && (
                <span className="badge badge--neutral badge--md text-badge">{p.variants[0].template.group}</span>
              )}
              {!p.end && <span className="badge badge--success badge--md text-badge">발송 중</span>}
            </header>
            {p.variants.map(v => {
              const o = openRate(v);
              const c = convRate(v);
              return (
                <button key={v.id} type="button" className="perf-cmp__row"
                  onClick={() => v.template && onOpen(v.template.key)}
                  title={v.template ? `${v.template.key} 상세 성과 보기` : undefined}>
                  <span className="perf-cmp__title">
                    <span className="perf-cmp__variant" aria-label={`시안 ${v.variant}`}>
                      <span className="perf-card__chip" style={{ background: seriesColor(v.variant) }} aria-hidden />
                      {v.variant}
                    </span>
                    <span className="perf-cmp__subject text-body">{v.subject || '–'}</span>
                  </span>
                  <ChevronRight className="ico-sm perf-cmp__go" aria-hidden />
                  <span className="perf-cmp__stats">
                    <span className="perf-cmp__stat">
                      <span className="text-meta perf-kpi__label">전송</span>
                      <span className="perf-cmp__num">{int(v.sent)}</span>
                    </span>
                    <span className="perf-cmp__stat">
                      <span className="text-meta perf-kpi__label">오픈</span>
                      <span className="perf-cmp__num">{int(v.opened)}</span>
                    </span>
                    <span className="perf-cmp__stat">
                      <span className="text-meta perf-kpi__label">오픈률 {win(o !== null && o === bestOpen)}</span>
                      <span className="perf-cmp__num">{pct(o)}</span>
                      <Meter size="sm" ratio={o} color={barColor(v.variant, o !== null && o === bestOpen)} label={`전송 대비 오픈 ${pct(o)}`} />
                    </span>
                    <span className="perf-cmp__stat">
                      <span className="text-meta perf-kpi__label">전환율 {win(c !== null && c === bestConv)}</span>
                      <span className="perf-cmp__num">{pct(c, 2)}</span>
                      <Meter size="sm" ratio={c === null || !maxConv ? null : c / maxConv} color={barColor(v.variant, c !== null && c === bestConv)}
                        label={`전환율 ${pct(c, 2)}`} />
                    </span>
                  </span>
                </button>
              );
            })}
          </article>
        ))}
      </div>
      <p className="text-helper perf-helper">
        오픈률 막대는 전송 전체를 꽉 찬 길이로, 전환율 막대는 가장 높은 메일을 꽉 찬 길이로 둡니다. 시안을 누르면 상세 성과로 갑니다.
      </p>
    </div>
  );
}

/* ══════════════════════════════════════════
   추이 — 기간별 A/B
══════════════════════════════════════════ */
export function Trend({ periods, metric, title, digits }: {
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
              <span className={`perf-legend__swatch${k === 'B' ? ' perf-legend__swatch--dash' : ''}`} style={k === 'B' ? undefined : { background: seriesColor(k) }} />시안 {k}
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
                strokeDasharray={k === 'B' ? '6 4' : undefined}
                dot={{ r: 4, strokeWidth: 2, fill: 'var(--color-surface-base)' }}
                activeDot={{ r: 5 }} connectNulls isAnimationActive={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

