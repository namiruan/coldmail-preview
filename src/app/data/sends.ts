/**
 * 콜드메일 성과 — 시안마다 GA4 에서 유입·신청을 세고, 손으로 적은 전송·오픈을 붙인다.
 * 전송·오픈은 발송 도구에서 자동으로 가져올 수 없어 templates/README.md 에 적는다(sendCounts.ts).
 * GA4 에는 읽기만 한다.
 *
 * 세는 방식 — GA4 Data API(runReport), 측정항목은 모두 「총 사용자」(totalUsers).
 *   사이트 유입 = 기간 안 session_start 중 세션 수동 UTM(소스·매체·캠페인·광고 콘텐츠)이 맞는 사람
 *   신청 유입   = 같은 UTM 세션에서 consult/demo_form_start 를 낸 사람
 *   신청 완료   = 같은 UTM 세션에서 consult/demo_form_end 를 낸 사람
 *   버튼별 유입 = 사이트 유입을 세션 수동 캠페인 × session_start 가 난 페이지 경로로 나눈 것
 *
 * 예전 BigQuery 쿼리는 「메일로 온 사람이 기간 안 어느 세션에서든 신청한 것」을 셌다.
 * GA4 보고서는 사람 단위로 교집합을 낼 수 없어 「그 UTM 이 붙은 세션의 신청」을 센다.
 * 메일로 온 뒤 직접 다시 들어와 신청한 세션은 GA4 가 앞선 메일 캠페인에 붙이므로
 * 대부분 함께 잡히지만, 다른 광고로 다시 들어와 신청했다면 빠진다.
 */
import { runReports, type GaConfig, type FilterExpr, type ReportRequest } from './ga4';
import { SEND_COUNTS } from './sendCounts';

/* utm_source: 과거는 'coldmail', 앞으로는 'kbz_mail'. 늘면 여기에 넣는다. */
export const UTM_SOURCES = ['coldmail', 'kbz_mail'];
export const UTM_MEDIUM = 'email';
const FORM_START = ['consult_form_start', 'demo_form_start'];
const FORM_END = ['consult_form_end', 'demo_form_end'];
const TZ = 'Asia/Seoul';

/** 메일 안 버튼(링크) 하나. 캠페인 × 도착 페이지로 GA4 의 session_start 페이지와 잇는다. */
export interface MailButton {
  label: string;
  campaign: string;
  /** 도착 페이지 경로. 홈은 '/' */
  path: string;
  /** 도착 페이지 주소의 호스트 */
  host: string;
}

/** GA4(김반장 웹 스트림)가 붙어 있는 사이트. 다른 곳으로 가는 버튼은 셀 수 없다. */
export const MEASURED_HOSTS = ['www.kbz.co.kr', 'kbz.co.kr'];
/** 파일로 바로 가는 링크(PDF 등)는 GA4 태그가 돌지 않아 셀 수 없다 */
const FILE_LINK = /\.(pdf|zip|hwp|hwpx|docx?|xlsx?|pptx?|png|jpe?g)$/i;
const measurable = (b: MailButton) => MEASURED_HOSTS.includes(b.host) && !FILE_LINK.test(b.path);

/** 버튼별 유입 */
export interface ButtonStat {
  label: string;
  campaign: string;
  path: string;
  /** null 이면 GA4 가 없는 사이트로 가는 버튼이라 셀 수 없다 */
  visits: number | null;
  /** false 면 어느 버튼인지 가를 수 없는 유입(같은 캠페인 버튼이 여럿이고 페이지도 맞지 않음) */
  matched: boolean;
  /** matched 가 false 일 때 GA4 가 기록한 페이지 값들 — 왜 못 갈랐는지 보여 준다 */
  pages?: string[];
}

