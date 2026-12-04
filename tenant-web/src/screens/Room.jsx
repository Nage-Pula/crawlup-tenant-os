import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getRoom, markRoomSeen, pingRoom, postRoomMessage, roomHandoff, setRoomStatus } from '../api/me.js';
import { useTenancy } from '../state/useTenancy.jsx';
import { formatIstDay, formatIstTime } from '../lib/datetime.js';
import TenantShell from '../components/TenantShell.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import Chip from '../components/Chip.jsx';
import ChipRow from '../components/ChipRow.jsx';
import EmptyState from '../components/EmptyState.jsx';
import { Dialog } from '../components/Dialog.jsx';
import QueryView from '../components/QueryView.jsx';

const rowStyle = { display: 'flex', flexWrap: 'wrap', gap: 8 };
const when = (iso) => `${formatIstDay(iso)} ${formatIstTime(iso)}`;

// The urgent ping: locked out, key missing, emergency. It reaches everybody in the room at once (even someone on Sleeping / DND), 3 per room per day.
function PingDialog({ tenancy, remaining, onClose }) {
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [owner, setOwner] = useState(false);
  const [error, setError] = useState('');
  const send = useMutation({
    mutationFn: () => pingRoom(tenancy, text.trim(), owner),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['room'] }); onClose(); },
    onError: (e) => setError(e.message),
  });
  return (
    <Dialog title="Urgent room ping" onClose={onClose} busy={send.isPending}>
      <form className="stack dlg-body" onSubmit={(e) => { e.preventDefault(); if (text.trim()) { setError(''); send.mutate(); } }}>
        <p className="muted" style={{ fontSize: 14 }}>Everyone in your room is alerted at once, even if they are sleeping. Use it for being locked out, a missing key or an emergency. {remaining} left today for your room.</p>
        <div className="field">
          <label htmlFor="rm-ping">What is happening?</label>
          <textarea id="rm-ping" className="input" rows={3} maxLength={300} placeholder="Locked out, who has the key?" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={owner} onChange={(e) => setOwner(e.target.checked)} />Also tell my host</label>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <Button type="submit" block disabled={send.isPending || !text.trim() || remaining < 1}>{send.isPending ? 'Sending' : '🚨 Send urgent ping'}</Button>
      </form>
    </Dialog>
  );
}

function Asset({ a, presets, tenancy, onChange }) {
  const quick = presets.filter((p) => p.kind === a.kind || (p.kind === 'water' && a.kind !== 'key'));
  const act = useMutation({ mutationFn: (body) => roomHandoff(tenancy, a.public_id, body), onSuccess: onChange });
  const status = a.holder ? `${a.holder.is_me ? 'You have it' : `${a.holder.name} has it`}` : 'Not with anyone';
  return (
    <div className="list-row" style={{ alignItems: 'flex-start' }}>
      <div className="grow">
        <span className="t wrap-any"><span aria-hidden="true">{a.icon} </span>{a.label}</span>
        <span className="s wrap-any">{status}{a.status_note ? `, ${a.status_note}` : ''} · {when(a.updated_at)}</span>
        <div style={{ ...rowStyle, marginTop: 8 }}>
          {quick.map((p) => <Button key={p.code} variant="ghost" className="small" disabled={act.isPending} onClick={() => act.mutate({ preset: p.code })}>{p.label}</Button>)}
          {a.kind === 'key' ? null : (
            <>
              <Button variant="ghost" className="small" disabled={act.isPending || (a.holder && a.holder.is_me)} onClick={() => act.mutate({ holder: 'me' })}>I have it</Button>
              <Button variant="ghost" className="small" disabled={act.isPending || !a.holder} onClick={() => act.mutate({ holder: 'none', note: 'Put back' })}>Put back</Button>
            </>
          )}
        </div>
        {act.isError ? <span className="field-error" role="alert">{act.error.message}</span> : null}
      </div>
    </div>
  );
}

