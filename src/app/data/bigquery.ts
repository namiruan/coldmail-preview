/**
 * BigQuery 를 브라우저에서 바로 부른다 — 서버도 앱스 스크립트도 없다.
 *
 * 로그인은 구글 계정(Google Identity Services)으로 하고, 받은 토큰으로 BigQuery
 * REST API 를 부른다. 그래서 숫자를 볼 수 있는지는 **그 사람 계정의 BigQuery 권한**이
 * 정한다. 사이트가 공개여도 권한 없는 사람에게는 아무것도 나오지 않는다.
 *
 * 설정값(OAuth 클라이언트 ID·프로젝트·데이터셋)은 비밀이 아니지만 이 저장소가 공개라
 * 코드에 적지 않고, 처음 한 번 화면에서 넣어 브라우저에 둔다.
 */

export interface BqConfig {
  /** GCP 콘솔 → API 및 서비스 → 사용자 인증 정보 → OAuth 클라이언트 ID(웹) */
  clientId: string;
  /** 쿼리를 돌리고 비용이 청구되는 프로젝트. GA4 내보내기가 있는 프로젝트 */
  projectId: string;
  /** GA4 내보내기 데이터셋. analytics_ 로 시작한다 */
  gaDataset: string;
  /** 발송 기록 테이블을 둘 데이터셋. 없으면 화면에서 만든다 */
  sendsDataset: string;
}

const STORE = 'coldmail:bq-config';
export const SENDS_TABLE = 'coldmail_sends';

export const EMPTY_CONFIG: BqConfig = { clientId: '', projectId: '', gaDataset: '', sendsDataset: 'coldmail' };

export function loadConfig(): BqConfig {
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) return { ...EMPTY_CONFIG, ...JSON.parse(raw) };
  } catch { /* 못 읽으면 빈 설정 */ }
  return { ...EMPTY_CONFIG };
}

export function saveConfig(c: BqConfig) {
  const clean = Object.fromEntries(Object.entries(c).map(([k, v]) => [k, String(v).trim()])) as unknown as BqConfig;
  try { localStorage.setItem(STORE, JSON.stringify(clean)); } catch { /* 이번 방문에만 쓴다 */ }
  return clean;
}

export const configReady = (c: BqConfig) =>
  !!(c.clientId && c.projectId && c.gaDataset && c.sendsDataset);

/** 쿼리에 넣는 이름은 백틱으로 감싸므로 백틱·줄바꿈만 막는다 */
const ident = (s: string) => s.replace(/[`\s]/g, '');
export const tableRef = (c: BqConfig, dataset: string, table: string) =>
  `\`${ident(c.projectId)}.${ident(dataset)}.${ident(table)}\``;

/* ══════════════════════════════════════════
   로그인 — Google Identity Services 토큰 클라이언트
══════════════════════════════════════════ */

// BigQuery 쓰기(발송 기록 추가·수정)도 하므로 읽기 전용 범위로는 모자란다.
const SCOPE = 'https://www.googleapis.com/auth/bigquery';

interface TokenResponse { access_token?: string; expires_in?: number; error?: string; error_description?: string }
interface TokenClient { requestAccessToken: (o?: { prompt?: string }) => void }
declare global {
  interface Window {
    google?: { accounts: { oauth2: {
      initTokenClient: (o: { client_id: string; scope: string; callback: (r: TokenResponse) => void; error_callback?: (e: { type: string; message?: string }) => void }) => TokenClient;
      revoke: (token: string, done?: () => void) => void;
    } } };
  }
}

let gisLoading: Promise<void> | null = null;
function loadGis(): Promise<void> {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (!gisLoading) {
    gisLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { gisLoading = null; reject(new Error('구글 로그인 스크립트를 불러오지 못했습니다.')); };
      document.head.appendChild(s);
    });
  }
  return gisLoading;
}

// 새로고침해도 한 시간 안에는 다시 로그인하지 않게 탭 안(sessionStorage)에만 둔다.
const TOKEN_STORE = 'coldmail:bq-token';
let token: { value: string; until: number } | null = (() => {
  try {
    const t = JSON.parse(sessionStorage.getItem(TOKEN_STORE) ?? 'null');
    return t && t.until > Date.now() ? t : null;
  } catch { return null; }
})();
function setToken(t: typeof token) {
  token = t;
  try {
    if (t) sessionStorage.setItem(TOKEN_STORE, JSON.stringify(t));
    else sessionStorage.removeItem(TOKEN_STORE);
  } catch { /* 저장 못 해도 이번 화면에서는 쓴다 */ }
}

export const hasToken = () => !!token && token.until > Date.now();

/**
 * 구글 로그인 창을 띄워 토큰을 받는다. 이미 동의한 계정이면 창이 잠깐 떴다 닫힌다.
 * 팝업은 클릭 안에서만 열리므로 반드시 버튼에서 부른다.
 */
