import { trackFeature } from '../lib/pxTracker.js';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { listSystemLogs } from '../api/rent.js';
import { formatIstDate, formatIstTime } from '../lib/datetime.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Chip from '../components/Chip.jsx';
import ChipRow from '../components/ChipRow.jsx';
import Icon from '../components/Icon.jsx';
import Button from '../components/Button.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { Dialog } from '../components/Dialog.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const LEVELS = ['info', 'warn', 'error', 'critical'];
const SOURCES = ['api', 'auth', 'ocr', 'whatsapp', 'import', 'billing', 'system'];
const PAGE = 25;
const LEVEL_BADGE = { info: 'paid', warn: 'pending', error: 'overdue', critical: 'overdue' };

function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

const istStamp = (iso) => `${formatIstDate(iso)}, ${formatIstTime(iso)} IST`;

function save(name, type, text) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const csvCell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula guard
  return `"${s.replace(/"/g, '""')}"`;
};

function toCsv(items) {
  const cols = ['created_at_ist', 'level', 'source', 'event_code', 'message', 'http_method', 'route_path', 'status_code', 'duration_ms', 'request_id', 'metadata'];
  const rows = items.map((r) => [istStamp(r.created_at), r.level, r.source, r.event_code, r.message, r.http_method, r.route_path, r.status_code, r.duration_ms, r.request_id, r.metadata ? JSON.stringify(r.metadata) : '']);
  return [cols, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
}

function Detail({ item, onClose }) {
  return (
    <Dialog title={item.event_code} onClose={onClose}>
      <p className="s wrap-any">{item.message}</p>
      <pre className="wrap-any" style={{ whiteSpace: 'pre-wrap', fontSize: 12, background: 'var(--surface-2, #f4f4f5)', padding: 12, borderRadius: 8, maxHeight: '45vh', overflow: 'auto' }}>
        {JSON.stringify({
          request_id: item.request_id, time_ist: istStamp(item.created_at), level: item.level, source: item.source,
          http: item.http_method ? `${item.http_method} ${item.route_path} -> ${item.status_code}` : undefined,
          duration_ms: item.duration_ms, metadata: item.metadata,
        }, null, 2)}
      </pre>
      <Button variant="ghost" block onClick={() => save(`log-${item.id}.json`, 'application/json', JSON.stringify(item, null, 2))}>Download this event (JSON)</Button>
    </Dialog>
  );
}

export default function SystemLogs() {
  useEffect(() => { trackFeature('system_logs_viewed'); }, []);
  const [level, setLevel] = useState('');
  const [source, setSource] = useState('');
  const [search, setSearch] = useState('');
  const [range, setRange] = useState({ from: '', to: '' });
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);
  const q = useDebounced(search.trim());

  useEffect(() => { setPage(1); }, [level, source, q, range.from, range.to]);

  const params = { level, source, search: q, from: range.from || undefined, to: range.to || undefined };
  const query = useQuery({
    queryKey: ['system-logs', params, page],
    queryFn: () => listSystemLogs({ ...params, page, limit: PAGE }),
    placeholderData: (prev) => prev,
  });
  const data = query.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE)) : 1;

  const exportAll = async (kind) => {
    const all = await listSystemLogs({ ...params, page: 1, limit: 200 });
    if (kind === 'csv') save('system-logs.csv', 'text/csv', toCsv(all.items));
    else save('system-logs.json', 'application/json', JSON.stringify(all.items, null, 2));
  };

  return (
    <AppShell>
      <PageHeader eyebrow="Monitoring" title="System logs" />
      {data ? (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }} aria-label="Counts by level">
          {LEVELS.map((l) => <span key={l} className={`badge ${LEVEL_BADGE[l]}`}>{l}: {data.counts[l]}</span>)}
        </div>
      ) : null}

      <div className="act-filters">
        <div className="search-row">
          <Icon name="search" size={18} />
          <input className="input" type="search" aria-label="Search the logs" placeholder="Search message, code, route or request id" maxLength={100} value={search} onChange={(e) => setSearch(e.target.value)} autoComplete="off" />
        </div>
        <ChipRow role="group" aria-label="Level">
          <Chip active={level === ''} onClick={() => setLevel('')}>All levels</Chip>
          {LEVELS.map((l) => <Chip key={l} active={level === l} onClick={() => setLevel(l)}>{l}</Chip>)}
        </ChipRow>
        <ChipRow role="group" aria-label="Source">
          <Chip active={source === ''} onClick={() => setSource('')}>All sources</Chip>
          {SOURCES.map((s) => <Chip key={s} active={source === s} onClick={() => setSource(s)}>{s}</Chip>)}
        </ChipRow>
        <div className="act-dates">
          <div className="field"><label htmlFor="sl-from">From</label><input id="sl-from" className="input" type="date" max={range.to || undefined} value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></div>
          <div className="field"><label htmlFor="sl-to">To</label><input id="sl-to" className="input" type="date" min={range.from || undefined} value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></div>
        </div>
      </div>

      {query.isPending ? <ScreenSkeleton /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : data.items.length === 0 ? (
        <EmptyState icon="check" title="No events" text="Nothing matches these filters." />
      ) : (
        <>
          <div className="list-card">
            {data.items.map((r) => (
              <button type="button" className="list-row" key={r.id} onClick={() => setOpen(r)} style={{ alignItems: 'flex-start', padding: '12px 0', width: '100%', textAlign: 'left', background: 'none', border: 0 }}>
                <div className="grow">
                  <span className="t wrap-any"><span className={`badge ${LEVEL_BADGE[r.level]}`}>{r.level}</span> {r.source} · {r.event_code}</span>
                  <span className="s wrap-any">{r.message}</span>
                  {r.http_method ? <span className="s wrap-any">{r.http_method} {r.route_path}{r.status_code ? ` · ${r.status_code}` : ''}</span> : null}
                </div>
                <span className="s" style={{ flex: 'none', fontSize: 12, color: 'var(--muted)' }}>{formatIstDate(r.created_at)}<br />{formatIstTime(r.created_at)}</span>
              </button>
            ))}
          </div>
          <div className="row between" style={{ marginTop: 12 }}>
            <Button variant="ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>Newer</Button>
            <span className="s">Page {page} of {pages} · {data.total} events</span>
            <Button variant="ghost" disabled={page >= pages} onClick={() => setPage(page + 1)}>Older</Button>
          </div>
        </>
      )}

      <div className="row" style={{ gap: 8, marginTop: 16 }}>
        <Button variant="ghost" onClick={() => exportAll('csv')}>Export CSV</Button>
        <Button variant="ghost" onClick={() => exportAll('json')}>Export JSON</Button>
      </div>
      <p className="s" style={{ marginTop: 8 }}>Exports the latest 200 events that match the filters. Secrets are removed before an event is stored.</p>
      {open ? <Detail item={open} onClose={() => setOpen(null)} /> : null}
    </AppShell>
  );
}
