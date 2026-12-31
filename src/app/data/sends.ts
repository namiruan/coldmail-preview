/**
 * 발송 기록 — 예전 구글 시트의 손으로 넣던 칸(기간·A/B·캠페인·전송·오픈)을 담는
 * BigQuery 테이블과, GA4 이벤트로 유입·신청을 세는 쿼리.
 *
 * 세는 방식은 예전 앱스 스크립트와 같다.
 *   사이트 유입 = 기간 안 session_start 중 utm(source·medium·campaign·content)이 맞는 사람
 *   신청 유입   = 그 사람 중 같은 기간에 consult/demo_form_start 가 있는 사람
 *   신청 완료   = 그 사람 중 같은 기간에 consult/demo_form_end 가 있는 사람
 * 앱스 스크립트는 줄마다 쿼리 셋을 돌렸지만, 여기서는 한 번에 모든 줄을 센다.
 */
import { query, tableRef, SENDS_TABLE, type BqConfig, type Param } from './bigquery';

/* utm_source: 과거는 'coldmail', 앞으로는 'kbz_mail'. 늘면 여기에 넣는다. */
export const UTM_SOURCES = ['coldmail', 'kbz_mail'];
export const UTM_MEDIUM = 'email';
const FORM_START = ['consult_form_start', 'demo_form_start'];
const FORM_END = ['consult_form_end', 'demo_form_end'];
const TZ = 'Asia/Seoul';

/** 테이블 한 줄 + 센 숫자 */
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
}

export type SendInput = Omit<SendRow, 'id' | 'visits' | 'formStarts' | 'formEnds'>;

const sendsRef = (c: BqConfig) => tableRef(c, c.sendsDataset, SENDS_TABLE);
const eventsRef = (c: BqConfig) => tableRef(c, c.gaDataset, 'events_*');
const list = (xs: string[]) => xs.map(x => `'${x}'`).join(', ');

export const createTableSql = (c: BqConfig) => `
CREATE TABLE IF NOT EXISTS ${sendsRef(c)} (
  id           STRING NOT NULL,
  start_date   DATE   NOT NULL,
  end_date     DATE,
  variant      STRING NOT NULL,
  campaign     STRING NOT NULL,
  test         STRING,
  subject      STRING,
  sent         INT64,
  opened       INT64,
  template_key STRING,
  created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP(),
  updated_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP()
)
OPTIONS (description = '콜드메일 발송 기록 — coldmail-preview 성과 화면이 읽고 쓴다')`;

export async function createTable(c: BqConfig) {
  await query(c, createTableSql(c));
}

/**
 * 발송 기록과 센 숫자를 한 번에. GA 이벤트는 가장 이른 시작일부터 오늘까지만 읽고,
 * 필요한 열만 고르므로 읽는 양이 작다.
 */
export async function loadSends(c: BqConfig): Promise<SendRow[]> {
  const sql = `
WITH s AS (
  SELECT *, IFNULL(end_date, CURRENT_DATE('${TZ}')) AS until,
         IF(UPPER(variant) = 'A', 'mail-a', 'mail-b') AS content
  FROM ${sendsRef(c)}
),
ev AS (
  SELECT user_pseudo_id, event_name, PARSE_DATE('%Y%m%d', event_date) AS d,
         collected_traffic_source.manual_source        AS src,
         collected_traffic_source.manual_medium        AS medium,
         collected_traffic_source.manual_campaign_name AS camp,
         collected_traffic_source.manual_content       AS cont
  FROM ${eventsRef(c)}
  WHERE _TABLE_SUFFIX BETWEEN FORMAT_DATE('%Y%m%d', (SELECT MIN(start_date) FROM s))
                          AND FORMAT_DATE('%Y%m%d', CURRENT_DATE('${TZ}'))
    AND event_name IN ('session_start', ${list([...FORM_START, ...FORM_END])})
),
utm AS (
  SELECT DISTINCT s.id, e.user_pseudo_id
  FROM s JOIN ev e
    ON e.event_name = 'session_start'
   AND e.d BETWEEN s.start_date AND s.until
   AND e.src IN (${list(UTM_SOURCES)})
   AND e.medium = '${UTM_MEDIUM}'
   AND e.camp = s.campaign
   AND e.cont = s.content
),
form AS (
  SELECT DISTINCT s.id, e.user_pseudo_id,
         IF(e.event_name IN (${list(FORM_START)}), 'start', 'end') AS kind
  FROM s JOIN ev e
    ON e.event_name IN (${list([...FORM_START, ...FORM_END])})
   AND e.d BETWEEN s.start_date AND s.until
),
counts AS (
  SELECT u.id,
         COUNT(DISTINCT u.user_pseudo_id) AS visits,
         COUNT(DISTINCT IF(f.kind = 'start', f.user_pseudo_id, NULL)) AS form_starts,
         COUNT(DISTINCT IF(f.kind = 'end',   f.user_pseudo_id, NULL)) AS form_ends
  FROM utm u LEFT JOIN form f ON f.id = u.id AND f.user_pseudo_id = u.user_pseudo_id
  GROUP BY u.id
)
SELECT s.id, CAST(s.start_date AS STRING) AS start_date, CAST(s.end_date AS STRING) AS end_date,
       s.variant, s.campaign, s.test, s.subject, s.sent, s.opened, s.template_key,
       IFNULL(c.visits, 0) AS visits, IFNULL(c.form_starts, 0) AS form_starts, IFNULL(c.form_ends, 0) AS form_ends
FROM s LEFT JOIN counts c USING (id)
ORDER BY s.start_date DESC, s.variant`;

  const rows = await query(c, sql);
  return rows.map(r => ({
    id: String(r.id),
    start: String(r.start_date),
    end: (r.end_date as string | null) ?? null,
    variant: String(r.variant ?? '').toUpperCase(),
    campaign: String(r.campaign ?? ''),
    test: String(r.test ?? ''),
    subject: String(r.subject ?? ''),
    sent: r.sent as number | null,
    opened: r.opened as number | null,
    templateKey: (r.template_key as string | null) || null,
    visits: r.visits as number | null,
    formStarts: r.form_starts as number | null,
    formEnds: r.form_ends as number | null,
  }));
}

