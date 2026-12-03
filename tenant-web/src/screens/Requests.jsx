import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createRequest, getRequest, listRequests, replyRequest } from '../api/me.js';
import { getBlob } from '../api/client.js';
import { useTenancy } from '../state/useTenancy.jsx';
import { trackFeature } from '../lib/tracker.js';
import { formatIstDay, formatIstTime } from '../lib/datetime.js';
import TenantShell from '../components/TenantShell.jsx';
import Card from '../components/Card.jsx';
import Badge from '../components/Badge.jsx';
import Button from '../components/Button.jsx';
import Chip from '../components/Chip.jsx';
import ChipRow from '../components/ChipRow.jsx';
import Field from '../components/Field.jsx';
import EmptyState from '../components/EmptyState.jsx';
import QueryView from '../components/QueryView.jsx';

const TYPE = { maintenance: 'Maintenance', complaint: 'Complaint', question: 'Question', other: 'Other' };
const STATUS = { open: 'Open', in_progress: 'In progress', resolved: 'Resolved', closed: 'Closed' };

function TextArea({ label, value, onChange }) {
  return <Field label={label}>{(a) => <textarea {...a} className="input" rows={4} maxLength={1000} value={value} onChange={(e) => onChange(e.target.value)} />}</Field>;
}

function NewRequest({ tenancy, onDone }) {
  const qc = useQueryClient();
  const [type, setType] = useState('maintenance');
  const [text, setText] = useState('');
  const [photo, setPhoto] = useState(null);
  const [error, setError] = useState('');
  const make = useMutation({
    mutationFn: () => createRequest(tenancy, { type, text: text.trim(), photo }),
    onSuccess: (res) => { trackFeature('tenant_request_created'); qc.invalidateQueries({ queryKey: ['requests'] }); onDone(res.request.public_id); },
    onError: (err) => setError(err.message),
  });
  return (
    <Card title="New request">
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (text.trim()) { setError(''); make.mutate(); } }}>
        <ChipRow role="group" aria-label="Type">
          {Object.entries(TYPE).map(([k, v]) => <Chip key={k} active={type === k} onClick={() => setType(k)}>{v}</Chip>)}
        </ChipRow>
        <TextArea label="What is the problem or question?" value={text} onChange={setText} />
        <Field label="Photo (optional)" type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setPhoto(e.target.files && e.target.files[0] ? e.target.files[0] : null)} />
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <Button type="submit" block disabled={make.isPending || !text.trim()}>{make.isPending ? 'Sending' : 'Send to my host'}</Button>
      </form>
    </Card>
  );
}

export function Requests() {
  const { tenancy, selected } = useTenancy();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const q = useQuery({ queryKey: ['requests', tenancy], queryFn: () => listRequests(tenancy), enabled: Boolean(tenancy) });
  return (
    <TenantShell title="Requests" eyebrow="Talk to your host">
      {!tenancy ? <p className="muted">No stay yet.</p> : (
        <div className="stack">
          {selected && selected.status === 'active' ? (adding ? <NewRequest tenancy={tenancy} onDone={(id) => navigate(`/requests/${id}`)} /> : <Button onClick={() => setAdding(true)}>New request</Button>) : null}
          <QueryView query={q}>
            {(d) => d.items.length === 0 ? <EmptyState icon="message" title="No requests" text="Report a repair, a complaint or ask a question." /> : (
              <Card>
                <div className="stack" style={{ gap: 0 }}>
                  {d.items.map((r) => (
                    <Link key={r.public_id} to={`/requests/${r.public_id}`} className="list-row" style={{ textDecoration: 'none', color: 'inherit' }}>
                      <div className="grow"><span className="t wrap-any">{TYPE[r.type]}: {r.body.slice(0, 80)}</span><span className="s">{formatIstDay(r.created_at)}, {r.message_count} {r.message_count === 1 ? 'message' : 'messages'}</span></div>
                      <Badge>{STATUS[r.status]}</Badge>
                    </Link>
                  ))}
                </div>
              </Card>
            )}
          </QueryView>
        </div>
      )}
    </TenantShell>
  );
}

function Photo({ id }) {
  const [url, setUrl] = useState(null);
  const [failed, setFailed] = useState(false);
  async function load() { try { setUrl(URL.createObjectURL(await getBlob(`/me/requests/${id}/photo`))); } catch { setFailed(true); } }
  if (url) return <img src={url} alt="Your photo" style={{ maxWidth: '100%', borderRadius: 12 }} />;
  return <Button variant="ghost" onClick={load}>{failed ? 'Photo not available' : 'Show my photo'}</Button>;
}

export function RequestDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['request', id], queryFn: () => getRequest(id) });
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const reply = useMutation({
    mutationFn: () => replyRequest(id, text.trim()),
    onSuccess: (res) => { setText(''); setError(''); qc.setQueryData(['request', id], res); qc.invalidateQueries({ queryKey: ['requests'] }); },
    onError: (err) => setError(err.message),
  });
  return (
    <TenantShell title="Request" eyebrow="Talk to your host">
      <Button variant="ghost" onClick={() => navigate('/requests')}>Back to requests</Button>
      <QueryView query={q}>
        {({ request: r, messages }) => (
          <Card title={`${TYPE[r.type]}, ${STATUS[r.status]}`}>
            <div className="stack">
              {r.has_photo ? <Photo id={r.public_id} /> : null}
              <div className="stack" style={{ gap: 0 }}>
                {messages.map((m) => (
                  <div className="list-row" key={m.public_id}>
                    <div className="grow">
                      <span className="t wrap-any">{m.body}</span>
                      <span className="s">{m.kind === 'status' ? 'Status update' : m.from === 'tenant' ? 'You' : 'Your host'}, {formatIstDay(m.created_at)} {formatIstTime(m.created_at)}</span>
                    </div>
                  </div>
                ))}
              </div>
              {r.status !== 'closed' ? (
                <form className="stack" onSubmit={(e) => { e.preventDefault(); if (text.trim()) reply.mutate(); }}>
                  <TextArea label={r.status === 'resolved' ? 'Not fixed? Write a follow up' : 'Add a message'} value={text} onChange={setText} />
                  {error ? <div className="inline-error" role="alert">{error}</div> : null}
                  <Button type="submit" disabled={reply.isPending || !text.trim()}>{reply.isPending ? 'Sending' : 'Send'}</Button>
                </form>
              ) : <p className="muted">This request is closed. Send a new request if you still need help.</p>}
            </div>
          </Card>
        )}
      </QueryView>
    </TenantShell>
  );
}
