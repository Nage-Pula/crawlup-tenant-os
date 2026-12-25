import { useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { exportMessages, getMessageStats, listMessages } from '../api/whatsappBsp.js';
import { formatIstDay, formatIstTime } from '../lib/datetime.js';
import Card from './Card.jsx';
import Button from './Button.jsx';
import Field from './Field.jsx';
import EmptyState from './EmptyState.jsx';
import ErrorState from './ErrorState.jsx';
import { ScreenSkeleton } from './Spinner.jsx';

const STATUS = { queued: 'Queued', sent: 'Sent', delivered: 'Delivered', read: 'Read', failed: 'Failed' };
const when = (t) => (t ? `${formatIstDay(t)}, ${formatIstTime(t)}` : '');

export default function ReportsTab() {
  const [filters, setFilters] = useState({ status: '', from: '', to: '', q: '' });
  const [error, setError] = useState('');
  const set = (k) => (e) => setFilters({ ...filters, [k]: e.target.value });
  const stats = useQuery({ queryKey: ['wa-message-stats', filters.from, filters.to, filters.q], queryFn: () => getMessageStats({ from: filters.from, to: filters.to, q: filters.q }), refetchInterval: 15000 });
  const rows = useInfiniteQuery({
    queryKey: ['wa-messages', filters],
    queryFn: ({ pageParam }) => listMessages({ ...filters, before: pageParam }),
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor || undefined,
    refetchInterval: 15000,
  });
  const items = rows.data ? rows.data.pages.flatMap((p) => p.items) : [];
  const s = stats.data;
  const kpis = [['Total sent', s ? s.total_sent : '…'], ['Delivered', s ? `${s.delivered_percent}%` : '…'], ['Read', s ? `${s.read_percent}%` : '…'], ['Failed', s ? s.failed : '…']];
  return (
    <div className="stack">
      <div className="wh-kpis">{kpis.map(([label, value]) => <div key={label} className="kpi"><div className="value">{value}</div><div className="label">{label}</div></div>)}</div>
      <Card title="Filter">
        <div className="stack">
          <Field label="Status">{(p) => <select {...p} className="input" value={filters.status} onChange={set('status')}><option value="">All</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>}</Field>
          <Field label="From" type="date" value={filters.from} onChange={set('from')} />
          <Field label="To" type="date" value={filters.to} onChange={set('to')} />
          <Field label="Phone or template" value={filters.q} onChange={set('q')} maxLength={60} />
          {error ? <div className="inline-error" role="alert">{error}</div> : null}
          <div className="of-actions"><Button variant="ghost" onClick={async () => { setError(''); try { await exportMessages(filters); } catch (e) { setError(e.message); } }}>Export CSV</Button></div>
        </div>
      </Card>
      {rows.isPending ? <ScreenSkeleton /> : rows.isError ? <ErrorState error={rows.error} onRetry={() => rows.refetch()} /> : items.length === 0 ? <EmptyState icon="message" title="No messages" text="Messages sent through the API or from your own number appear here." /> : (
        <Card title="Messages">
          <ul className="wh-history">
            {items.map((m) => (
              <li key={m.public_id}>
                <div className="wh-hrow"><strong>+{m.recipient_phone}</strong><span className={`occ-chip ${m.status === 'failed' || m.status === 'queued' ? 'vacant' : 'occupied'}`}>{STATUS[m.status]}</span></div>
                <span className="muted wh-small wrap-any">{m.template_name || m.type}{m.category ? ` · ${m.category}` : ''} · {m.source === 'api' ? 'API' : 'App'} · {when(m.created_at)}</span>
                {m.delivered_at || m.read_at ? <span className="muted wh-small">{m.delivered_at ? `Delivered ${when(m.delivered_at)}` : ''}{m.read_at ? ` · Read ${when(m.read_at)}` : ''}</span> : null}
                {m.status === 'failed' ? <span className="field-error wrap-any">{m.error_code ? `${m.error_code}: ` : ''}{m.error_reason}</span> : null}
              </li>
            ))}
          </ul>
          {rows.hasNextPage ? <div className="of-actions"><Button variant="ghost" disabled={rows.isFetchingNextPage} onClick={() => rows.fetchNextPage()}>Show more</Button></div> : null}
        </Card>
      )}
    </div>
  );
}
