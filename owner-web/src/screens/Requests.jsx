import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createTicket, getRequest, listRequests, replyRequest, setRequestStatus } from '../api/requests.js';
import { listTenants } from '../api/rent.js';
import { getBlob } from '../api/client.js';
import { useAuth } from '../state/AuthContext.jsx';
import Icon from '../components/Icon.jsx';
import DeleteRecordDialog from '../components/DeleteRecord.jsx';
import { deleteTicket } from '../api/records.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { formatIstDay, formatIstTime } from '../lib/datetime.js';
import { PRIORITIES, slaPill } from '../lib/ticket.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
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
const TYPES = { maintenance: 'Maintenance', complaint: 'Complaint', question: 'Question', other: 'Other' };
const STATUS_NAME = { open: 'Open', in_progress: 'In progress', resolved: 'Resolved', closed: 'Closed' };

// One clock for every pill on the screen: the SLA countdown moves without a refetch.
function useNow(ms = 30000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

function SlaPill({ ticket, now }) {
  const p = slaPill(ticket, now);
  return <span className={`tk-sla ${p.tone}`}>{p.text}</span>;
}

// The ticket head, the same on the card and on the detail: code badge, priority, bold summary, description under it, tenant and room chip, SLA pill.
function TicketHead({ r, now, clamp = false }) {
  const p = (r.priority || 'P2').toLowerCase();
  return (
    <>
      <div className="tk-top">
        <span className="tk-code">{r.ticket_code}</span>
        <span className={`tk-prio-tag ${p}`}>{r.priority}</span>
        <SlaPill ticket={r} now={now} />
      </div>
      {clamp ? <span className="tk-summary">{r.summary}</span> : <h3 className="tk-summary">{r.summary}</h3>}
      {r.description ? (clamp ? <span className="tk-desc">{r.description}</span> : <p className="tk-desc">{r.description}</p>) : null}
      <div className="tk-meta">
        <span className="tk-chip">{r.tenant.name} · {r.unit_label}</span>
        <span className="tk-status">{TYPES[r.type]} · {STATUS_NAME[r.status]}</span>
      </div>
    </>
  );
}

function Photo({ id }) {
  const [url, setUrl] = useState(null);
  const [failed, setFailed] = useState(false);
  async function load() {
    try { setUrl(URL.createObjectURL(await getBlob(`/requests/${id}/photo`))); } catch { setFailed(true); }
  }
  if (url) return <img src={url} alt="Photo sent by the tenant" style={{ maxWidth: '100%', borderRadius: 12 }} />;
  return <Button variant="ghost" onClick={load}>{failed ? 'Photo not available' : 'Show photo'}</Button>;
}

// The ticket creation card: summary (heading), description (below), priority pills with their SLA, and the tenant (with the room) it is for.
function NewTicket({ scope, onDone, onCancel }) {
  const qc = useQueryClient();
  const [summary, setSummary] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState('P2');
  const [tenancy, setTenancy] = useState('');
  const [error, setError] = useState('');
  const tenants = useQuery({ queryKey: ['ticket-tenants', scope], queryFn: () => listTenants({ status: 'active', limit: 100, property_id: scope && scope !== 'all' ? scope : undefined }), enabled: Boolean(scope) });
  const options = (tenants.data ? tenants.data.items : []).filter((t) => t.current_tenancy);
  const create = useMutation({
    mutationFn: () => createTicket({ tenancy_id: tenancy, summary: summary.trim(), ...(description.trim() ? { description: description.trim() } : {}), priority, type: 'maintenance' }),
    onSuccess: (data) => { qc.invalidateQueries({ queryKey: ['requests'] }); qc.invalidateQueries({ queryKey: ['requests-count'] }); onDone(data.request.public_id); },
    onError: (e) => setError(e.message),
  });
  const ready = summary.trim() && tenancy && !create.isPending;
  return (
    <div className="tk-new">
      <form className="tk-new-inner" onSubmit={(e) => { e.preventDefault(); setError(''); if (ready) create.mutate(); }}>
        <h2>New ticket</h2>
        <Field label="Issue summary" placeholder="e.g. Bathroom tap is leaking" maxLength={120} value={summary} onChange={(e) => setSummary(e.target.value)} autoComplete="off" required />
        <Field label="Description (optional)">{(a) => <textarea {...a} className="input" rows={4} maxLength={1000} placeholder="What is wrong, since when, anything the tenant said" value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
        <span className="tk-counter" aria-hidden="true">{description.length}/1000</span>
        <fieldset className="tk-prio">
          <legend>Priority</legend>
          {PRIORITIES.map((p) => (
            <label key={p.key} className={p.key.toLowerCase()}>
              <input type="radio" name="priority" value={p.key} checked={priority === p.key} onChange={() => setPriority(p.key)} />
              <strong>{p.key} {p.name}</strong>
              <span>Answer within {p.hours}h</span>
            </label>
          ))}
        </fieldset>
        <Field label="Tenant and room">
          {(a) => (
            <select {...a} className="input" value={tenancy} onChange={(e) => setTenancy(e.target.value)} required>
              <option value="">{tenants.isPending ? 'Loading tenants' : options.length ? 'Choose a tenant' : 'No active tenants here'}</option>
              {options.map((t) => <option key={t.current_tenancy.public_id} value={t.current_tenancy.public_id}>{t.name} · {t.current_tenancy.unit.label}</option>)}
            </select>
          )}
        </Field>
        {tenants.isError ? <span className="field-error" role="alert">Could not load tenants. {tenants.error && tenants.error.message}</span> : null}
        {error ? <span className="field-error" role="alert">{error}</span> : null}
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Button type="submit" disabled={!ready}>{create.isPending ? 'Creating' : 'Create ticket'}</Button>
          <Button type="button" variant="ghost" onClick={onCancel} disabled={create.isPending}>Cancel</Button>
        </div>
      </form>
    </div>
  );
}

function Detail({ id, now, onGone }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const owner = Boolean(user && user.role === 'owner');
  const [deleting, setDeleting] = useState(false);
  const query = useQuery({ queryKey: ['request', id], queryFn: () => getRequest(id), refetchInterval: 15000 });
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const chatEnd = useRef(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['request', id] }); qc.invalidateQueries({ queryKey: ['requests'] }); qc.invalidateQueries({ queryKey: ['requests-count'] }); };
  const reply = useMutation({ mutationFn: () => replyRequest(id, text.trim()), onSuccess: () => { setText(''); setError(''); refresh(); }, onError: (e) => setError(e.message) });
  const status = useMutation({ mutationFn: (s) => setRequestStatus(id, s, note.trim()), onSuccess: () => { setNote(''); setError(''); refresh(); }, onError: (e) => setError(e.message) });
  const count = query.data && Array.isArray(query.data.messages) ? query.data.messages.length : 0;
  useEffect(() => { if (chatEnd.current && chatEnd.current.scrollIntoView) chatEnd.current.scrollIntoView({ block: 'nearest' }); }, [count]);
  if (query.isPending) return <ScreenSkeleton />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  const { request: r, messages } = query.data;
  const send = () => { if (text.trim() && !reply.isPending) reply.mutate(); };
  return (
    <section className="tk-detail" aria-label={`Ticket ${r.ticket_code}`}>
      <TicketHead r={r} now={now} />
      <span className="muted wrap-any">{r.property.name}</span>
      {r.has_photo ? <Photo id={r.public_id} /> : null}
      <div className="tk-chat" role="log" aria-label="Messages">
        {messages.map((m) => {
          const sys = m.kind === 'status';
          const mine = m.from !== 'tenant';
          return (
            <div key={m.public_id} className={`tk-msg${sys ? ' sys' : mine ? ' mine' : ''}`}>
              {m.body}
              {sys ? null : <small>{m.from === 'tenant' ? r.tenant.name : m.from === 'staff' ? 'Staff' : 'Host'} · {formatIstDay(m.created_at)} {formatIstTime(m.created_at)}</small>}
            </div>
          );
        })}
        <div ref={chatEnd} />
      </div>
      {r.status !== 'closed' ? (
        <form className="stack" style={{ gap: 6 }} onSubmit={(e) => { e.preventDefault(); send(); }}>
          <div className="tk-compose">
            <textarea className="input" aria-label="Message" rows={2} maxLength={1000} placeholder="Write a message" value={text} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }} />
            <Button type="submit" disabled={reply.isPending || !text.trim()}>{reply.isPending ? 'Sending' : 'Send'}</Button>
          </div>
          <p className="tk-note">Messages stay in the app. The tenant gets one WhatsApp nudge at most every 30 minutes.</p>
        </form>
      ) : null}
      <Field label="Note with the status (optional)" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      <ChipRow role="group" aria-label="Change status">
        {TABS.filter((t) => t.key !== r.status).map((t) => (
          <Chip key={t.key} disabled={status.isPending} onClick={() => status.mutate(t.key)}>Mark {t.label.toLowerCase()}</Chip>
        ))}
      </ChipRow>
      {error ? <span className="field-error" role="alert">{error}</span> : null}
      {owner ? <button type="button" className="del-link" onClick={() => setDeleting(true)}><Icon name="trash" size={16} />Delete ticket</button> : null}
      {deleting ? (
        <DeleteRecordDialog title={`Delete ticket ${r.ticket_code}?`} confirmLabel="Delete ticket" onClose={(done) => { setDeleting(false); if (done && onGone) onGone(); }}
          run={async (reason) => { await deleteTicket(id, reason); refresh(); }}>
          <p>The ticket and its {r.message_count} {r.message_count === 1 ? 'message' : 'messages'} are removed for good, also from the tenant's app. To keep the history, close it instead.</p>
        </DeleteRecordDialog>
      ) : null}
    </section>
  );
}

