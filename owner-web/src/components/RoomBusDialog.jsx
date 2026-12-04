import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { addRoomAsset, broadcast, getRoomCard } from '../api/roomBus.js';
import { useAuth } from '../state/AuthContext.jsx';
import { formatIstDay, formatIstTime } from '../lib/datetime.js';
import { Dialog } from './Dialog.jsx';
import Button from './Button.jsx';
import Field from './Field.jsx';
import ErrorState from './ErrorState.jsx';
import { ScreenSkeleton } from './Spinner.jsx';

function useQr(value) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    let live = true;
    setSrc(null);
    if (!value) return undefined;
    QRCode.toDataURL(value, { width: 480, margin: 1, errorCorrectionLevel: 'M' }).then((url) => { if (live) setSrc(url); }).catch(() => {});
    return () => { live = false; };
  }, [value]);
  return src;
}

// The printable "Room Door QR Poster": one QR opens the renter app on the Room page (a signed in renter lands on their room, anyone else is asked
// to sign in first, so the poster itself reveals nothing), a second QR starts the WhatsApp bot with "@room". Print it or save it as a PDF.
export function DoorPoster({ door, onClose }) {
  const appQr = useQr(door.app_url);
  const waQr = useQr(door.whatsapp_url);
  return (
    <Dialog title={`Door poster, room ${door.room_name}`} onClose={onClose}>
      <div className="stack dlg-body">
        <div className="rb-poster" id="rb-poster">
          <div className="rb-prop">{door.property}</div>
          <div className="rb-room">Room {door.room_name}</div>
          <div className="rb-qrs">
            {door.app_url ? <div className="rb-qr">{appQr ? <img src={appQr} alt="QR code that opens the room page in the renter app" /> : <div className="skeleton" style={{ width: 200, height: 200 }} />}Open Room App</div> : null}
            {door.whatsapp_url ? <div className="rb-qr">{waQr ? <img src={waQr} alt="QR code that opens WhatsApp with @room" /> : <div className="skeleton" style={{ width: 200, height: 200 }} />}WhatsApp @room</div> : null}
          </div>
          <ol>
            <li>Scan to see who has the key, who is inside and your shared bill.</li>
            <li>Locked out or an emergency? Tap Urgent Room Ping, or send <strong>@room your message</strong> on WhatsApp.</li>
          </ol>
        </div>
        {!door.app_url ? <div className="inline-error" role="alert">The renter app address is not set on the server (TENANT_APP_URL), so there is no app QR yet.</div> : null}
        {!door.whatsapp_url ? <p className="muted" style={{ fontSize: 14 }}>The WhatsApp QR appears once the business number is set on the server (WHATSAPP_BUSINESS_NUMBER).</p> : null}
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Button onClick={() => window.print()}>Print poster</Button>
          {appQr ? <a className="btn ghost" href={appQr} download={`room-${door.room_name}-app-qr.png`}>Download app QR</a> : null}
          <Button variant="ghost" onClick={onClose}>Close</Button>
        </div>
      </div>
    </Dialog>
  );
}

function SendToRoom({ roomId, onSent }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const send = useMutation({
    mutationFn: () => broadcast({ scope: 'room', room_ids: [roomId], body: text.trim() }),
    onSuccess: () => { setText(''); setError(''); onSent(); },
    onError: (e) => setError(e.message),
  });
  return (
    <form className="stack" style={{ gap: 6 }} onSubmit={(e) => { e.preventDefault(); if (text.trim()) send.mutate(); }}>
      <Field label="Announce to this room (pinned at the top)" maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
      {error ? <span className="field-error" role="alert">{error}</span> : null}
      <Button type="submit" disabled={send.isPending || !text.trim()}>{send.isPending ? 'Sending' : 'Send to this room'}</Button>
    </form>
  );
}

