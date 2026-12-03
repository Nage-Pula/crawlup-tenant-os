import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getRequest, listRequests, replyRequest, setRequestStatus } from '../api/requests.js';
import { getBlob } from '../api/client.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { formatIstDay, formatIstTime } from '../lib/datetime.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Badge from '../components/Badge.jsx';
import Button from '../components/Button.jsx';
import Chip from '../components/Chip.jsx';
import ChipRow from '../components/ChipRow.jsx';
import Field from '../components/Field.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const TABS = [
  { key: 'open', label: 'Open' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'resolved', label: 'Resolved' },
  { key: 'closed', label: 'Closed' },
];
const TYPE = { maintenance: 'Maintenance', complaint: 'Complaint', question: 'Question', other: 'Other' };
const STATUS_NAME = { open: 'Open', in_progress: 'In progress', resolved: 'Resolved', closed: 'Closed' };

function Photo({ id }) {
  const [url, setUrl] = useState(null);
  const [failed, setFailed] = useState(false);
  async function load() {
    try { setUrl(URL.createObjectURL(await getBlob(`/requests/${id}/photo`))); } catch { setFailed(true); }
  }
  if (url) return <img src={url} alt="Photo sent by the tenant" style={{ maxWidth: '100%', borderRadius: 12 }} />;
  return <Button variant="ghost" onClick={load}>{failed ? 'Photo not available' : 'Show photo'}</Button>;
}

function Detail({ id }) {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['request', id], queryFn: () => getRequest(id) });
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const refresh = () => { qc.invalidateQueries({ queryKey: ['request', id] }); qc.invalidateQueries({ queryKey: ['requests'] }); };
  const reply = useMutation({ mutationFn: () => replyRequest(id, text.trim()), onSuccess: () => { setText(''); setError(''); refresh(); }, onError: (e) => setError(e.message) });
  const status = useMutation({ mutationFn: (s) => setRequestStatus(id, s, note.trim()), onSuccess: () => { setNote(''); setError(''); refresh(); }, onError: (e) => setError(e.message) });
  if (query.isPending) return <ScreenSkeleton />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  const { request: r, messages } = query.data;
  return (
    <Card title={`${TYPE[r.type]} from ${r.tenant.name}`}>
      <div className="stack" style={{ gap: 12 }}>
        <span className="muted wrap-any">{r.property.name}, {r.unit_label}</span>
        <Badge>{STATUS_NAME[r.status]}</Badge>
        {r.has_photo ? <Photo id={r.public_id} /> : null}
        <div className="stack" style={{ gap: 8 }}>
          {messages.map((m) => (
            <div key={m.public_id} className="list-row">
              <div className="grow">
                <span className="t wrap-any">{m.body}</span>
                <span className="s">{m.from === 'tenant' ? r.tenant.name : m.from === 'staff' ? 'Staff' : 'Host'}, {formatIstDay(m.created_at)} {formatIstTime(m.created_at)}</span>
              </div>
            </div>
          ))}
        </div>
        {r.status !== 'closed' ? (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); if (text.trim()) reply.mutate(); }}>
            <Field label="Reply">{(a) => <textarea {...a} className="input" rows={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />}</Field>
            <Button type="submit" disabled={reply.isPending || !text.trim()}>{reply.isPending ? 'Sending' : 'Send reply'}</Button>
          </form>
        ) : null}
        <Field label="Note with the status (optional)" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        <ChipRow role="group" aria-label="Change status">
          {TABS.filter((t) => t.key !== r.status).map((t) => (
            <Chip key={t.key} disabled={status.isPending} onClick={() => status.mutate(t.key)}>Mark {t.label.toLowerCase()}</Chip>
          ))}
        </ChipRow>
        {error ? <span className="field-error" role="alert">{error}</span> : null}
      </div>
    </Card>
  );
}

// The Requests inbox: what tenants send from the renter app. Owner and staff can answer.
export default function Requests() {
  const { scope } = useSelectedProperty();
  const [tab, setTab] = useState('open');
  const [openId, setOpenId] = useState(null);
  const query = useQuery({ queryKey: ['requests', tab, scope], queryFn: () => listRequests({ status: tab, property_id: scope && scope !== 'all' ? scope : undefined }), enabled: Boolean(scope) });
  const items = query.data ? query.data.items : [];
  return (
    <AppShell>
      <PageHeader eyebrow="Tenants" title="Requests" />
      <ChipRow role="tablist" aria-label="Status">
        {TABS.map((t) => <Chip key={t.key} active={tab === t.key} onClick={() => { setTab(t.key); setOpenId(null); }}>{t.label}</Chip>)}
      </ChipRow>
      <div className="split-pane" style={{ display: 'grid', gap: 16 }}>
        <div className="stack">
          {query.isPending ? <ScreenSkeleton /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : items.length === 0 ? (
            <EmptyState icon="message" title="No requests here" text="Requests that tenants send from the renter app show up here." />
          ) : items.map((r) => (
            <button type="button" key={r.public_id} className="list-row" style={{ textAlign: 'left', width: '100%' }} aria-pressed={openId === r.public_id} onClick={() => setOpenId(r.public_id)}>
              <div className="grow">
                <span className="t wrap-any">{TYPE[r.type]}: {r.body.slice(0, 80)}</span>
                <span className="s wrap-any">{r.tenant.name}, {r.unit_label}, {formatIstDay(r.created_at)}</span>
              </div>
              <Badge>{STATUS_NAME[r.status]}</Badge>
            </button>
          ))}
        </div>
        {openId ? <Detail key={openId} id={openId} /> : null}
      </div>
    </AppShell>
  );
}
