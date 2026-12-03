import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  commitStructureImport, downloadStructureFile, downloadStructureTemplate, getStructureImport, listStructureRows, saveStructureMapping, uploadStructureImport,
} from '../api/imports.js';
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
import { ScreenSkeleton } from '../components/Spinner.jsx';

// Part 3: the properties import and the rooms import. One screen, two kinds (the route says which). The tenant import is ImportTenants.
const KINDS = {
  properties: {
    title: 'Import properties',
    does: 'Creates properties: name, type, address, unit label, GST and yearly rent increase defaults. One row is one property.',
    how: ['Each row creates one property with its Main Building.', 'A property whose name already exists is left as it is.', 'A GST or increase percentage switches that setting on for the property.', 'Your file is not stored. At most 2000 rows.'],
    noun: 'property', nouns: 'properties',
  },
  rooms: {
    title: 'Import rooms',
    does: 'Creates floors, rooms or units and their beds under the one property you choose. Every row lands in that property.',
    how: ['A new room gets its beds from the sharing type (triple makes 3 beds).', 'Floors that do not exist are created, rooms that already exist are left as they are.', 'Blank rent in a PG or hostel takes the rate card.', 'Your file is not stored. At most 2000 rows.'],
    noun: 'room', nouns: 'rooms',
  },
};
const STEPS = ['Setup', 'Upload', 'Preview', 'Result'];
const FILTERS = [{ key: '', label: 'All' }, { key: 'error', label: 'Errors' }, { key: 'warning', label: 'Warnings' }, { key: 'ok', label: 'Ready' }, { key: 'skipped', label: 'Already there' }];
const TONE = { ok: 'paid', warning: 'pending', error: 'overdue', skipped: '', created: 'paid' };
const LABEL = { ok: 'Ready', warning: 'Warning', error: 'Error', skipped: 'Already there', created: 'Imported' };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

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

function SetupStep({ kind, properties, propertyId, setPropertyId, onNext }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  async function template(format) {
    setError(''); setBusy(format);
    try { await downloadStructureTemplate(kind, propertyId, format); } catch (e) { setError(e.message); } finally { setBusy(''); }
  }
  return (
    <Card title={kind === 'rooms' ? 'Which property?' : 'Start from the template'}>
      <div className="stack imp-form">
        <p className="muted">{KINDS[kind].does}</p>
        {kind === 'rooms' ? (
          <Field label="Property">
            {(p) => (
              <select {...p} className="input" value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
                {properties.map((x) => <option key={x.public_id} value={x.public_id}>{x.name}</option>)}
              </select>
            )}
          </Field>
        ) : null}
        <div className="field">
          <span className="label">Template</span>
          <div className="row imp-wrap">
            <Button variant="ghost" disabled={Boolean(busy) || (kind === 'rooms' && !propertyId)} onClick={() => template('csv')}><Icon name="download" size={18} /><span>{busy === 'csv' ? 'Preparing' : 'Download CSV'}</span></Button>
            <Button variant="ghost" disabled={Boolean(busy) || (kind === 'rooms' && !propertyId)} onClick={() => template('xlsx')}><Icon name="download" size={18} /><span>{busy === 'xlsx' ? 'Preparing' : 'Download Excel'}</span></Button>
          </div>
          <span className="muted imp-hint">{kind === 'rooms' ? 'The template matches the type of the chosen property.' : 'The Excel template has a Help sheet that explains each column.'}</span>
        </div>
        {error ? <p className="field-error" role="alert">{error}</p> : null}
        <Button block onClick={onNext} disabled={kind === 'rooms' && !propertyId}>Continue</Button>
      </div>
    </Card>
  );
}

