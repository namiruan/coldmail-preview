/**
 * 콜드메일 성과 — 구글 시트(앱스 스크립트 웹 앱)에서 읽어 온다.
 *
 * 시트가 원본이다. 이 화면은 시트를 읽기만 하고, 「지금 갱신」은 시트에 붙은
 * 앱스 스크립트(apps-script/coldmail-tracking.gs)의 BigQuery 갱신을 대신 눌러 준다.
 * 웹 앱 주소와 키는 저장소에 적지 않는다 — 사이트가 공개라서다. 브라우저에만 둔다.
 */
import { DEFAULT_TEMPLATES, type EmailTemplate } from './defaultTemplates';

/** 시트 한 줄. 앱스 스크립트 readRows_() 가 돌려주는 모양 그대로. */
export interface SheetRow {
  row: number;
  start: string | null;   // yyyy-MM-dd
  end: string | null;     // 비어 있으면 아직 보내는 중
  variant: string;        // 'A' | 'B'
  test: string;
  sent: unknown;
  opened: unknown;
  visits: unknown;
  formStarts: unknown;
  formEnds: unknown;
  subject: string;
  content: string;
  checked: boolean;
  campaign: string;
}

export interface ApiResult {
  ok: boolean;
  error?: string;
  updatedAt?: string | null;
  log?: string[] | null;
  rows?: SheetRow[];
}

/** 숫자로 셀 수 있는 값. 시트의 '오류'·빈칸은 null. */
const num = (v: unknown): number | null => {
  if (typeof v === 'number' && isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v))) return Number(v);
  return null;
};

export interface Variant {
  row: number;
  variant: string;
  test: string;
  subject: string;
  content: string;
  campaign: string;
  sent: number | null;
  opened: number | null;
  visits: number | null;
  formStarts: number | null;
  formEnds: number | null;
  /** 시트에서 BigQuery 를 못 센 줄('오류') */
  bqError: boolean;
  checked: boolean;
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

/* ── 설정 ─────────────────────────────────── */

const URL_KEY = 'coldmail:perf-url';
const SECRET_KEY = 'coldmail:perf-key';

export interface Settings { url: string; key: string }

export function loadSettings(): Settings {
  try {
    return {
      url: localStorage.getItem(URL_KEY) ?? '',
      key: localStorage.getItem(SECRET_KEY) ?? '',
    };
  } catch {
    return { url: '', key: '' };
  }
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(URL_KEY, s.url.trim());
    localStorage.setItem(SECRET_KEY, s.key.trim());
  } catch { /* 저장 못 하면 이번 방문에만 쓴다 */ }
}

/* ── 불러오기 ─────────────────────────────── */

export async function fetchSheet(s: Settings, action?: 'update'): Promise<ApiResult> {
  const u = new URL(s.url);
  u.searchParams.set('key', s.key);
  if (action) u.searchParams.set('action', action);
  // 앱스 스크립트 웹 앱은 googleusercontent 로 한 번 넘겨 준다. GET 이어야
  // 사전 요청(preflight) 없이 그대로 따라간다.
  const res = await fetch(u.toString(), { redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export const ERROR_KO: Record<string, string> = {
  unauthorized: '키가 맞지 않습니다. 설정에서 키를 확인하세요.',
  busy: '다른 사람이 갱신하는 중입니다. 잠시 뒤 다시 누르세요.',
};

/* ── 기간으로 묶기 ────────────────────────── */

export function toPeriods(rows: SheetRow[]): Period[] {
  const map = new Map<string, Period>();
  for (const r of rows) {
    if (!r.start) continue;
    const id = `${r.start}~${r.end ?? ''}|${r.campaign}`;
    let p = map.get(id);
    if (!p) {
      p = { id, start: r.start, end: r.end, campaign: r.campaign, variants: [] };
      map.set(id, p);
    }
    const v: Variant = {
      row: r.row,
      variant: r.variant || '-',
      test: r.test,
      subject: r.subject,
      content: r.content,
      campaign: r.campaign,
      sent: num(r.sent),
      opened: num(r.opened),
      visits: num(r.visits),
      formStarts: num(r.formStarts),
      formEnds: num(r.formEnds),
      bqError: [r.visits, r.formStarts, r.formEnds].some(x => x === '오류'),
      checked: r.checked,
    };
    v.template = matchTemplate(v, r.start);
    p.variants.push(v);
  }
  const out = [...map.values()];
  for (const p of out) p.variants.sort((a, b) => a.variant.localeCompare(b.variant));
  // 최근 기간이 위로
  out.sort((a, b) => b.start.localeCompare(a.start) || (b.end ?? '9').localeCompare(a.end ?? '9'));
  return out;
}

/* ── 시안 잇기 ────────────────────────────────
 * 시트에는 어느 파일을 보냈는지 적혀 있지 않다. 두 가지로 찾는다.
 *   1. 시안 문서의 campaign 이 시트의 캠페인과 같고 A/B 가 같은 것
 *   2. 시안 이름이 기간(26.06.23~26.12.31)이고 시작일이 그 안에 드는 것
 * 둘 다 없으면 잇지 않는다 — 엉뚱한 시안을 보여 주는 것보다 낫다.
 */

const COLD = DEFAULT_TEMPLATES.filter(t => t.category === '콜드메일');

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