const params = (x: SendInput): Record<string, Param> => ({
  start: { date: x.start },
  end: { date: x.end || null },
  variant: x.variant.toUpperCase(),
  campaign: x.campaign.trim(),
  test: x.test.trim(),
  subject: x.subject.trim(),
  sent: { int: x.sent },
  opened: { int: x.opened },
  tkey: x.templateKey || null,
});

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** 여러 줄을 한 번에 넣는다(A/B 두 줄, CSV 가져오기). */
export async function insertSends(c: BqConfig, rows: SendInput[]) {
  if (!rows.length) return;
  // 한 문장에 너무 많이 넣지 않게 나눈다
  for (let i = 0; i < rows.length; i += 50) {
    const chunk = rows.slice(i, i + 50);
    const p: Record<string, Param> = {};
    const values = chunk.map((x, j) => {
      const q = params(x);
      p[`id${j}`] = newId();
      for (const [k, v] of Object.entries(q)) p[`${k}${j}`] = v;
      return `(@id${j}, @start${j}, @end${j}, @variant${j}, @campaign${j}, @test${j}, @subject${j}, @sent${j}, @opened${j}, @tkey${j})`;
    });
    await query(c, `
INSERT INTO ${sendsRef(c)} (id, start_date, end_date, variant, campaign, test, subject, sent, opened, template_key)
VALUES ${values.join(',\n       ')}`, p);
  }
}

export async function updateSend(c: BqConfig, id: string, x: SendInput) {
  await query(c, `
UPDATE ${sendsRef(c)}
SET start_date = @start, end_date = @end, variant = @variant, campaign = @campaign, test = @test,
    subject = @subject, sent = @sent, opened = @opened, template_key = @tkey,
    updated_at = CURRENT_TIMESTAMP()
WHERE id = @id`, { ...params(x), id });
}

export async function deleteSend(c: BqConfig, id: string) {
  await query(c, `DELETE FROM ${sendsRef(c)} WHERE id = @id`, { id });
}

/* ══════════════════════════════════════════
   예전 시트 CSV 가져오기
   파일 → 다운로드 → CSV 로 받은 것. 열 순서는 예전 스크립트 주석 그대로다.
   A 시작일 | B 종료일 | C 분류(A/B) | D 테스트항목 | E 전송수 | F 오픈수 | G 오픈률
   H 사이트유입 | I 신청유입 | J 신청완료 | K 전환율 | L 제목 | M 내용 | N 불러오기 | O 캠페인
   유입·신청은 BigQuery 가 다시 세므로 가져오지 않는다.
══════════════════════════════════════════ */

function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); out.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out;
}

/** "2026. 6. 23" · "2026-06-23" · "2026/6/23" → "2026-06-23" */
function day(s: string): string | null {
  const m = s.trim().match(/^(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  if (!m) return null;
  return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
}

function count(s: string): number | null {
  const t = s.replace(/[,\s]/g, '');
  return t !== '' && isFinite(Number(t)) ? Math.round(Number(t)) : null;
}

export interface CsvResult { rows: SendInput[]; skipped: string[] }

export function parseSheetCsv(text: string): CsvResult {
  const rows: SendInput[] = [];
  const skipped: string[] = [];
  parseCsv(text.replace(/^\uFEFF/, '')).forEach((r, i) => {
    const line = i + 1;
    const start = day(r[0] ?? '');
    if (!start) return;                 // 머리줄·빈 줄
    const variant = (r[2] ?? '').trim().toUpperCase();
    const campaign = (r[14] ?? '').trim();
    if (variant !== 'A' && variant !== 'B') { skipped.push(`${line}행: 분류(C열)가 A/B가 아님`); return; }
    if (!campaign) { skipped.push(`${line}행: 캠페인(O열) 없음`); return; }
    rows.push({
      start,
      end: day(r[1] ?? ''),
      variant,
      campaign,
      test: (r[3] ?? '').trim(),
      subject: (r[11] ?? '').trim(),
      sent: count(r[4] ?? ''),
      opened: count(r[5] ?? ''),
      templateKey: null,
    });
  });
  return { rows, skipped };
}
