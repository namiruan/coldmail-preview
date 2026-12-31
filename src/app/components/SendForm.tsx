import { useEffect, useMemo, useRef, useState } from 'react';
import { X, Trash2, Upload } from 'lucide-react';
import { DEFAULT_TEMPLATES } from '../data/defaultTemplates';
import { parseSheetCsv, type SendInput, type SendRow, type CsvResult } from '../data/sends';

const COLD = DEFAULT_TEMPLATES.filter(t => t.category === '콜드메일');

/** 겹창 — 바깥을 누르거나 Esc 로 닫는다 */
function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    // 겹창이 열린 동안 Esc 로 닫고, 첫 입력폼에 초점을 둔다
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close.current(); };
    window.addEventListener('keydown', onKey);
    ref.current?.querySelector<HTMLElement>('input:not([hidden]), select, textarea')?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="perf-dim" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className="perf-dialog" role="dialog" aria-modal="true" aria-label={title}>
        <header className="perf-dialog__head">
          <h2 className="text-modal-title-sm">{title}</h2>
          <button onClick={onClose} className="icon-on--md perf-icon-btn" aria-label="닫기"><X /></button>
        </header>
        {children}
      </div>
    </div>
  );
}

const toInt = (s: string): number | null => {
  const t = s.replace(/[,\s]/g, '');
  return t !== '' && isFinite(Number(t)) ? Math.round(Number(t)) : null;
};
const fmt = (n: number | null) => (n === null ? '' : String(n));

interface Side { subject: string; sent: string; opened: string; templateKey: string }
const emptySide = (templateKey = ''): Side => ({ subject: '', sent: '', opened: '', templateKey });

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="perf-field">
      <span className="text-form-label">{label}</span>
      {children}
      {hint && <span className="text-helper perf-helper">{hint}</span>}
    </label>
  );
}

function TemplateSelect({ value, onChange, variant }: { value: string; onChange: (v: string) => void; variant?: string }) {
  const opts = COLD.filter(t => !variant || !t.variant || t.variant.toUpperCase() === variant);
  return (
    <select className="perf-input text-input-md" value={value} onChange={e => onChange(e.target.value)}>
      <option value="">자동 (기간·캠페인으로 찾기)</option>
      {opts.map(t => <option key={t.key} value={t.key}>{t.key} · {t.group} {t.label}{t.variant ? ` ${t.variant}` : ''}</option>)}
    </select>
  );
}