function Feed({ posts, children }) {
  return (
    <div className="stack" style={{ gap: 8 }} role="log" aria-label="Room feed">
      {children}
      {posts.map((p) => (
        <div key={p.public_id} className="list-row" style={p.kind === 'critical' ? { background: 'var(--red-100)', borderRadius: 10 } : undefined}>
          <div className="grow">
            <span className="t wrap-any">{p.pinned ? '📌 ' : ''}{p.kind === 'critical' ? '🚨 ' : ''}{p.body}</span>
            <span className="s">{p.mine ? 'You' : p.author.name} · {when(p.at)}{p.seen_by ? ` · ${p.seen_by.text}` : ''}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

function RoomHome({ d, tenancy }) {
  const qc = useQueryClient();
  const [ping, setPing] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: ['room'] });
  const status = useMutation({ mutationFn: (s) => setRoomStatus(tenancy, s), onSuccess: refresh });
  const say = useMutation({ mutationFn: () => postRoomMessage(tenancy, text.trim()), onSuccess: () => { setText(''); setError(''); refresh(); }, onError: (e) => setError(e.message) });
  // Opening the room marks the urgent pings and host announcements as seen, once per visit.
  const marked = useRef(false);
  useEffect(() => { if (!marked.current) { marked.current = true; markRoomSeen(tenancy).then(refresh).catch(() => {}); } }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="stack">
      <Card title={`${typeof d.room.unit_word === 'string' && d.room.unit_word ? d.room.unit_word : 'Room'} ${d.room.name}`}>
        <p className="muted wrap-any" style={{ marginTop: 0 }}>{d.room.property}</p>
        <p style={{ fontWeight: 600 }}>{d.inside.answer}</p>
        <div style={rowStyle}>
          {d.members.map((m) => <span key={m.name + m.is_me} className="badge">{m.is_me ? 'You' : m.name}: {m.status_label || 'not shared'}</span>)}
        </div>
        <p className="muted" style={{ fontSize: 14, marginBottom: 6 }}>Your status (only your roommates see it, it is never your location)</p>
        <ChipRow role="group" aria-label="Your status">
          {d.statuses.map((s) => <Chip key={s.value} active={d.me.status === s.value} onClick={() => status.mutate(s.value)}>{s.label}</Chip>)}
          <Chip active={d.me.status === null} onClick={() => status.mutate(null)}>Do not share</Chip>
        </ChipRow>
        <Button block className="danger" style={{ marginTop: 12 }} onClick={() => setPing(true)} disabled={d.critical.remaining < 1}>
          {d.critical.remaining < 1 ? 'Urgent pings used up for today' : `🚨 Urgent Room Ping (${d.critical.remaining} left today)`}
        </Button>
      </Card>

      {d.pinned.length ? <Card title="From your host"><Feed posts={d.pinned} /></Card> : null}

      {d.scoreboard.length ? (
        <Card title="Shared electricity">
          <div className="stack" style={{ gap: 6 }}>
            {d.scoreboard.map((b) => (
              <div key={`${b.period}-${b.utility_type}`}>
                <strong>{b.period}</strong> · {b.text}
                {b.pending_names.length ? <span className="muted"> (waiting: {b.pending_names.join(', ')})</span> : null}
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      <Card title="Shared items">
        <div className="stack" style={{ gap: 0 }}>
          {d.assets.map((a) => <Asset key={a.public_id} a={a} presets={d.presets} tenancy={tenancy} onChange={refresh} />)}
        </div>
      </Card>

      <Card title="Room feed">
        <form className="tk-compose" style={{ display: 'flex', gap: 8, marginBottom: 12 }} onSubmit={(e) => { e.preventDefault(); if (text.trim() && !say.isPending) say.mutate(); }}>
          <input className="input" aria-label="Message to your room" maxLength={500} placeholder="Message your roommates" value={text} onChange={(e) => setText(e.target.value)} />
          <Button type="submit" disabled={say.isPending || !text.trim()}>Send</Button>
        </form>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {d.feed.length === 0 ? <p className="muted">Nothing yet. Key hand offs, bills and messages show up here.</p> : <Feed posts={d.feed} />}
      </Card>
      {ping ? <PingDialog tenancy={tenancy} remaining={d.critical.remaining} onClose={() => setPing(false)} /> : null}
    </div>
  );
}

export default function Room() {
  const { tenancy } = useTenancy();
  const q = useQuery({ queryKey: ['room', tenancy], queryFn: () => getRoom(tenancy), enabled: Boolean(tenancy), refetchInterval: 15000, retry: (n, e) => !(e && (e.status === 403 || e.status === 404 || e.status === 429)) && n < 1 });
  return (
    <TenantShell title="My room" eyebrow="Room bus">
      {!tenancy ? <p className="muted">No stay yet.</p> : q.isError && q.error && q.error.status === 403 ? (
        <EmptyState icon="rooms" title="You are not living in a room right now" text="Your room page opens again when you move in. Your past rent and payments are still under Payments." />
      ) : (
        <QueryView query={q}>{(d) => <RoomHome d={d} tenancy={tenancy} />}</QueryView>
      )}
    </TenantShell>
  );
}
