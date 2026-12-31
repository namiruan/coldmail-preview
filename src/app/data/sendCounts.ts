/**
 * 전송 수·오픈 수 — templates/README.md 의 「## 전송·오픈」 표.
 * 발송 도구에서 자동으로 가져올 수 없어 저장소 문서에 직접 적고, 빌드할 때 읽는다.
 */
import doc from '../../../templates/README.md?raw';
import { tableUnder } from './parseTemplatesDoc.js';

export const COUNTS_HEADING = '## 전송·오픈';

const num = (v: string | undefined): number | null => {
  const t = (v ?? '').replace(/[,\s]/g, '');
  return t === '' || t === '-' || !isFinite(Number(t)) ? null : Math.round(Number(t));
};

const rows = (tableUnder(doc, COUNTS_HEADING) ?? []) as Record<string, string>[];

export interface SendCount {
  sent: number | null;
  opened: number | null;
  /** 비어 있으면 BigQuery 가 센다. BigQuery 에서 지워진 기간만 예전 값을 적는다. */
  visits: number | null;
  formStarts: number | null;
  formEnds: number | null;
}

/** 시안 키 → 전송·오픈(+ 예전에 세어 둔 유입·신청) */
export const SEND_COUNTS: Record<string, SendCount> = Object.fromEntries(
  rows
    .filter(r => (r['시안'] ?? '').trim())
    .map(r => [r['시안'].trim(), {
      sent: num(r['전송']), opened: num(r['오픈']),
      visits: num(r['유입']), formStarts: num(r['신청유입']), formEnds: num(r['신청완료']),
    }]),
);
