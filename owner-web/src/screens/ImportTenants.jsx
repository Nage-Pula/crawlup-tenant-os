import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { commitImport, downloadResult, downloadTemplate, getImport, listImportRows, reverseImport, saveMapping, uploadImport } from '../api/imports.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { useAuth } from '../state/AuthContext.jsx';
import { useMediaQuery } from '../lib/useMediaQuery.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import Chip from '../components/Chip.jsx';
import ChipRow from '../components/ChipRow.jsx';
import Badge from '../components/Badge.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { Dialog } from '../components/Dialog.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const STEPS = ['Setup', 'Upload', 'Preview', 'Result'];
const MODES = [
  { key: 'full', title: 'Full setup', text: 'Floors, rooms, beds, tenants and their tenancies' },
  { key: 'contacts', title: 'Contacts only', text: 'Just the people, no rooms or tenancies' },
];
const EXISTING = [
  { key: 'skip', label: 'Skip people who already exist' },
  { key: 'update_names', label: 'Update their names' },
];
const FILTERS = [
  { key: '', label: 'All' }, { key: 'error', label: 'Errors' }, { key: 'warning', label: 'Warnings' }, { key: 'ok', label: 'Ready' },
];
const TONE = { ok: 'paid', warning: 'pending', error: 'overdue', skipped: '', created: 'paid' };
const STATUS_LABEL = { ok: 'Ready', warning: 'Warning', error: 'Error', skipped: 'No change', created: 'Imported' };

function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

function StepBar({ step }) {
  return (
    <ol className="imp-steps" aria-label="Import steps">
      {STEPS.map((label, i) => (
        <li key={label} className={i + 1 === step ? 'current' : i + 1 < step ? 'done' : ''} aria-current={i + 1 === step ? 'step' : undefined}>
          <span className="imp-dot" aria-hidden="true">{i + 1 < step ? <Icon name="check" size={14} /> : i + 1}</span>
          <span className="imp-step-label">{label}</span>
        </li>
      ))}
    </ol>
  );
}

function Segment({ items, value, onChange, label }) {
  return (
    <div className="segmented imp-seg" role="group" aria-label={label}>
      {items.map((it) => (
        <button key={it.key} type="button" aria-pressed={value === it.key ? 'true' : 'false'} onClick={() => onChange(it.key)}>
          {it.title || it.label}
        </button>
      ))}
    </div>
  );
}

function HowItWorks() {
  return (
    <Card title="How it works" className="imp-side-card">
      <ul className="imp-how">
        <li>Nothing is saved until you press Import.</li>
        <li>A new room is created with its beds from the sharing type (triple makes 3 beds).</li>
        <li>Rooms and tenants that already exist are reused, so importing the same file again adds nothing new.</li>
        <li>Money already collected is an opening balance: no receipt, and not counted as collected.</li>
        <li>A past start date creates catch-up rent bills from that month.</li>
        <li>Only the last 4 digits of an ID number are kept. Your file is not stored.</li>
      </ul>
    </Card>
  );
}