function UploadStep({ kind, propertyId, onUploaded, onBack }) {
  const [error, setError] = useState('');
  const upload = useMutation({
    mutationFn: (file) => uploadStructureImport(file, { kind, propertyId }),
    onSuccess: (data) => { setError(''); onUploaded(data); },
    onError: (e) => setError(e.message),
  });
  return (
    <Card title="Upload your file">
      <div className="stack imp-form">
        <p className="muted">A CSV, TSV, TXT or Excel (.xlsx) file, up to 2000 rows. Nothing is saved yet: you see a preview first.</p>
        <label className="imp-drop">
          <input type="file" data-testid="import-file" className="sr-only" accept=".csv,.tsv,.txt,.xlsx" disabled={upload.isPending}
            onChange={(e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) upload.mutate(f); }} />
          {upload.isPending ? <span role="status"><span className="spinner small" /> Reading your file</span> : <span><Icon name="plus" size={18} /> Choose a file</span>}
        </label>
        {error ? <div className="notice red" role="alert"><strong>That file could not be used</strong><span>{error}</span></div> : null}
        <Button variant="ghost" onClick={onBack}>Back</Button>
      </div>
    </Card>
  );
}

function MappingCard({ data, onSave, saving, error, onSkip }) {
  const { columns, fields, missing_required: missing, needs_mapping: needs } = data.mapping;
  const [draft, setDraft] = useState(() => Object.fromEntries(columns.map((c) => [c.index, c.field || ''])));
  const used = new Set(Object.values(draft).filter(Boolean));
  const missingNow = fields.filter((f) => f.required && !used.has(f.field)).map((f) => f.field);
  return (
    <Card title={needs ? 'Match your columns' : 'Your columns'}>
      <div className="stack imp-form">
        {needs ? <div className="notice amber"><strong>We could not match every column.</strong><span>Say which column holds {missing.map((m) => m.replace(/_/g, ' ')).join(', ')}.</span></div>
          : <p className="muted">These columns were matched by their names. Change any that are wrong.</p>}
        <div className="imp-map" role="table" aria-label="Column mapping">
          {columns.map((c) => (
            <div className="imp-map-row" role="row" key={c.index}>
              <div role="cell" className="imp-map-src"><strong className="wrap-any">{c.header}</strong><span className="muted wrap-any">{c.sample.length ? c.sample.join(', ') : 'empty'}</span></div>
              <div role="cell">
                <select className="input" aria-label={`Field for column ${c.header}`} value={draft[c.index]} onChange={(e) => setDraft({ ...draft, [c.index]: e.target.value })}>
                  <option value="">Do not import</option>
                  {fields.map((f) => <option key={f.field} value={f.field} disabled={used.has(f.field) && draft[c.index] !== f.field}>{f.field.replace(/_/g, ' ')}{f.required ? ' (required)' : ''}</option>)}
                </select>
              </div>
            </div>
          ))}
        </div>
        {error ? <p className="field-error" role="alert">{error}</p> : null}
        <div className="row imp-wrap">
          <Button disabled={saving || missingNow.length > 0} onClick={() => onSave(draft)}>{saving ? 'Checking' : 'Use this mapping'}</Button>
          {!needs ? <Button variant="ghost" onClick={onSkip}>Keep as it is</Button> : null}
        </div>
        {missingNow.length > 0 ? <span className="muted imp-hint">Still needed: {missingNow.map((m) => m.replace(/_/g, ' ')).join(', ')}</span> : null}
      </div>
    </Card>
  );
}