/* ══════════════════════════════════════════
   발송 기록 추가 — A/B 두 줄을 한 번에
══════════════════════════════════════════ */
export function AddSendDialog({ campaigns, preset, onSubmit, onClose }: {
  campaigns: string[];
  /** 메일 성과에서 열면 그 메일의 시안·캠페인을 미리 채운다 */
  preset?: { campaign?: string; templateA?: string; templateB?: string };
  onSubmit: (rows: SendInput[]) => Promise<void>;
  onClose: () => void;
}) {
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [campaign, setCampaign] = useState(preset?.campaign ?? '');
  const [test, setTest] = useState('');
  const [withB, setWithB] = useState(true);
  const [a, setA] = useState<Side>(emptySide(preset?.templateA));
  const [b, setB] = useState<Side>(emptySide(preset?.templateB));
  const [busy, setBusy] = useState(false);

  const valid = !!start && !!campaign.trim() && (!end || end >= start);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    const row = (variant: string, s: Side): SendInput => ({
      start, end: end || null, variant, campaign, test,
      subject: s.subject, sent: toInt(s.sent), opened: toInt(s.opened), templateKey: s.templateKey || null,
    });
    setBusy(true);
    try { await onSubmit(withB ? [row('A', a), row('B', b)] : [row('A', a)]); }
    finally { setBusy(false); }
  };

  const side = (v: 'A' | 'B', s: Side, set: (s: Side) => void) => (
    <fieldset className="perf-side">
      <legend className="text-card-title">시안 {v}</legend>
      <Field label="제목"><input className="perf-input text-input-md" value={s.subject} onChange={e => set({ ...s, subject: e.target.value })} /></Field>
      <div className="perf-row2">
        <Field label="전송 수"><input className="perf-input text-input-md" inputMode="numeric" value={s.sent} onChange={e => set({ ...s, sent: e.target.value })} /></Field>
        <Field label="오픈 수"><input className="perf-input text-input-md" inputMode="numeric" value={s.opened} onChange={e => set({ ...s, opened: e.target.value })} /></Field>
      </div>
      <Field label="보낸 시안"><TemplateSelect value={s.templateKey} variant={v} onChange={k => set({ ...s, templateKey: k })} /></Field>
    </fieldset>
  );

  return (
    <Dialog title="발송 기록 추가" onClose={onClose}>
      <form className="perf-form" onSubmit={submit}>
        <div className="perf-row2">
          <Field label="시작일"><input type="date" className="perf-input text-input-md" value={start} onChange={e => setStart(e.target.value)} required /></Field>
          <Field label="종료일" hint="비워 두면 발송 중 — 오늘까지 셉니다"><input type="date" className="perf-input text-input-md" value={end} min={start} onChange={e => setEnd(e.target.value)} /></Field>
        </div>
        <div className="perf-row2">
          <Field label="캠페인 (utm_campaign)" hint="메일 링크의 utm_campaign 값과 같아야 유입이 잡힙니다">
            <input className="perf-input text-input-md" list="perf-campaigns" value={campaign} onChange={e => setCampaign(e.target.value)} required />
            <datalist id="perf-campaigns">{campaigns.map(c => <option key={c} value={c} />)}</datalist>
          </Field>
          <Field label="테스트 항목"><input className="perf-input text-input-md" value={test} onChange={e => setTest(e.target.value)} placeholder="예: 제목, 본문 구성" /></Field>
        </div>
        <label className="perf-check text-body">
          <input type="checkbox" checked={withB} onChange={e => setWithB(e.target.checked)} /> A/B 테스트 (시안 B 도 함께 기록)
        </label>
        <div className={`perf-sides${withB ? '' : ' perf-sides--one'}`}>
          {side('A', a, setA)}
          {withB && side('B', b, setB)}
        </div>
        <footer className="perf-dialog__foot">
          <span className="perf-spacer" />
          <button type="button" onClick={onClose} className="btn btn--secondary btn--sm text-button-sm">취소</button>
          <button type="submit" disabled={!valid || busy} className={`btn btn--primary btn--sm text-button-sm${!valid || busy ? ' btn--disabled' : ''}`}>
            {busy ? '저장하는 중…' : '저장'}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

/* ══════════════════════════════════════════
   발송 기록 고치기 — 한 줄
══════════════════════════════════════════ */
export function EditSendDialog({ row, campaigns, onSubmit, onDelete, onClose }: {
  row: SendRow;
  campaigns: string[];
  onSubmit: (x: SendInput) => Promise<void>;
  onDelete: () => Promise<void>;
  onClose: () => void;
}) {
  const [x, setX] = useState({
    start: row.start, end: row.end ?? '', variant: row.variant, campaign: row.campaign, test: row.test,
    subject: row.subject, sent: fmt(row.sent), opened: fmt(row.opened), templateKey: row.templateKey ?? '',
  });
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [confirm, setConfirm] = useState(false);
  const set = (k: keyof typeof x) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setX({ ...x, [k]: e.target.value });
  const valid = !!x.start && !!x.campaign.trim() && (!x.end || x.end >= x.start);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy('save');
    try {
      await onSubmit({
        start: x.start, end: x.end || null, variant: x.variant, campaign: x.campaign, test: x.test,
        subject: x.subject, sent: toInt(x.sent), opened: toInt(x.opened), templateKey: x.templateKey || null,
      });
    } finally { setBusy(null); }
  };

  return (
    <Dialog title={`발송 기록 고치기 — 시안 ${row.variant}`} onClose={onClose}>
      <form className="perf-form" onSubmit={submit}>
        <div className="perf-row2">
          <Field label="시작일"><input type="date" className="perf-input text-input-md" value={x.start} onChange={set('start')} required /></Field>
          <Field label="종료일" hint="비워 두면 발송 중"><input type="date" className="perf-input text-input-md" value={x.end} min={x.start} onChange={set('end')} /></Field>
        </div>
        <div className="perf-row2">
          <Field label="캠페인 (utm_campaign)">
            <input className="perf-input text-input-md" list="perf-campaigns" value={x.campaign} onChange={set('campaign')} required />
            <datalist id="perf-campaigns">{campaigns.map(c => <option key={c} value={c} />)}</datalist>
          </Field>
          <Field label="시안">
            <select className="perf-input text-input-md" value={x.variant} onChange={set('variant')}>
              <option value="A">A</option><option value="B">B</option>
            </select>
          </Field>
        </div>
        <Field label="테스트 항목"><input className="perf-input text-input-md" value={x.test} onChange={set('test')} /></Field>
        <Field label="제목"><input className="perf-input text-input-md" value={x.subject} onChange={set('subject')} /></Field>
        <div className="perf-row2">
          <Field label="전송 수"><input className="perf-input text-input-md" inputMode="numeric" value={x.sent} onChange={set('sent')} /></Field>
          <Field label="오픈 수"><input className="perf-input text-input-md" inputMode="numeric" value={x.opened} onChange={set('opened')} /></Field>
        </div>
        <Field label="보낸 시안"><TemplateSelect value={x.templateKey} variant={x.variant} onChange={k => setX({ ...x, templateKey: k })} /></Field>
        <footer className="perf-dialog__foot">
          {confirm ? (
            <>
              <span className="text-body perf-danger">이 줄을 지울까요?</span>
              <button type="button" onClick={() => setConfirm(false)} className="btn btn--ghost btn--sm text-button-sm">아니요</button>
              <button type="button" disabled={busy !== null}
                onClick={async () => { setBusy('delete'); try { await onDelete(); } finally { setBusy(null); } }}
                className="btn btn--danger btn--sm text-button-sm">{busy === 'delete' ? '지우는 중…' : '지우기'}</button>
            </>
          ) : (
            <button type="button" onClick={() => setConfirm(true)} className="btn btn--ghost btn--sm text-button-sm perf-danger">
              <Trash2 className="ico-sm" />지우기
            </button>
          )}
          <span className="perf-spacer" />
          <button type="button" onClick={onClose} className="btn btn--secondary btn--sm text-button-sm">취소</button>
          <button type="submit" disabled={!valid || busy !== null} className={`btn btn--primary btn--sm text-button-sm${!valid || busy ? ' btn--disabled' : ''}`}>
            {busy === 'save' ? '저장하는 중…' : '저장'}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

/* ══════════════════════════════════════════
   예전 시트 CSV 가져오기
══════════════════════════════════════════ */
export function ImportDialog({ existing, onSubmit, onClose }: {
  existing: SendRow[];
  onSubmit: (rows: SendInput[]) => Promise<void>;
  onClose: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [parsed, setParsed] = useState<(CsvResult & { name: string }) | null>(null);
  const [busy, setBusy] = useState(false);

  // 이미 있는 줄(시작일·종료일·A/B·캠페인이 같은 것)은 다시 넣지 않는다
  const seen = useMemo(() => new Set(existing.map(r => `${r.start}|${r.end ?? ''}|${r.variant}|${r.campaign}`)), [existing]);
  const fresh = parsed?.rows.filter(r => !seen.has(`${r.start}|${r.end ?? ''}|${r.variant}|${r.campaign}`)) ?? [];
  const dupes = (parsed?.rows.length ?? 0) - fresh.length;

  const read = async (f: File) => {
    const text = await f.text();
    setParsed({ ...parseSheetCsv(text), name: f.name });
  };

  return (
    <Dialog title="예전 시트 CSV 가져오기" onClose={onClose}>
      <div className="perf-form">
        <p className="text-body perf-muted perf-prose">
          구글 시트에서 <b>파일 → 다운로드 → CSV</b>로 받은 파일을 고르세요. 시작일·종료일·A/B·캠페인·테스트 항목·
          제목·전송 수·오픈 수를 가져옵니다. 유입과 신청은 BigQuery 가 다시 셉니다.
        </p>
        <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={e => { const f = e.target.files?.[0]; if (f) read(f); }} />
        <button type="button" onClick={() => fileRef.current?.click()} className="btn btn--secondary btn--md text-button-md perf-upload">
          <Upload className="ico-sm" />{parsed ? parsed.name : 'CSV 파일 고르기'}
        </button>
        {parsed && (
          <div className="perf-import-sum text-body">
            <p><b>{fresh.length}줄</b>을 가져옵니다.{dupes > 0 && ` 이미 있는 ${dupes}줄은 건너뜁니다.`}</p>
            {parsed.skipped.length > 0 && (
              <details className="text-meta perf-muted">
                <summary>못 읽은 줄 {parsed.skipped.length}개</summary>
                <ul className="perf-log">{parsed.skipped.map((s, i) => <li key={i}>{s}</li>)}</ul>
              </details>
            )}
          </div>
        )}
        <footer className="perf-dialog__foot">
          <span className="perf-spacer" />
          <button type="button" onClick={onClose} className="btn btn--secondary btn--sm text-button-sm">취소</button>
          <button type="button" disabled={!fresh.length || busy}
            onClick={async () => { setBusy(true); try { await onSubmit(fresh); } finally { setBusy(false); } }}
            className={`btn btn--primary btn--sm text-button-sm${!fresh.length || busy ? ' btn--disabled' : ''}`}>
            {busy ? '가져오는 중…' : `${fresh.length}줄 가져오기`}
          </button>
        </footer>
      </div>
    </Dialog>
  );
}
