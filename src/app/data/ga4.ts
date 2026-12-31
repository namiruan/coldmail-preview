/**
 * GA4 Data API 를 브라우저에서 바로 부른다 — 서버도 앱스 스크립트도 BigQuery 도 없다.
 *
 * 로그인은 구글 계정(Google Identity Services)으로 하고, 받은 토큰으로 GA4 Data API 를
 * 부른다. 그래서 숫자를 볼 수 있는지는 **그 사람 계정의 GA4 속성 권한**(뷰어 이상)이
 * 정한다. 사이트가 공개여도 권한 없는 사람에게는 아무것도 나오지 않는다.
 *
 * BigQuery 내보내기는 무료 프로젝트에서 60일 뒤 지워지지만, GA4 보고서 데이터는
 * 남아 있다. 그래서 지난 기간도 다시 셀 수 있다.
 *
 * 설정값(OAuth 클라이언트 ID·GA4 속성 ID)은 비밀이 아니지만 이 저장소가 공개라
 * 코드에 적지 않고, 처음 한 번 화면에서 넣어 브라우저에 둔다.
 */

export interface GaConfig {
  /** GCP 콘솔 → API 및 서비스 → 사용자 인증 정보 → OAuth 클라이언트 ID(웹) */
  clientId: string;
  /** GA4 관리 → 속성 설정 → 속성 ID. 숫자만 */
  propertyId: string;
}

const STORE = 'coldmail:ga4-config';

export const EMPTY_CONFIG: GaConfig = { clientId: '', propertyId: '' };

export function loadConfig(): GaConfig {
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) return { ...EMPTY_CONFIG, ...JSON.parse(raw) };
  } catch { /* 못 읽으면 빈 설정 */ }
  return { ...EMPTY_CONFIG };
}

export function saveConfig(c: GaConfig) {
  const clean: GaConfig = { clientId: c.clientId.trim(), propertyId: c.propertyId.replace(/\D/g, '') };
  try { localStorage.setItem(STORE, JSON.stringify(clean)); } catch { /* 이번 방문에만 쓴다 */ }
  return clean;
}

export const validClientId = (s: string) => /\.apps\.googleusercontent\.com$/.test(s.trim());
export const validPropertyId = (s: string) => /^\d{6,}$/.test(s.replace(/\D/g, '')) ;
export const configReady = (c: GaConfig) => validClientId(c.clientId) && validPropertyId(c.propertyId);

/* ══════════════════════════════════════════
   로그인 — Google Identity Services 토큰 클라이언트
══════════════════════════════════════════ */

// 읽기만 한다.
const SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';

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
const TOKEN_STORE = 'coldmail:ga4-token';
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
export async function signIn(c: GaConfig): Promise<void> {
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
   보고서 — runReport 를 다섯 개씩 묶어 batchRunReports 로
══════════════════════════════════════════ */

export class GaError extends Error {
  constructor(message: string, public status: number, public reason?: string) { super(message); }
}

/** GA4 Data API 의 필터식. 필요한 모양만 적는다. */
export type FilterExpr =
  | { andGroup: { expressions: FilterExpr[] } }
  | { filter: { fieldName: string; stringFilter: { value: string; matchType?: 'EXACT' } } }
  | { filter: { fieldName: string; inListFilter: { values: string[] } } };

export interface ReportRequest {
  dateRanges: { startDate: string; endDate: string }[];
  dimensions?: { name: string }[];
  metrics: { name: string }[];
  dimensionFilter?: FilterExpr;
  limit?: number;
}

export interface Report {
  /** 측정기준 값들 → 측정항목 값들 */
  rows: { dims: string[]; values: number[] }[];
  /** 작은 숫자를 가려서(기준점) 실제보다 적게 나왔을 수 있다 */
  thresholded: boolean;
}

const API = 'https://analyticsdata.googleapis.com/v1beta';

async function call(path: string, body: unknown) {
  if (!token) throw new GaError('로그인이 필요합니다.', 401);
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token.value}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = json?.error;
    if (res.status === 401) setToken(null);
    throw new GaError(err?.message ?? `HTTP ${res.status}`, res.status, err?.status);
  }
  return json;
}

interface RawReport {
  rows?: { dimensionValues?: { value: string }[]; metricValues?: { value: string }[] }[];
  metadata?: { subjectToThresholding?: boolean };
}

const decode = (r: RawReport): Report => ({
  rows: (r.rows ?? []).map(x => ({
    dims: (x.dimensionValues ?? []).map(d => d.value),
    values: (x.metricValues ?? []).map(m => Number(m.value) || 0),
  })),
  thresholded: !!r.metadata?.subjectToThresholding,
});

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

/** 동시 요청 한도에 걸렸으면 잠깐 쉬었다 다시 부른다. 시간·하루 한도는 기다려도 안 풀리므로 그대로 던진다. */
async function callRetry(path: string, body: unknown) {
  for (let i = 0; ; i++) {
    try {
      return await call(path, body);
    } catch (e) {
      if (!(e instanceof GaError && e.status === 429 && /concurrent/i.test(e.message)) || i >= 3) throw e;
      await wait(1500 * (i + 1));
    }
  }
}

/**
 * 보고서 여럿을 돌린다. API 가 한 번에 다섯 개까지 받으므로 나눠 부르고,
 * 속성마다 동시 요청 한도(표준 속성 10개)가 있어 묶음은 **하나씩 차례로** 보낸다.
 */
export async function runReports(c: GaConfig, requests: ReportRequest[]): Promise<Report[]> {
  const path = `/properties/${encodeURIComponent(c.propertyId)}:batchRunReports`;
  const out: Report[] = [];
  for (let i = 0; i < requests.length; i += 5) {
    const o = await callRetry(path, { requests: requests.slice(i, i + 5) });
    out.push(...((o.reports ?? []) as RawReport[]).map(decode));
  }
  return out;
}