function SetupStep({ properties, propertyId, setPropertyId, mode, setMode, onExisting, setOnExisting, onNext }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  async function template(format) {
    setError(''); setBusy(format);
    try { await downloadTemplate(propertyId, mode, format); } catch (e) { setError(e.message); } finally { setBusy(''); }
  }
  return (
    <Card title="Where and how">
      <div className="stack imp-form">
        <Field label="Property">
          {(p) => (
            <select {...p} className="input" value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
              {properties.map((x) => <option key={x.public_id} value={x.public_id}>{x.name}</option>)}
            </select>
          )}
        </Field>
        <div className="field">
          <span className="label">What does your file hold?</span>
          <div className="imp-modes" role="group" aria-label="Import mode">
            {MODES.map((m) => (
              <button key={m.key} type="button" className="imp-mode" aria-pressed={mode === m.key ? 'true' : 'false'} onClick={() => setMode(m.key)}>
                <strong>{m.title}</strong>
                <span>{m.text}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <span className="label">If a person is already in your tenants</span>
          <Segment items={EXISTING} value={onExisting} onChange={setOnExisting} label="If a person already exists" />
          <span className="muted imp-hint">Their money is never changed either way.</span>
        </div>
        <div className="field">
          <span className="label">Start from the template</span>
          <div className="row imp-wrap">
            <Button variant="ghost" disabled={Boolean(busy)} onClick={() => template('csv')}><Icon name="download" size={18} /><span>{busy === 'csv' ? 'Preparing' : 'Download CSV'}</span></Button>
            <Button variant="ghost" disabled={Boolean(busy)} onClick={() => template('xlsx')}><Icon name="download" size={18} /><span>{busy === 'xlsx' ? 'Preparing' : 'Download Excel'}</span></Button>
          </div>
          <span className="muted imp-hint">The template matches this property. The Excel one also lists your existing floors, rooms and free beds.</span>
        </div>
        {error ? <p className="field-error" role="alert">{error}</p> : null}
        <Button block onClick={onNext} disabled={!propertyId}>Continue</Button>
      </div>
    </Card>
  );
}

function MappingCard({ data, onSave, saving, error, onSkip }) {
  const { columns, fields, missing_required: missing, needs_mapping: needs } = data.mapping;
  const [draft, setDraft] = useState(() => Object.fromEntries(columns.map((c) => [c.index, c.field || ''])));
  const [remember, setRemember] = useState(true);
  const used = new Set(Object.values(draft).filter(Boolean));
  const missingNow = fields.filter((f) => f.required && !used.has(f.field)).map((f) => f.field);
  return (
    <Card title={needs ? 'Match your columns' : 'Your columns'}>
      <div className="stack imp-form">
        {needs ? (
          <div className="notice amber"><strong>We could not match every column.</strong><span>Say which column holds {missing.map((m) => m.replace(/_/g, ' ')).join(', ')}.</span></div>
        ) : (
          <p className="muted">These columns were matched by their names. Change any that are wrong.</p>
        )}
        <div className="imp-map" role="table" aria-label="Column mapping">
          {columns.map((c) => (
            <div className="imp-map-row" role="row" key={c.index}>
              <div role="cell" className="imp-map-src">
                <strong className="wrap-any">{c.header}</strong>
                <span className="muted wrap-any">{c.sample.length ? c.sample.join(', ') : 'empty'}</span>
              </div>
              <div role="cell">
                <select className="input" aria-label={`Field for column ${c.header}`} value={draft[c.index]} onChange={(e) => setDraft({ ...draft, [c.index]: e.target.value })}>
                  <option value="">Do not import</option>
                  {fields.map((f) => (
                    <option key={f.field} value={f.field} disabled={used.has(f.field) && draft[c.index] !== f.field}>
                      {f.field.replace(/_/g, ' ')}{f.required ? ' (required)' : ''}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          ))}
        </div>
        <label className="imp-check">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          <span>Remember this for files with the same headings</span>
        </label>
        {error ? <p className="field-error" role="alert">{error}</p> : null}
        <div className="row imp-wrap">
          <Button disabled={saving || missingNow.length > 0} onClick={() => onSave(draft, remember)}>{saving ? 'Checking' : 'Use this mapping'}</Button>
          {!needs ? <Button variant="ghost" onClick={onSkip}>Keep as it is</Button> : null}
        </div>
        {missingNow.length > 0 ? <span className="muted imp-hint">Still needed: {missingNow.map((m) => m.replace(/_/g, ' ')).join(', ')}</span> : null}
      </div>
    </Card>
  );
}

function UploadStep({ propertyId, mode, onExisting, onUploaded, onBack }) {
  const [error, setError] = useState('');
  const upload = useMutation({
    mutationFn: (file) => uploadImport(file, { propertyId, mode, onExisting }),
    onSuccess: (data) => { setError(''); onUploaded(data); },
    onError: (e) => setError(e.message),
  });
  return (
    <Card title="Upload your file">
      <div className="stack imp-form">
        <p className="muted">A CSV, TSV, TXT or Excel (.xlsx) file, up to 2000 rows.</p>
        <label className="imp-drop">
          <input
            type="file" data-testid="import-file" className="sr-only" accept=".csv,.tsv,.txt,.xlsx" disabled={upload.isPending}
            onChange={(e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) upload.mutate(f); }}
          />
          {upload.isPending ? <span role="status"><span className="spinner small" /> Reading your file</span> : <span><Icon name="plus" size={18} /> Choose a file</span>}
        </label>
        {error ? <div className="notice red" role="alert"><strong>That file could not be used</strong><span>{error}</span></div> : null}
        <Button variant="ghost" onClick={onBack}>Back</Button>
      </div>
    </Card>
  );
}

function SummaryTiles({ summary, mode }) {
  const c = summary.will_create;
  const m = summary.will_match;
  const parts = mode === 'full'
    ? [
      [plural(c.floors, 'floor'), m.floors], [plural(c.rooms, 'room'), m.rooms], [plural(c.beds, 'bed'), m.beds],
      [plural(c.tenants, 'tenant'), m.tenants], [plural(c.tenancies, 'tenancy', 'tenancies'), m.tenancies],
    ]
    : [[plural(c.tenants, 'tenant'), m.tenants]];
  return (
    <div className="stack" style={{ gap: 10 }}>
      <p className="imp-willcreate"><strong>Will create</strong> {parts.map(([t]) => t).join(', ')}</p>
      {parts.some(([, matched]) => matched > 0) ? <p className="muted imp-hint">Already there and reused: {parts.filter(([, x]) => x > 0).map(([t, x]) => `${x} ${t.replace(/^\d+ /, '')}`).join(', ')}</p> : null}
      <div className="imp-tiles" role="group" aria-label="Row results">
        <div className="imp-tile ok"><span className="num">{summary.ok}</span><span>Ready</span></div>
        <div className="imp-tile warn"><span className="num">{summary.warning}</span><span>Warnings</span></div>
        <div className="imp-tile err"><span className="num">{summary.error}</span><span>Errors</span></div>
      </div>
    </div>
  );
}

function RowsTable({ importId, refreshKey }) {
  const [filter, setFilter] = useState('');
  const wide = useMediaQuery('(min-width: 768px)');
  const query = useInfiniteQuery({
    queryKey: ['import-rows', importId, filter, refreshKey],
    queryFn: ({ pageParam }) => listImportRows(importId, { status: filter, page: pageParam }),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page * last.page_size < last.total ? last.page + 1 : undefined),
  });
  const rows = query.data ? query.data.pages.flatMap((p) => p.items) : [];
  const total = query.data ? query.data.pages[0].total : 0;
  return (
    <div className="stack">
      <ChipRow role="group" aria-label="Filter rows">
        {FILTERS.map((f) => <Chip key={f.label} active={filter === f.key} onClick={() => setFilter(f.key)}>{f.label}</Chip>)}
      </ChipRow>
      {query.isPending ? <ScreenSkeleton /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : rows.length === 0 ? (
        <EmptyState icon="tenants" title="No rows here" text="No row has this status." />
      ) : wide ? (
        <div className="dtable imp-table" role="table" aria-label="Rows of the file">
          <div className="dhead" role="row">
            <span role="columnheader">Row</span><span role="columnheader">Status</span><span role="columnheader">Person</span><span role="columnheader">Unit</span><span role="columnheader">What will happen</span>
          </div>
          {rows.map((r) => (
            <div className="drow" role="row" key={r.row_number}>
              <span role="cell" className="num">{r.row_number}</span>
              <span role="cell"><Badge tone={TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge></span>
              <span role="cell" className="stack" style={{ gap: 0, minWidth: 0 }}><span className="ellipsis" title={r.name || ''}>{r.name || '-'}</span><span className="s-line ellipsis">{r.phone || ''}</span></span>
              <span role="cell" className="ellipsis" title={[r.floor, r.unit, r.bed].filter(Boolean).join(' / ')}>{[r.unit, r.bed].filter(Boolean).join(' / ') || '-'}</span>
              <span role="cell" className="wrap-any imp-msg">{r.messages.length ? r.messages.map((m) => m.text).join('. ') : 'Ready to import'}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="stack" style={{ gap: 10 }}>
          {rows.map((r) => (
            <div className="imp-card" key={r.row_number}>
              <div className="row between"><strong className="wrap-any">{r.name || `Row ${r.row_number}`}</strong><Badge tone={TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge></div>
              <span className="muted wrap-any">Row {r.row_number}{r.unit ? `, ${[r.unit, r.bed].filter(Boolean).join(' / ')}` : ''}</span>
              {r.messages.length ? <span className="wrap-any imp-msg">{r.messages.map((m) => m.text).join('. ')}</span> : null}
            </div>
          ))}
        </div>
      )}
      {query.hasNextPage ? <Button variant="ghost" block disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>{query.isFetchingNextPage ? 'Loading' : 'Show more'}</Button> : rows.length > 0 ? <p className="muted imp-hint" style={{ textAlign: 'center' }}>{plural(total, 'row')}</p> : null}
    </div>
  );
}

function PreviewStep({ data, onChangeMapping, onCommitted, onBack }) {
  const { summary } = data;
  const importId = data.import.public_id;
  const [selection, setSelection] = useState('valid_only');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const commit = useMutation({
    mutationFn: () => commitImport(importId, { selection }),
    onSuccess: (res) => onCommitted(res),
    onError: (e) => setError(e.message),
  });
  const ready = summary.ok + summary.warning;
  async function errorsFile() {
    setBusy('errors'); setError('');
    try { await downloadResult(importId, 'errors.csv'); } catch (e) { setError(e.message); } finally { setBusy(''); }
  }
  return (
    <div className="stack imp-stack">
      <Card title="Preview" action={<span className="muted imp-file wrap-any">{data.import.original_filename}</span>}>
        <div className="stack imp-form">
          <SummaryTiles summary={summary} mode={data.import.mode} />
          {summary.error > 0 ? (
            <div className="notice amber"><strong>{plural(summary.error, 'row has', 'rows have')} errors</strong><span>They are skipped. Fix them in the file and upload again, or import the rest now.</span></div>
          ) : null}
          <div className="row imp-wrap">
            <Button variant="ghost" onClick={onChangeMapping}>Change columns</Button>
            {summary.error + summary.warning > 0 ? <Button variant="ghost" disabled={busy === 'errors'} onClick={errorsFile}><Icon name="download" size={18} /><span>Download errors</span></Button> : null}
          </div>
        </div>
      </Card>
      <Card title="Rows"><RowsTable importId={importId} refreshKey={summary.ok + summary.warning + summary.error} /></Card>
      <Card title="Import">
        <div className="stack imp-form">
          {summary.error > 0 ? (
            <Segment items={[{ key: 'valid_only', label: 'Import the ready rows' }, { key: 'strict', label: 'Stop if any row has an error' }]} value={selection} onChange={setSelection} label="What to do about errors" />
          ) : null}
          <p className="muted">Nothing is saved until you press Import. Importing the same file again will not duplicate anything.</p>
          {error ? <p className="field-error" role="alert">{error}</p> : null}
          <div className="row imp-wrap">
            <Button disabled={commit.isPending || ready === 0 || (selection === 'strict' && summary.error > 0)} onClick={() => { setError(''); commit.mutate(); }}>
              {commit.isPending ? 'Importing' : `Import ${plural(ready, 'row')}`}
            </Button>
            <Button variant="ghost" disabled={commit.isPending} onClick={onBack}>Upload a different file</Button>
          </div>
        </div>
      </Card>
    </div>
  );
}

function UndoDialog({ importId, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const undo = useMutation({
    mutationFn: () => reverseImport(importId, reason.trim()),
    onSuccess: (res) => { onDone(res); onClose(); },
    onError: (e) => setError(e.message),
  });
  return (
    <Dialog title="Undo this import?" onClose={onClose} busy={undo.isPending}>
      <div className="stack imp-form">
        <p className="muted">This removes the floors, rooms, beds, tenants and tenancies this import created. Things that were already there are never touched. It is only possible while no real payment has been recorded.</p>
        <Field label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={255} placeholder="For example: wrong file" />
        {error ? <p className="field-error" role="alert">{error}</p> : null}
        <div className="row imp-wrap">
          <Button className="danger" disabled={undo.isPending || !reason.trim()} onClick={() => { setError(''); undo.mutate(); }}>{undo.isPending ? 'Undoing' : 'Undo import'}</Button>
          <Button variant="ghost" disabled={undo.isPending} onClick={onClose}>Keep it</Button>
        </div>
      </div>
    </Dialog>
  );
}

function ResultStep({ imp, counts, rowsFailed, onUndone, onAgain }) {
  const queryClient = useQueryClient();
  const [undo, setUndo] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const committed = imp.status === 'committed';
  const reversed = imp.status === 'reversed';
  const c = counts || imp.created_counts;
  async function file(kind) {
    setBusy(kind); setError('');
    try { await downloadResult(imp.public_id, kind); } catch (e) { setError(e.message); } finally { setBusy(''); }
  }
  const lines = c ? [
    ['Floors', c.floors], ['Rooms', c.rooms], ['Beds', c.beds], ['Tenants', c.tenants], ['Tenancies', c.tenancies],
  ] : [];
  return (
    <div className="stack imp-stack">
      <Card title={reversed ? 'Import undone' : 'Import finished'}>
        <div className="stack imp-form">
          {reversed ? <div className="notice blue"><strong>This import was undone.</strong><span>What it created has been removed.</span></div> : (
            <div className="notice blue"><strong>{committed ? 'Your data is in.' : 'This import did not finish.'}</strong><span>Open the result file to see the id of every floor, room, bed, tenant and tenancy.</span></div>
          )}
          {c && !reversed ? (
            <table className="imp-counts" aria-label="What was created">
              <thead><tr><th scope="col">&nbsp;</th><th scope="col">Created</th><th scope="col">Already there</th></tr></thead>
              <tbody>{lines.map(([label, v]) => <tr key={label}><th scope="row">{label}</th><td className="num">{v.created}</td><td className="num">{v.matched}</td></tr>)}</tbody>
            </table>
          ) : null}
          {c && !reversed && (c.opening_deposits > 0 || c.opening_dues > 0) ? <p className="muted">Opening balances: {plural(c.opening_deposits, 'deposit')} held and {plural(c.opening_dues, 'due', 'dues')} added, labelled "Opening balance, before CrawlUP". They have no receipt.</p> : null}
          {rowsFailed > 0 ? <div className="notice amber"><strong>{plural(rowsFailed, 'row')} could not be imported</strong><span>Download the errors, fix them and upload again. Rows already imported are not repeated.</span></div> : null}
          {error ? <p className="field-error" role="alert">{error}</p> : null}
          <div className="row imp-wrap">
            {!reversed ? <Link className="btn" to="/tenants">See the tenants</Link> : null}
            <Button variant="ghost" disabled={Boolean(busy)} onClick={() => file('result.csv')}><Icon name="download" size={18} /><span>Download result (CSV)</span></Button>
            <Button variant="ghost" disabled={Boolean(busy)} onClick={() => file('result.xlsx')}><Icon name="download" size={18} /><span>Excel</span></Button>
            {rowsFailed > 0 ? <Button variant="ghost" disabled={Boolean(busy)} onClick={() => file('errors.csv')}><span>Download errors</span></Button> : null}
          </div>
        </div>
      </Card>
      <Card title="More">
        <div className="row imp-wrap">
          {committed ? <Button variant="ghost" className="danger-text" onClick={() => setUndo(true)}>Undo this import</Button> : null}
          <Button variant="ghost" onClick={onAgain}>Import another file</Button>
        </div>
      </Card>
      {undo ? <UndoDialog importId={imp.public_id} onClose={() => setUndo(false)} onDone={(res) => { queryClient.invalidateQueries(); onUndone(res); }} /> : null}
    </div>
  );
}

export default function ImportTenants() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { properties, selected } = useSelectedProperty();
  const split = useMediaQuery('(min-width: 1024px)');
  const [step, setStep] = useState(1);
  const [propertyId, setPropertyId] = useState('');
  const [mode, setMode] = useState('full');
  const [onExisting, setOnExisting] = useState('skip');
  const [data, setData] = useState(null);
  const [mapEdit, setMapEdit] = useState(false);
  const [done, setDone] = useState(null);
  const [mapError, setMapError] = useState('');
  const batchParam = params.get('batch');

  useEffect(() => {
    if (!propertyId && properties.length > 0) setPropertyId(selected ? selected.public_id : properties[0].public_id);
  }, [properties, selected, propertyId]);

  const resume = useQuery({ queryKey: ['import', batchParam], queryFn: () => getImport(batchParam), enabled: Boolean(batchParam) && !data && !done });
  useEffect(() => {
    if (!resume.data || data || done) return;
    const imp = resume.data.import;
    if (imp.status === 'draft') { setData(resume.data); setMode(imp.mode); setStep(resume.data.mapping.needs_mapping ? 2 : 3); setMapEdit(resume.data.mapping.needs_mapping); }
    else { setDone({ import: imp, counts: imp.created_counts, rowsFailed: 0 }); setStep(4); }
  }, [resume.data, data, done]);

  const mapping = useMutation({
    mutationFn: ({ draft, remember }) => saveMapping(data.import.public_id, Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, v || null])), remember),
    onSuccess: (res) => { setMapError(''); setData(res); if (!res.mapping.needs_mapping) { setMapEdit(false); setStep(3); } },
    onError: (e) => setMapError(e.message),
  });

  if (!user || user.role !== 'owner') {
    return (
      <AppShell nav={false}>
        <EmptyState icon="lock" title="Owner only" text="Only the owner of the account can import tenants." action={<Button onClick={() => navigate('/tenants')}>Back to tenants</Button>} />
      </AppShell>
    );
  }

  function uploaded(res) {
    setData(res);
    setParams({ batch: res.import.public_id }, { replace: true });
    setMapEdit(res.mapping.needs_mapping);
    setStep(res.mapping.needs_mapping ? 2 : 3);
  }

  function reset() {
    setData(null); setDone(null); setMapEdit(false); setParams({}, { replace: true }); setStep(1);
  }

  const header = <PageHeader title="Import tenants" eyebrow={selected ? selected.name : 'From a file'} onBack={() => navigate('/tenants')} />;
  if (batchParam && resume.isPending && !data && !done) return <AppShell>{header}<ScreenSkeleton /></AppShell>;
  if (batchParam && resume.isError && !data && !done) return <AppShell>{header}<ErrorState title="Import not found" error={resume.error} onRetry={() => reset()} /></AppShell>;

  let body;
  if (step === 4 && done) {
    body = <ResultStep imp={done.import} counts={done.counts} rowsFailed={done.rowsFailed} onUndone={(res) => setDone({ ...done, import: res.import, counts: null })} onAgain={reset} />;
  } else if (step >= 2 && data && (step === 3 && !mapEdit)) {
    body = <PreviewStep data={data} onChangeMapping={() => { setMapEdit(true); setStep(2); }} onBack={reset} onCommitted={(res) => { queryClient.invalidateQueries(); setDone({ import: res.import, counts: res.counts, rowsFailed: res.rows_failed }); setStep(4); }} />;
  } else if (step === 2 && data && mapEdit) {
    body = <MappingCard key={data.import.public_id + JSON.stringify(data.mapping.columns.map((c) => c.field))} data={data} saving={mapping.isPending} error={mapError} onSave={(draft, remember) => mapping.mutate({ draft, remember })} onSkip={() => { setMapEdit(false); setStep(3); }} />;
  } else if (step === 2) {
    body = <UploadStep propertyId={propertyId} mode={mode} onExisting={onExisting} onUploaded={uploaded} onBack={() => setStep(1)} />;
  } else {
    body = <SetupStep properties={properties} propertyId={propertyId} setPropertyId={setPropertyId} mode={mode} setMode={setMode} onExisting={onExisting} setOnExisting={setOnExisting} onNext={() => setStep(2)} />;
  }

  return (
    <AppShell>
      {header}
      <p className="muted imp-hint wrap-any">This imports tenants. To import properties or rooms from a file, <Link to="/import">see all imports</Link>.</p>
      <StepBar step={step} />
      <div className={`imp-layout${split ? ' split' : ''}`}>
        <div className="imp-main">{body}</div>
        <aside className="imp-side"><HowItWorks /></aside>
      </div>
    </AppShell>
  );
}
