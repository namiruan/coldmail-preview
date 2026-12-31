/**
 * 콜드메일 성과 — GA4 에서 센 시안별 숫자(sends.ts)를 기간별 A/B 묶음으로 정리하고,
 * 각 줄을 보낸 시안 파일과 잇는다.
 */
import { DEFAULT_TEMPLATES, type EmailTemplate } from './defaultTemplates';
import { UTM_SOURCES, type ButtonStat, type MailButton, type SendRow, type TemplateSpec } from './sends';

export interface Variant {
  id: string;
  /** 고칠 때 폼에 그대로 채우는 원래 줄 */
  source: SendRow;
  variant: string;
  test: string;
  subject: string;
  campaign: string;
  sent: number | null;
  opened: number | null;
  visits: number | null;
  formStarts: number | null;
  formEnds: number | null;
  /** 버튼별 유입 */
  buttons: ButtonStat[];
  /** GA4 가 작은 숫자를 가렸을 수 있다 */
  thresholded: boolean;
  template?: EmailTemplate;
}

/** 같은 기간·캠페인에 보낸 A/B 한 묶음 */
export interface Period {
  id: string;
  start: string;
  end: string | null;
  campaign: string;
  variants: Variant[];   // A, B 순
}

export const rate = (a: number | null, b: number | null): number | null =>
  a === null || b === null || b === 0 ? null : a / b;

export const pct = (r: number | null, digits = 1): string =>
  r === null ? '–' : `${(r * 100).toFixed(digits)}%`;

export const int = (n: number | null): string =>
  n === null ? '–' : n.toLocaleString('ko-KR');

/* ── 기간으로 묶기 ────────────────────────── */

export function toPeriods(rows: SendRow[]): Period[] {
  const map = new Map<string, Period>();
  for (const r of rows) {
    const id = `${r.start}~${r.end ?? ''}|${r.campaign}`;
    let p = map.get(id);
    if (!p) {
      p = { id, start: r.start, end: r.end, campaign: r.campaign, variants: [] };
      map.set(id, p);
    }
    const v: Variant = {
      id: r.id,
      source: r,
      variant: r.variant || '-',
      test: r.test,
      subject: r.subject,
      campaign: r.campaign,
      sent: r.sent,
      opened: r.opened,
      visits: r.visits,
      formStarts: r.formStarts,
      formEnds: r.formEnds,
      buttons: r.buttons,
      thresholded: r.thresholded,
    };
    v.template = (r.templateKey && DEFAULT_TEMPLATES.find(t => t.key === r.templateKey)) || matchTemplate(v, r.start);
    p.variants.push(v);
  }
  const out = [...map.values()];
  for (const p of out) p.variants.sort((a, b) => a.variant.localeCompare(b.variant));
  // 최근 기간이 위로
  out.sort((a, b) => b.start.localeCompare(a.start) || (b.end ?? '9').localeCompare(a.end ?? '9'));
  return out;
}

/* ── 시안 잇기 ────────────────────────────────
 * 발송 기록에 시안(template_key)을 적었으면 그것을 쓴다. 비었으면 두 가지로 찾는다.
 *   1. 시안 문서의 campaign 이 발송 기록의 캠페인과 같고 A/B 가 같은 것
 *   2. 시안 이름이 기간(26.06.23~26.12.31)이고 시작일이 그 안에 드는 것
 * 둘 다 없으면 잇지 않는다 — 엉뚱한 시안을 보여 주는 것보다 낫다.
 */

/** GA4 로 성과를 셀 수 있는 메일 — 콜드메일만 UTM 링크로 사이트 유입을 잴 수 있다 */
export const hasPerformance = (t: { category?: string }) => t.category === '콜드메일';

const COLD = DEFAULT_TEMPLATES.filter(hasPerformance);

/** "26.06.23~26.12.31" / "26.06.23~" → ['2026-06-23', '2026-12-31' | null] */
function periodOf(label: string): [string, string | null] | null {
  const m = label.match(/^(\d{2})\.(\d{2})\.(\d{2})\s*~\s*(?:(\d{2})\.(\d{2})\.(\d{2}))?$/);
  if (!m) return null;
  const from = `20${m[1]}-${m[2]}-${m[3]}`;
  const to = m[4] ? `20${m[4]}-${m[5]}-${m[6]}` : null;
  return [from, to];
}

function sameVariant(t: EmailTemplate, v: string) {
  return (t.variant ?? '').toUpperCase() === v.toUpperCase();
}