// The Requests inbox as tickets: what tenants send from the renter app or WhatsApp, and what the host raises. Owner and staff can answer.
export default function Requests() {
  const { scope } = useSelectedProperty();
  const now = useNow();
  const [tab, setTab] = useState('open');
  const [openId, setOpenId] = useState(null);
  const [creating, setCreating] = useState(false);
  const query = useQuery({ queryKey: ['requests', tab, scope], queryFn: () => listRequests({ status: tab, property_id: scope && scope !== 'all' ? scope : undefined }), enabled: Boolean(scope), refetchInterval: 30000 });
  const items = query.data ? query.data.items : [];
  return (
    <AppShell>
      <PageHeader eyebrow="Tenants" title="Requests" actions={creating ? null : <Button onClick={() => setCreating(true)}>New ticket</Button>} />
      {creating ? <NewTicket scope={scope} onCancel={() => setCreating(false)} onDone={(id) => { setCreating(false); setTab('open'); setOpenId(id); }} /> : null}
      <ChipRow role="tablist" aria-label="Status">
        {TABS.map((t) => <Chip key={t.key} active={tab === t.key} onClick={() => { setTab(t.key); setOpenId(null); }}>{t.label}</Chip>)}
      </ChipRow>
      <div className={`tk-layout${openId ? ' has-detail' : ''}`}>
        <div className="tk-list">
          {query.isPending ? <ScreenSkeleton /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : items.length === 0 ? (
            <EmptyState icon="message" title="No tickets here" text="Requests that tenants send from the renter app or WhatsApp show up here, and you can raise one yourself." />
          ) : items.map((r) => (
            <button type="button" key={r.public_id} className={`tk-card ${(r.priority || 'P2').toLowerCase()}`} aria-pressed={openId === r.public_id} onClick={() => setOpenId(r.public_id)}>
              <TicketHead r={r} now={now} clamp />
              <div className="tk-meta"><span className="tk-status">{formatIstDay(r.created_at)}</span><span className="tk-count">{r.message_count} {r.message_count === 1 ? 'message' : 'messages'}</span></div>
            </button>
          ))}
        </div>
        {openId ? <Detail key={openId} id={openId} now={now} onGone={() => setOpenId(null)} /> : null}
      </div>
    </AppShell>
  );
}
