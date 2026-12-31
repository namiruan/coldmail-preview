/**
 * 콜드메일 성과 — 시안마다 GA4 에서 유입·신청을 세고, 손으로 적은 전송·오픈을 붙인다.
 * 전송·오픈은 발송 도구에서 자동으로 가져올 수 없어 BigQuery 테이블(coldmail_sends)에 적는다.
 *
 * 세는 방식은 예전 앱스 스크립트와 같다.
 *   사이트 유입 = 기간 안 session_start 중 utm(source·medium·campaign·content)이 맞는 사람
 *   신청 유입   = 그 사람 중 같은 기간에 consult/demo_form_start 가 있는 사람
 *   신청 완료   = 그 사람 중 같은 기간에 consult/demo_form_end 가 있는 사람
 * 앱스 스크립트는 줄마다 쿼리 셋을 돌렸지만, 여기서는 한 번에 모든 시안을 센다.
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

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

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
}

const lit = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const arr = (xs: string[]) => (xs.length ? `[${xs.map(lit).join(', ')}]` : 'ARRAY<STRING>[]');

/**
 * 시안마다 유입·신청을 세고, 손으로 적은 전송·오픈을 붙여 돌려준다.
 * 전송·오픈은 발송 기록 테이블에서 template_key 로 찾는다.
 */
export async function loadTemplateStats(c: BqConfig, specs: TemplateSpec[]): Promise<SendRow[]> {
  if (!specs.length) return [];
  const structs = specs.map(s =>
    `STRUCT(${lit(s.key)} AS k, DATE ${lit(s.start)} AS start_date, ${s.end ? `DATE ${lit(s.end)}` : 'CAST(NULL AS DATE)'} AS end_date, ` +
    `${s.content ? lit(s.content) : 'CAST(NULL AS STRING)'} AS content, ${arr(s.sources)} AS sources, ${arr(s.campaigns)} AS camps)`);
  const sql = `
WITH s AS (
  SELECT *, IFNULL(end_date, CURRENT_DATE('${TZ}')) AS until
  FROM UNNEST([${structs.join(',\n    ')}])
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
  SELECT DISTINCT s.k, e.user_pseudo_id
  FROM s JOIN ev e
    ON e.event_name = 'session_start'
   AND e.d BETWEEN s.start_date AND s.until
   AND e.src IN UNNEST(s.sources)
   AND e.medium = '${UTM_MEDIUM}'
   AND (ARRAY_LENGTH(s.camps) = 0 OR e.camp IN UNNEST(s.camps))
   AND (s.content IS NULL OR e.cont = s.content)
),
form AS (
  SELECT DISTINCT s.k, e.user_pseudo_id,
         IF(e.event_name IN (${list(FORM_START)}), 'start', 'end') AS kind
  FROM s JOIN ev e
    ON e.event_name IN (${list([...FORM_START, ...FORM_END])})
   AND e.d BETWEEN s.start_date AND s.until
),
counts AS (
  SELECT u.k,
         COUNT(DISTINCT u.user_pseudo_id) AS visits,
         COUNT(DISTINCT IF(f.kind = 'start', f.user_pseudo_id, NULL)) AS form_starts,
         COUNT(DISTINCT IF(f.kind = 'end',   f.user_pseudo_id, NULL)) AS form_ends
  FROM utm u LEFT JOIN form f ON f.k = u.k AND f.user_pseudo_id = u.user_pseudo_id
  GROUP BY u.k
),
typed AS (
  SELECT template_key AS k, sent, opened
  FROM ${sendsRef(c)}
  WHERE template_key IS NOT NULL
  QUALIFY ROW_NUMBER() OVER (PARTITION BY template_key ORDER BY updated_at DESC) = 1
)
SELECT s.k, t.sent, t.opened,
       IFNULL(n.visits, 0) AS visits, IFNULL(n.form_starts, 0) AS form_starts, IFNULL(n.form_ends, 0) AS form_ends
FROM s LEFT JOIN counts n USING (k) LEFT JOIN typed t USING (k)`;

  const got = new Map((await query(c, sql)).map(r => [String(r.k), r]));
  return specs.map(s => {
    const r = got.get(s.key);
    return {
      id: s.key,
      start: s.start,
      end: s.end,
      variant: s.variant,
      campaign: s.campaigns.join(', '),
      test: '',
      subject: s.subject,
      sent: (r?.sent as number | null) ?? null,
      opened: (r?.opened as number | null) ?? null,
      templateKey: s.key,
      visits: (r?.visits as number | null) ?? 0,
      formStarts: (r?.form_starts as number | null) ?? 0,
      formEnds: (r?.form_ends as number | null) ?? 0,
    };
  });
}

/** 시안 하나의 전송·오픈을 저장한다. 그 시안의 줄이 없으면 새로 만든다. */
export async function saveCounts(c: BqConfig, s: TemplateSpec, sent: number | null, opened: number | null) {
  // BigQuery 무료(샌드박스) 때 만든 표는 60일 뒤 지워지게 되어 있다. 결제를 켠 뒤에는 이 기한을 없앤다.
  await query(c, `ALTER TABLE ${sendsRef(c)} SET OPTIONS (expiration_timestamp = NULL)`).catch(() => {});
  await query(c, `
MERGE ${sendsRef(c)} t
USING (SELECT @tkey AS template_key) x
ON t.template_key = x.template_key
WHEN MATCHED THEN UPDATE SET sent = @sent, opened = @opened, updated_at = CURRENT_TIMESTAMP()
WHEN NOT MATCHED THEN INSERT (id, start_date, end_date, variant, campaign, subject, sent, opened, template_key)
  VALUES (@id, @start, @end, @variant, @campaign, @subject, @sent, @opened, @tkey)`, {
    id: newId(), start: { date: s.start }, end: { date: s.end }, variant: s.variant,
    campaign: s.campaigns.join(', '), subject: s.subject,
    sent: { int: sent }, opened: { int: opened }, tkey: s.key,
  });
}