export async function signIn(c: BqConfig): Promise<void> {
  await loadGis();
  const g = window.google!.accounts.oauth2;
  await new Promise<void>((resolve, reject) => {
    const tc = g.initTokenClient({
      client_id: c.clientId,
      scope: SCOPE,
      callback: (r: TokenResponse) => {
        if (r.error || !r.access_token) return reject(new Error(r.error_description || r.error || '로그인하지 못했습니다.'));
        setToken({ value: r.access_token, until: Date.now() + ((r.expires_in ?? 3600) - 60) * 1000 });
        resolve();
      },
      // 창을 닫거나 팝업이 막히면 callback 이 안 온다 — 여기서 받는다
      error_callback: e => reject(new Error(e.type === 'popup_closed'
        ? '로그인 창이 닫혔습니다.'
        : '로그인 창을 열지 못했습니다. 팝업 차단을 확인하세요.')),
    });
    tc.requestAccessToken({ prompt: '' });
  });
}

export function signOut() {
  if (token && window.google) window.google.accounts.oauth2.revoke(token.value);
  setToken(null);
}

/* ══════════════════════════════════════════
   쿼리
══════════════════════════════════════════ */

/** 쿼리 매개변수. NULL 도 형을 알아야 하므로 날짜·정수는 감싸서 넘긴다. */
export type Param = string | null | { date: string | null } | { int: number | null };

export class BqError extends Error {
  constructor(message: string, public status: number, public reason?: string) { super(message); }
}

const API = 'https://bigquery.googleapis.com/bigquery/v2';

async function call(path: string, init: RequestInit = {}) {
  if (!token) throw new BqError('로그인이 필요합니다.', 401);
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token.value}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = body?.error;
    if (res.status === 401) setToken(null);
    throw new BqError(err?.message ?? `HTTP ${res.status}`, res.status, err?.errors?.[0]?.reason);
  }
  return body;
}

function toParam(name: string, v: Param) {
  // 값이 없으면 parameterValue 를 비워 NULL 로 보낸다
  const val = (x: string | null) => (x === null ? {} : { value: x });
  if (v === null) return { name, parameterType: { type: 'STRING' }, parameterValue: {} };
  if (typeof v === 'string') return { name, parameterType: { type: 'STRING' }, parameterValue: val(v) };
  if ('date' in v) return { name, parameterType: { type: 'DATE' }, parameterValue: val(v.date) };
  return { name, parameterType: { type: 'INT64' }, parameterValue: val(v.int === null ? null : String(Math.round(v.int))) };
}

interface Field { name: string; type: string }
type Row = Record<string, string | number | null>;

function decode(fields: Field[], rows: { f: { v: unknown }[] }[] = []): Row[] {
  return rows.map(r => Object.fromEntries(fields.map((f, i) => {
    const v = r.f[i]?.v as string | null;
    if (v === null || v === undefined) return [f.name, null];
    if (f.type === 'INTEGER' || f.type === 'INT64' || f.type === 'FLOAT' || f.type === 'FLOAT64') return [f.name, Number(v)];
    return [f.name, v];
  })));
}

/** 표준 SQL 을 돌리고 결과 줄을 돌려준다. 오래 걸리면 끝날 때까지 기다린다. */
export async function query(c: BqConfig, sql: string, params: Record<string, Param> = {}): Promise<Row[]> {
  const project = encodeURIComponent(c.projectId);
  let res = await call(`/projects/${project}/queries`, {
    method: 'POST',
    body: JSON.stringify({
      query: sql,
      useLegacySql: false,
      timeoutMs: 30000,
      parameterMode: 'NAMED',
      queryParameters: Object.entries(params).map(([k, v]) => toParam(k, v)),
    }),
  });
  const job = res.jobReference;
  while (!res.jobComplete) {
    await new Promise(r => setTimeout(r, 1000));
    const loc = job.location ? `&location=${encodeURIComponent(job.location)}` : '';
    res = await call(`/projects/${project}/queries/${encodeURIComponent(job.jobId)}?timeoutMs=30000${loc}`);
  }
  return decode(res.schema?.fields ?? [], res.rows);
}

/** 데이터셋의 위치(US, asia-northeast3 …). 발송 기록 데이터셋을 GA 와 같은 곳에 만들어야 함께 쿼리할 수 있다. */
export async function datasetLocation(c: BqConfig, dataset: string): Promise<string | null> {
  try {
    const d = await call(`/projects/${encodeURIComponent(c.projectId)}/datasets/${encodeURIComponent(dataset)}`);
    return d.location ?? null;
  } catch (e) {
    if (e instanceof BqError && e.status === 404) return null;
    throw e;
  }
}

export async function createDataset(c: BqConfig, dataset: string, location: string) {
  await call(`/projects/${encodeURIComponent(c.projectId)}/datasets`, {
    method: 'POST',
    body: JSON.stringify({ datasetReference: { projectId: c.projectId, datasetId: dataset }, location }),
  });
}