/** 시안 하나의 숫자 */
export interface SendRow {
  id: string;
  start: string;           // yyyy-MM-dd
  end: string | null;      // 비면 아직 보내는 중 — 오늘까지 센다
  variant: string;         // A | B
  campaign: string;        // utm_campaign
  test: string;
  subject: string;
  sent: number | null;
  opened: number | null;
  /** 보낸 시안 파일(09a …). 비우면 기간·캠페인으로 짐작한다 */
  templateKey: string | null;
  visits: number | null;
  formStarts: number | null;
  formEnds: number | null;
  /** 버튼별 유입. 문서에 유입을 직접 적어 둔 시안도 GA4 에서 센다 */
  buttons: ButtonStat[];
  /** GA4 가 작은 숫자를 가렸을 수 있다(데이터 기준점) */
  thresholded: boolean;
}

/* ══════════════════════════════════════════
   시안 기준 — 기간·A/B·캠페인은 시안에서, 전송·오픈만 손으로
══════════════════════════════════════════ */

/** 시안 하나를 GA4 에서 셀 조건. 시안 목록(templates/README.md)과 메일 안 링크에서 만든다. */
export interface TemplateSpec {
  key: string;
  variant: string;            // A / B / -
  start: string;              // yyyy-mm-dd
  end: string | null;         // 비면 오늘까지
  content: string | null;     // utm_content (mail-a …). 비면 가리지 않는다
  sources: string[];          // utm_source
  campaigns: string[];        // utm_campaign — 메일 안 링크가 여럿이면 모두. 비면 가리지 않는다
  subject: string;
  /** 메일 안 웹 링크(버튼). 전화 링크는 GA4 에 잡히지 않아 뺀다 */
  buttons: MailButton[];
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

const exact = (fieldName: string, value: string): FilterExpr =>
  ({ filter: { fieldName, stringFilter: { value, matchType: 'EXACT' } } });
const inList = (fieldName: string, values: string[]): FilterExpr =>
  ({ filter: { fieldName, inListFilter: { values } } });

/** 시안의 UTM 조건 + 이벤트 이름 */
function filterOf(s: TemplateSpec, events: string[]): FilterExpr {
  const xs: FilterExpr[] = [
    inList('eventName', events),
    inList('sessionManualSource', s.sources),
    exact('sessionManualMedium', UTM_MEDIUM),
  ];
  if (s.campaigns.length) xs.push(inList('sessionManualCampaignName', s.campaigns));
  if (s.content) xs.push(exact('sessionManualAdContent', s.content));
  return { andGroup: { expressions: xs } };
}

/** 방문 페이지 비교용 — 끝의 / 와 대소문자를 무시한다 */
const normPath = (p: string = '') => (p.replace(/[?#].*$/, '').replace(/\/+$/, '') || '/').toLowerCase();

/**
 * GA4 의 캠페인 × session_start 페이지 줄을 메일 버튼에 잇는다.
 *   1. 캠페인과 페이지가 같은 버튼
 *   2. 페이지가 맞지 않으면(다른 주소로 넘겨짐·기록 없음 등) 그 캠페인을 쓰는 버튼이 하나뿐일 때 그 버튼
 *   3. 그래도 못 가르면 캠페인별 「버튼 구분 안 됨」
 * 같은 캠페인·같은 페이지로 가는 버튼이 둘 이상이면 GA4 로는 가를 수 없어 한 줄로 묶는다.
 */
function matchButtons(buttons: MailButton[], rows: { dims: string[]; values: number[] }[]): ButtonStat[] {
  const groups = new Map<string, ButtonStat>();
  const byCampaign = new Map<string, Set<ButtonStat>>();
  const unmeasured: ButtonStat[] = [];
  for (const b of buttons) {
    if (!measurable(b)) {
      unmeasured.push({ label: b.label, campaign: b.campaign, path: b.path, visits: null, matched: true });
      continue;
    }
    const k = `${b.campaign}|${normPath(b.path)}`;
    let g = groups.get(k);
    if (g) { if (!g.label.split(' · ').includes(b.label)) g.label += ` · ${b.label}`; }
    else groups.set(k, g = { label: b.label, campaign: b.campaign, path: b.path, visits: 0, matched: true });
    if (!byCampaign.has(b.campaign)) byCampaign.set(b.campaign, new Set());
    byCampaign.get(b.campaign)!.add(g);
  }
  const unknown = new Map<string, ButtonStat>();
  for (const r of rows) {
    const [campaign = '', page = ''] = r.dims;
    const n = r.values[0] ?? 0;
    const same = byCampaign.get(campaign);
    const g = groups.get(`${campaign}|${normPath(page)}`) ?? (same?.size === 1 ? [...same][0] : undefined);
    if (g) { g.visits = (g.visits ?? 0) + n; continue; }
    let u = unknown.get(campaign);
    if (!u) unknown.set(campaign, u = {
      label: `버튼 구분 안 됨 · ${campaign || '캠페인 없음'}`, campaign, path: '', visits: 0, matched: false, pages: [],
    });
    u.visits = (u.visits ?? 0) + n;
    u.pages!.push(page || '(not set)');
  }
  const byVisits = (a: ButtonStat, b: ButtonStat) => (b.visits ?? 0) - (a.visits ?? 0);
  // 메일 버튼 → 셀 수 없는 버튼 → 어느 버튼인지 가를 수 없는 유입
  return [...[...groups.values()].sort(byVisits), ...unmeasured, ...[...unknown.values()].sort(byVisits)];
}

/**
 * 시안마다 유입·신청을 세고, 손으로 적은 전송·오픈을 붙여 돌려준다.
 * 시안 하나에 보고서 넷(유입·신청 유입·신청 완료·버튼별 유입)을 돌린다.
 */
export async function loadTemplateStats(c: GaConfig, specs: TemplateSpec[]): Promise<SendRow[]> {
  const now = today();
  // 아직 시작하지 않은 시안은 GA4 가 날짜 오류를 내므로 부르지 않는다
  const live = specs.filter(s => s.start <= now);
  const range = (s: TemplateSpec) => [{ startDate: s.start, endDate: s.end && s.end < now ? s.end : 'today' }];
  const users = [{ name: 'totalUsers' }];

  const requests: ReportRequest[] = live.flatMap(s => [
    { dateRanges: range(s), metrics: users, dimensionFilter: filterOf(s, ['session_start']) },
    { dateRanges: range(s), metrics: users, dimensionFilter: filterOf(s, FORM_START) },
    { dateRanges: range(s), metrics: users, dimensionFilter: filterOf(s, FORM_END) },
    {
      dateRanges: range(s), metrics: users, limit: 100,
      // 방문 페이지(landingPage)는 세션의 첫 page_view 라 기록이 없으면 (not set) 이 된다.
      // session_start 이벤트의 페이지 경로가 메일 링크로 도착한 바로 그 주소다.
      dimensions: [{ name: 'sessionManualCampaignName' }, { name: 'pagePath' }],
      dimensionFilter: filterOf(s, ['session_start']),
    },
  ]);
  const reports = requests.length ? await runReports(c, requests) : [];
  const got = new Map(live.map((s, i) => [s.key, reports.slice(i * 4, i * 4 + 4)]));
  const total = (r?: { rows: { values: number[] }[] }) => r?.rows[0]?.values[0] ?? 0;

  return specs.map(s => {
    const r = got.get(s.key);
    const manual = SEND_COUNTS[s.key];
    // 문서에 예전 값을 적어 두었으면 그것을 쓴다(구글 시트 시절에 세어 둔 값). 버튼별 유입은 늘 GA4 에서.
    const useManual = manual?.visits !== null && manual?.visits !== undefined;
    const counted = useManual ? r?.slice(3) : r;
    return {
      id: s.key,
      start: s.start,
      end: s.end,
      variant: s.variant,
      campaign: s.campaigns.join(', '),
      test: '',
      subject: s.subject,
      sent: manual?.sent ?? null,
      opened: manual?.opened ?? null,
      templateKey: s.key,
      visits: manual?.visits ?? total(r?.[0]),
      formStarts: manual?.formStarts ?? total(r?.[1]),
      formEnds: manual?.formEnds ?? total(r?.[2]),
      buttons: matchButtons(s.buttons, r?.[3].rows ?? []),
      thresholded: !!counted?.some(x => x.thresholded),
    };
  });
}