function RowsTable({ kind, importId, refreshKey }) {
  const [filter, setFilter] = useState('');
  const wide = useMediaQuery('(min-width: 768px)');
  const query = useInfiniteQuery({
    queryKey: ['structure-rows', importId, filter, refreshKey],
    queryFn: ({ pageParam }) => listStructureRows(importId, { status: filter, page: pageParam }),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page * last.page_size < last.total ? last.page + 1 : undefined),
  });
  const rows = query.data ? query.data.pages.flatMap((p) => p.items) : [];
  const total = query.data ? query.data.pages[0].total : 0;
  const what = (r) => (kind === 'rooms' ? [r.floor, r.name].filter(Boolean).join(' / ') : [r.name, r.type].filter(Boolean).join(' / '));
  return (
    <div className="stack">
      <ChipRow role="group" aria-label="Filter rows">{FILTERS.map((x) => <Chip key={x.label} active={filter === x.key} onClick={() => setFilter(x.key)}>{x.label}</Chip>)}</ChipRow>
      {query.isPending ? <ScreenSkeleton /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : rows.length === 0 ? (
        <EmptyState icon="tenants" title="No rows here" text="No row has this status." />
      ) : wide ? (
        <div className="dtable imp-table" role="table" aria-label="Rows of the file" style={{ '--cols': '48px 120px minmax(0, 1fr) minmax(0, 2fr)' }}>
          <div className="dhead" role="row"><span role="columnheader">Row</span><span role="columnheader">Status</span><span role="columnheader">{kind === 'rooms' ? 'Floor and unit' : 'Property'}</span><span role="columnheader">What will happen</span></div>
          {rows.map((r) => (
            <div className="drow" role="row" key={r.row_number}>
              <span role="cell" className="num">{r.row_number}</span>
              <span role="cell"><Badge tone={TONE[r.status]}>{LABEL[r.status]}</Badge></span>
              <span role="cell" className="ellipsis" title={what(r)}>{what(r) || '-'}</span>
              <span role="cell" className="wrap-any imp-msg">{r.messages.length ? r.messages.map((m) => m.text).join('. ') : 'Ready to import'}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="stack" style={{ gap: 10 }}>
          {rows.map((r) => (
            <div className="imp-card" key={r.row_number}>
              <div className="row between"><strong className="wrap-any">{what(r) || `Row ${r.row_number}`}</strong><Badge tone={TONE[r.status]}>{LABEL[r.status]}</Badge></div>
              <span className="muted wrap-any">Row {r.row_number}</span>
              {r.messages.length ? <span className="wrap-any imp-msg">{r.messages.map((m) => m.text).join('. ')}</span> : null}
            </div>
          ))}
        </div>
      )}
      {query.hasNextPage ? <Button variant="ghost" block disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>{query.isFetchingNextPage ? 'Loading' : 'Show more'}</Button> : rows.length > 0 ? <p className="muted imp-hint" style={{ textAlign: 'center' }}>{plural(total, 'row')}</p> : null}
    </div>
  );
}

function PreviewStep({ kind, data, onChangeMapping, onCommitted, onBack }) {
  const { summary } = data;
  const id = data.import.public_id;
  const [selection, setSelection] = useState('valid_only');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const commit = useMutation({ mutationFn: () => commitStructureImport(id, { selection }), onSuccess: onCommitted, onError: (e) => setError(e.message) });
  const ready = summary.ok + summary.warning;
  async function errorsFile() {
    setBusy(true); setError('');
    try { await downloadStructureFile(id, 'errors.csv'); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  const k = KINDS[kind];
  return (
    <div className="stack imp-stack">
      <Card title="Preview" action={<span className="muted imp-file wrap-any">{data.import.original_filename}</span>}>
        <div className="stack imp-form">
          <p className="imp-willcreate"><strong>Will create</strong> {plural(summary.will_create, k.noun, k.nouns)}{summary.will_match > 0 ? `. ${summary.will_match} already there and left as they are.` : ''}</p>
          <div className="imp-tiles" role="group" aria-label="Row results">
            <div className="imp-tile ok"><span className="num">{summary.ok}</span><span>Ready</span></div>
            <div className="imp-tile warn"><span className="num">{summary.warning}</span><span>Warnings</span></div>
            <div className="imp-tile err"><span className="num">{summary.error}</span><span>Errors</span></div>
          </div>
          {summary.error > 0 ? <div className="notice amber"><strong>{plural(summary.error, 'row has', 'rows have')} errors</strong><span>They are skipped. Fix them in the file and upload again, or import the rest now.</span></div> : null}
          <div className="row imp-wrap">
            <Button variant="ghost" onClick={onChangeMapping}>Change columns</Button>
            {summary.error + summary.warning > 0 ? <Button variant="ghost" disabled={busy} onClick={errorsFile}><Icon name="download" size={18} /><span>Download errors</span></Button> : null}
          </div>
        </div>
      </Card>
      <Card title="Rows"><RowsTable kind={kind} importId={id} refreshKey={summary.ok + summary.warning + summary.error + summary.skipped} /></Card>
      <Card title="Import">
        <div className="stack imp-form">
          {summary.error > 0 ? (
            <div className="segmented imp-seg" role="group" aria-label="What to do about errors">
              {[{ key: 'valid_only', label: 'Import the ready rows' }, { key: 'strict', label: 'Stop if any row has an error' }].map((it) => (
                <button key={it.key} type="button" aria-pressed={selection === it.key ? 'true' : 'false'} onClick={() => setSelection(it.key)}>{it.label}</button>
              ))}
            </div>
          ) : null}
          <p className="muted">Nothing is saved until you press Import. Importing the same file again will not duplicate anything.</p>
          {error ? <p className="field-error" role="alert">{error}</p> : null}
          <div className="row imp-wrap">
            <Button disabled={commit.isPending || (ready === 0 && summary.skipped === 0) || (selection === 'strict' && summary.error > 0)} onClick={() => { setError(''); commit.mutate(); }}>
              {commit.isPending ? 'Importing' : ready > 0 ? `Import ${plural(ready, 'row')}` : 'Finish'}
            </Button>
            <Button variant="ghost" disabled={commit.isPending} onClick={onBack}>Upload a different file</Button>
          </div>
        </div>
      </Card>
    </div>
  );
}

function ResultStep({ kind, imp, counts, rowsFailed, onAgain }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const c = counts || imp.counts;
  async function file(name) {
    setBusy(name); setError('');
    try { await downloadStructureFile(imp.public_id, name); } catch (e) { setError(e.message); } finally { setBusy(''); }
  }
  const lines = c ? (kind === 'properties' ? [['Properties', c.properties.created, c.properties.matched]] : [['Floors', c.floors.created, c.floors.matched], ['Rooms', c.rooms.created, c.rooms.matched], ['Beds', c.beds.created, null]]) : [];
  return (
    <div className="stack imp-stack">
      <Card title="Import finished">
        <div className="stack imp-form">
          <div className="notice blue"><strong>{imp.status === 'committed' ? 'Your data is in.' : 'This import did not finish.'}</strong><span>Open the result file to see the id of every {kind === 'properties' ? 'property' : 'floor, room and bed'}.</span></div>
          {c ? (
            <table className="imp-counts" aria-label="What was created">
              <thead><tr><th scope="col">&nbsp;</th><th scope="col">Created</th><th scope="col">Already there</th></tr></thead>
              <tbody>{lines.map(([label, a, b]) => <tr key={label}><th scope="row">{label}</th><td className="num">{a}</td><td className="num">{b === null ? '-' : b}</td></tr>)}</tbody>
            </table>
          ) : null}
          {rowsFailed > 0 ? <div className="notice amber"><strong>{plural(rowsFailed, 'row')} could not be imported</strong><span>Download the errors, fix them and upload again. Rows already imported are not repeated.</span></div> : null}
          {error ? <p className="field-error" role="alert">{error}</p> : null}
          <div className="row imp-wrap">
            <Link className="btn" to={kind === 'properties' ? '/properties/settings' : '/rooms'}>{kind === 'properties' ? 'See properties' : 'See rooms'}</Link>
            <Button variant="ghost" disabled={Boolean(busy)} onClick={() => file('result.csv')}><Icon name="download" size={18} /><span>Download result (CSV)</span></Button>
            <Button variant="ghost" disabled={Boolean(busy)} onClick={() => file('result.xlsx')}><span>Excel</span></Button>
            {rowsFailed > 0 ? <Button variant="ghost" disabled={Boolean(busy)} onClick={() => file('errors.csv')}><span>Download errors</span></Button> : null}
          </div>
        </div>
      </Card>
      <Card title="More"><Button variant="ghost" onClick={onAgain}>Import another file</Button></Card>
    </div>
  );
}

export default function ImportStructure() {
  const { kind } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const { properties, selected } = useSelectedProperty();
  const split = useMediaQuery('(min-width: 1024px)');
  const [step, setStep] = useState(1);
  const [propertyId, setPropertyId] = useState('');
  const [data, setData] = useState(null);
  const [mapEdit, setMapEdit] = useState(false);
  const [done, setDone] = useState(null);
  const [mapError, setMapError] = useState('');
  const batchParam = params.get('batch');
  const k = KINDS[kind];

  useEffect(() => {
    if (!propertyId && properties.length > 0) setPropertyId(selected ? selected.public_id : properties[0].public_id);
  }, [properties, selected, propertyId]);

  const resume = useQuery({ queryKey: ['structure-import', batchParam], queryFn: () => getStructureImport(batchParam), enabled: Boolean(k && batchParam) && !data && !done });
  useEffect(() => {
    if (!resume.data || data || done) return;
    const imp = resume.data.import;
    if (imp.kind !== kind) return;
    if (imp.status === 'draft') { setData(resume.data); setStep(resume.data.mapping.needs_mapping ? 2 : 3); setMapEdit(resume.data.mapping.needs_mapping); } else { setDone({ import: imp, counts: imp.counts, rowsFailed: 0 }); setStep(4); }
  }, [resume.data, data, done, kind]);

  const mapping = useMutation({
    mutationFn: (draft) => saveStructureMapping(data.import.public_id, Object.fromEntries(Object.entries(draft).map(([key, v]) => [key, v || null]))),
    onSuccess: (res) => { setMapError(''); setData(res); if (!res.mapping.needs_mapping) { setMapEdit(false); setStep(3); } },
    onError: (e) => setMapError(e.message),
  });

  if (!k) return <AppShell><EmptyState icon="lock" title="Not found" text="There is no such import." action={<Button onClick={() => navigate('/import')}>All imports</Button>} /></AppShell>;
  if (!user || user.role !== 'owner') {
    return <AppShell nav={false}><EmptyState icon="lock" title="Owner only" text="Only the owner of the account can import." action={<Button onClick={() => navigate('/import')}>Back</Button>} /></AppShell>;
  }

  const header = <PageHeader title={k.title} eyebrow="From a file" onBack={() => navigate('/import')} />;
  if (batchParam && resume.isPending && !data && !done) return <AppShell>{header}<ScreenSkeleton /></AppShell>;
  if (batchParam && resume.isError && !data && !done) return <AppShell>{header}<ErrorState title="Import not found" error={resume.error} onRetry={() => { setParams({}, { replace: true }); }} /></AppShell>;

  function reset() { setData(null); setDone(null); setMapEdit(false); setParams({}, { replace: true }); setStep(1); }

  let body;
  if (step === 4 && done) body = <ResultStep kind={kind} imp={done.import} counts={done.counts} rowsFailed={done.rowsFailed} onAgain={reset} />;
  else if (step === 3 && data && !mapEdit) {
    body = <PreviewStep kind={kind} data={data} onChangeMapping={() => { setMapEdit(true); setStep(2); }} onBack={reset} onCommitted={(res) => { queryClient.invalidateQueries(); setDone({ import: res.import, counts: res.counts, rowsFailed: res.rows_failed }); setStep(4); }} />;
  } else if (step === 2 && data && mapEdit) {
    body = <MappingCard key={data.import.public_id + JSON.stringify(data.mapping.columns.map((c) => c.field))} data={data} saving={mapping.isPending} error={mapError} onSave={(d) => mapping.mutate(d)} onSkip={() => { setMapEdit(false); setStep(3); }} />;
  } else if (step === 2) {
    body = <UploadStep kind={kind} propertyId={propertyId} onBack={() => setStep(1)} onUploaded={(res) => { setData(res); setParams({ batch: res.import.public_id }, { replace: true }); setMapEdit(res.mapping.needs_mapping); setStep(res.mapping.needs_mapping ? 2 : 3); }} />;
  } else body = <SetupStep kind={kind} properties={properties} propertyId={propertyId} setPropertyId={setPropertyId} onNext={() => setStep(2)} />;

  return (
    <AppShell>
      {header}
      <StepBar step={step} />
      <div className={`imp-layout${split ? ' split' : ''}`}>
        <div className="imp-main">{body}</div>
        <aside className="imp-side"><Card title="How it works" className="imp-side-card"><ul className="imp-how">{k.how.map((t) => <li key={t}>{t}</li>)}</ul></Card></aside>
      </div>
    </AppShell>
  );
}
