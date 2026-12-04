import { useMemo, useState } from 'react';
import { sortFloors, sortNatural } from '../lib/naturalSort.js';
import { useMutation } from '@tanstack/react-query';
import { broadcast } from '../api/roomBus.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Button from '../components/Button.jsx';
import Chip from '../components/Chip.jsx';
import ChipRow from '../components/ChipRow.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const scopesFor = (t) => [
  { key: 'all', label: `All ${t.unitsLower}` },
  { key: 'rooms', label: `Selected ${t.unitsLower}` },
  { key: 'room', label: `Single ${t.unitLower}` },
];

// The host's one click megaphone: a pinned announcement at the top of the Room feeds of every room, some rooms, or one room.
// It costs nothing in the app; a renter who does not use the app gets a free text only while their WhatsApp window is open.
export default function Megaphone() {
  const { selected, propertyId, structureQuery, terms } = useSelectedProperty();
  const [scope, setScope] = useState('all');
  const [picked, setPicked] = useState([]);
  const [single, setSingle] = useState('');
  const [body, setBody] = useState('');
  const [pin, setPin] = useState(true);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);

  const floors = useMemo(() => {
    const out = [];
    for (const b of structureQuery.data?.buildings ?? []) {
      for (const f of sortFloors(b.floors ?? [])) {
        const rooms = sortNatural((f.rooms ?? []).filter((r) => r.status !== 'inactive'), 'name');
        if (rooms.length) out.push({ key: f.public_id, label: `${b.name ? `${b.name}, ` : ''}${f.label}`, rooms });
      }
    }
    return out;
  }, [structureQuery.data]);
  const allRooms = floors.flatMap((f) => f.rooms);
  const roomIds = scope === 'rooms' ? picked : scope === 'room' && single ? [single] : [];
  const count = scope === 'all' ? allRooms.length : roomIds.length;

  const send = useMutation({
    mutationFn: () => broadcast({ scope, body: body.trim(), pin, ...(scope === 'all' ? { property_id: propertyId } : { room_ids: roomIds }) }),
    onSuccess: (r) => { setDone(r); setBody(''); setError(''); },
    onError: (e) => { setDone(null); setError(e.message); },
  });
  const toggle = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  return (
    <AppShell>
      <PageHeader eyebrow={selected ? selected.name : undefined} title="Building megaphone" />
      {structureQuery.isPending ? <ScreenSkeleton /> : structureQuery.isError ? <ErrorState error={structureQuery.error} onRetry={() => structureQuery.refetch()} /> : allRooms.length === 0 ? (
        <EmptyState icon="rooms" title={`No ${terms.unitsLower} yet`} text={`Add ${terms.unitsLower} first, then announce to them from here.`} />
      ) : (
        <form className="card stack" onSubmit={(e) => { e.preventDefault(); setDone(null); if (body.trim() && count > 0) send.mutate(); }}>
          <ChipRow role="group" aria-label="Who gets it">
            {scopesFor(terms).map((s) => <Chip key={s.key} active={scope === s.key} onClick={() => { setScope(s.key); setDone(null); }}>{s.label}</Chip>)}
          </ChipRow>
          {scope === 'rooms' ? floors.map((f) => (
            <div className="rb-section" key={f.key}>
              <h3>{f.label}</h3>
              <div className="rb-picks">
                {f.rooms.map((r) => <label key={r.public_id}><input type="checkbox" checked={picked.includes(r.public_id)} onChange={() => toggle(r.public_id)} />{r.name}</label>)}
              </div>
            </div>
          )) : null}
          {scope === 'room' ? (
            <div className="field">
              <label htmlFor="mg-room">{terms.unit}</label>
              <select id="mg-room" className="input" value={single} onChange={(e) => setSingle(e.target.value)}>
                <option value="">{terms.chooseUnit}</option>
                {allRooms.map((r) => <option key={r.public_id} value={r.public_id}>{r.name}</option>)}
              </select>
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="mg-body">Announcement</label>
            <textarea id="mg-body" className="input" rows={4} maxLength={500} placeholder="Water supply is off from 10 to 12 on Sunday" value={body} onChange={(e) => setBody(e.target.value)} />
            <span className="muted" style={{ fontSize: 12, textAlign: 'right' }}>{body.length}/500</span>
          </div>
          <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={pin} onChange={(e) => setPin(e.target.checked)} />Pin it to the top of the room feeds</label>
          {error ? <div className="inline-error" role="alert">{error}</div> : null}
          {done ? <div className="rb-ok" role="status">Sent to {done.rooms} {done.rooms === 1 ? terms.unitLower : terms.unitsLower}{done.pinned ? ' and pinned' : ''}.</div> : null}
          <Button type="submit" block disabled={send.isPending || !body.trim() || count === 0}>
            {send.isPending ? 'Sending' : count === 0 ? terms.chooseUnit : `Send to ${count} ${count === 1 ? terms.unitLower : terms.unitsLower}`}
          </Button>
          <p className="muted" style={{ fontSize: 13 }}>In the app it is free. A renter who does not use the app gets it on WhatsApp only while their 24 hour window is open, and never while they are on Sleeping / DND.</p>
        </form>
      )}
    </AppShell>
  );
}
