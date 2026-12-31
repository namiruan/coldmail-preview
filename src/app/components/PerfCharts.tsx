import {
  Trophy, Eye, Pencil, AlertTriangle,
} from 'lucide-react';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts';
import { rate, pct, int, periodLabel, type Period, type Variant } from '../data/performance';

/** A·B 시리즈 색. dataviz 검증기 통과(ΔE 32, B 는 흰 바탕 대비 낮아 표·라벨을 함께 둔다). */
const SERIES = { A: 'var(--color-blue-500)', B: 'var(--color-orange-500)' } as const;
export const seriesColor = (v: string) => (v === 'B' ? SERIES.B : SERIES.A);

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

export function Funnel({ v, max }: { v: Variant; max: number }) {
  return (
    <ol className="perf-funnel">
      {STEPS.map((s, i) => {
        const n = v[s.key];
        const prev = i > 0 ? v[STEPS[i - 1].key] : null;
        const w = n === null || max === 0 ? 0 : Math.max(n / max, n > 0 ? 0.01 : 0);
        return (
          <li key={s.key} className="perf-funnel__item">
            <div className="perf-funnel__step">
              <span className="perf-funnel__label text-meta">{s.label}</span>
              <span className="perf-funnel__track">
                <span className="perf-funnel__bar" style={{ width: `${w * 100}%`, background: seriesColor(v.variant) }} />
              </span>
              <span className="perf-funnel__num text-table-cell-md">{int(n)}</span>
              <span className="perf-funnel__rate text-meta">{i > 0 ? pct(rate(n, prev)) : ''}</span>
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
   버튼별 유입 — 사이트 유입 아래, 캠페인 × 방문 페이지
══════════════════════════════════════════ */
const OTHER_HINT: Record<string, string> = {
  '(not set)': '시작 페이지가 기록되지 않은 세션입니다. 페이지를 보기 전에 세션이 시작된 경우 등입니다.',
};

function Buttons({ v }: { v: Variant }) {
  const buttons = v.buttons.filter(b => b.matched);
  const others = v.buttons.filter(b => !b.matched);
  const row = (b: Variant['buttons'][number], muted: boolean) => (
    <li key={`${b.campaign}|${b.path}|${b.label}`} className={`perf-funnel__sub${muted ? ' perf-funnel__sub--muted' : ''}`}
      title={OTHER_HINT[b.path] ?? `${b.path || '(not set)'} · utm_campaign=${b.campaign || '없음'}`}>
      <span className="perf-funnel__sublabel text-meta">{b.label}</span>
      {b.visits === null
        ? <span className="perf-funnel__na text-meta">측정 안 됨</span>
        : <>
            <span className="perf-funnel__num text-table-cell-md">{int(b.visits)}</span>
            <span className="perf-funnel__rate text-meta">{pct(rate(b.visits, v.visits))}</span>
          </>}
    </li>
  );
  return (
    <ul className="perf-funnel__subs" aria-label={`시안 ${v.variant} 버튼별 사이트 유입`}>
      {buttons.map(b => row(b, false))}
      {others.length > 0 && (
        <>
          <li className="perf-funnel__subhead text-helper">버튼과 맞지 않는 시작 페이지</li>
          {others.map(b => row(b, true))}
        </>
      )}
    </ul>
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