function AddItem({ roomId, onDone }) {
  const [label, setLabel] = useState('');
  const [error, setError] = useState('');
  const add = useMutation({ mutationFn: () => addRoomAsset(roomId, { label: label.trim() }), onSuccess: () => { setLabel(''); setError(''); onDone(); }, onError: (e) => setError(e.message) });
  return (
    <form className="row" style={{ gap: 8, alignItems: 'flex-end' }} onSubmit={(e) => { e.preventDefault(); if (label.trim()) add.mutate(); }}>
      <Field label="Add a shared item (iron, router, ...)" maxLength={40} value={label} onChange={(e) => setLabel(e.target.value)} error={error} />
      <Button type="submit" variant="ghost" disabled={add.isPending || !label.trim()}>Add</Button>
    </form>
  );
}

// The Room Bus monitor of one room: who is in, the shared items and who holds them, the shared bill board, the urgent pings and the recent feed.
export default function RoomBusDialog({ room, onClose }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const owner = user && user.role === 'owner';
  const [poster, setPoster] = useState(false);
  const q = useQuery({ queryKey: ['room-bus', room.public_id], queryFn: () => getRoomCard(room.public_id), refetchInterval: 20000 });
  const refresh = () => qc.invalidateQueries({ queryKey: ['room-bus', room.public_id] });
  if (poster && q.data) return <DoorPoster door={q.data.door} onClose={() => setPoster(false)} />;
  const d = q.data;
  return (
    <Dialog title={`Room Bus, ${room.name}`} onClose={onClose}>
      <div className="stack dlg-body">
        {q.isPending ? <ScreenSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
          <>
            <section className="rb-section" aria-label="Who is inside">
              <h3>Inside now</h3>
              <div className="rb-inside">{d.inside.answer}</div>
              <div className="rb-members">
                {d.members.length === 0 ? <span className="muted">Nobody lives here right now.</span> : d.members.map((m) => <span key={m.name} className="rb-member">{m.name}<small>{m.status_label || 'not shared'}</small></span>)}
              </div>
            </section>
            <section className="rb-section" aria-label="Shared items">
              <h3>Shared items</h3>
              <div className="rb-assets">
                {d.assets.map((a) => (
                  <div className="rb-asset" key={a.public_id}>
                    <span className="rb-icon" aria-hidden="true">{a.icon}</span>
                    <strong>{a.label}</strong>
                    <span>{a.holder ? `${a.holder.name} has it` : 'Not with anyone'}{a.status_note ? `, ${a.status_note}` : ''}</span>
                  </div>
                ))}
              </div>
              {owner ? <AddItem roomId={room.public_id} onDone={refresh} /> : null}
            </section>
            {d.scoreboard.length ? (
              <section className="rb-section" aria-label="Shared bills">
                <h3>Shared electricity</h3>
                {d.scoreboard.map((b) => <div key={`${b.period}-${b.utility_type}`} className="rb-board">{b.period}: {b.text}{b.pending_names.length ? <small>Pending: {b.pending_names.join(', ')}</small> : null}</div>)}
              </section>
            ) : null}
            <section className="rb-section" aria-label="Urgent pings">
              <h3>Urgent pings today</h3>
              <span>{d.critical.used} of {d.critical.cap} used{d.critical_to_owner ? ', the host is told about each one' : ''}</span>
            </section>
            <section className="rb-section" aria-label="Recent posts">
              <h3>Room feed</h3>
              <div className="rb-feed" role="log">
                {[...d.pinned, ...d.feed].length === 0 ? <span className="muted">Nothing yet.</span> : [...d.pinned, ...d.feed].map((p) => (
                  <div key={p.public_id} className={`rb-post${p.kind === 'critical' ? ' critical' : p.pinned ? ' pinned' : ''}`}>
                    {p.pinned ? '📌 ' : ''}{p.body}
                    <small>{p.author.name} · {formatIstDay(p.at)} {formatIstTime(p.at)}{p.seen_by ? ` · ${p.seen_by.text}` : ''}</small>
                  </div>
                ))}
              </div>
            </section>
            {owner ? <SendToRoom roomId={room.public_id} onSent={refresh} /> : null}
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <Button onClick={() => setPoster(true)}>Door QR poster</Button>
              <Button variant="ghost" onClick={onClose}>Done</Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