function matchTemplate(v: Variant, start: string): EmailTemplate | undefined {
  const byCampaign = COLD.find(t => t.utm?.campaign && t.utm.campaign === v.campaign && sameVariant(t, v.variant));
  if (byCampaign) return byCampaign;
  return COLD.find(t => {
    const p = periodOf(t.label);
    if (!p || !sameVariant(t, v.variant)) return false;
    return start >= p[0] && (p[1] === null || start <= p[1]);
  });
}

/** 기간 표기 — 2026-06-23 ~ 2026-12-31 → 26.06.23 ~ 12.31 */
export function periodLabel(p: { start: string; end: string | null }): string {
  const s = p.start.slice(2).replace(/-/g, '.');
  if (!p.end) return `${s} ~ 진행 중`;
  const e = p.end.slice(0, 4) === p.start.slice(0, 4)
    ? p.end.slice(5).replace('-', '.')
    : p.end.slice(2).replace(/-/g, '.');
  return `${s} ~ ${e}`;
}

/* ── 시안에서 셀 조건 만들기 ──────────────────
 * 기간 = 시안 이름(26.06.23~26.12.31). 이름에 기간이 없는 시안(단일홍보 등)은 최근 1년.
 * utm_source·utm_campaign = 메일 안 링크에 적힌 값 전부(시안 문서 값도 더한다).
 * utm_content = 시안 문서 값, 없으면 A/B 에 따라 mail-a / mail-b.
 */
const decodeAmp = (s: string) => s.replace(/&amp;/g, '&');
function linkValues(html: string, name: string): string[] {
  const re = new RegExp(`[?&]${name}=([^&"'\\s#]+)`, 'g');
  return [...new Set([...decodeAmp(html).matchAll(re)].map(m => decodeURIComponent(m[1])))];
}
/** 메일 안 웹 링크를 버튼으로 — 이름은 링크 글자, 없으면 이미지의 alt */
function buttonsOf(html: string): MailButton[] {
  const out: MailButton[] = [];
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = decodeAmp(m[1].match(/href\s*=\s*"([^"]*)"/i)?.[1] ?? '');
    if (!/^https?:/i.test(href)) continue;
    let url: URL;
    try { url = new URL(href); } catch { continue; }
    const alt = m[2].match(/alt\s*=\s*"([^"]*)"/i)?.[1] ?? '';
    const plain = (x: string) => x.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
    // 버튼 안에 덧붙인 작은 글(<div>사업 기간 …</div>)은 빼고 버튼 글자만 쓴다
    const text = plain(m[2].replace(/<div\b[\s\S]*?<\/div>/gi, ' ')) || plain(m[2]);
    out.push({
      label: (text || alt || url.pathname).replace(/\s*[→›>]+$/, '') + (/\.pdf$/i.test(url.pathname) ? ' (PDF)' : ''),
      campaign: url.searchParams.get('utm_campaign') ?? '',
      path: url.pathname || '/',
      host: url.hostname.toLowerCase(),
    });
  }
  return out;
}

const yearAgo = () => {
  const d = new Date(Date.now() - 365 * 864e5);
  return d.toISOString().slice(0, 10);
};

export function specOf(t: EmailTemplate): TemplateSpec {
  const p = periodOf(t.label);
  const v = (t.variant ?? '').toUpperCase();
  const add = (xs: string[], x?: string) => (x && x !== '-' && !xs.includes(x) ? [...xs, x] : xs);
  const title = t.html.match(/<title>([\s\S]*?)<\/title>/i)?.[1].trim() ?? '';
  return {
    key: t.key,
    variant: v || '-',
    start: p ? p[0] : yearAgo(),
    end: p ? p[1] : null,
    content: t.utm?.content && t.utm.content !== '-' ? t.utm.content : v ? `mail-${v.toLowerCase()}` : null,
    // 예전 앱스 스크립트처럼 coldmail·kbz_mail 은 늘 함께 센다 — 보낸 때의 링크가 지금 파일과 다를 수 있다
    sources: [...UTM_SOURCES, ...linkValues(t.html, 'utm_source'), t.utm?.source ?? ''].filter((x, i, a) => x && x !== '-' && a.indexOf(x) === i),
    campaigns: add(linkValues(t.html, 'utm_campaign'), t.utm?.campaign),
    subject: title,
    buttons: buttonsOf(t.html),
  };
}

/** 성과를 세는 시안 — 콜드메일 전부 */
export const COLD_SPECS = (): TemplateSpec[] => COLD.map(specOf);
