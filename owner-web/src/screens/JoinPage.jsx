import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { getPublicJoin, sendPublicJoin } from '../api/onboarding.js';
import Button from '../components/Button.jsx';
import Icon from '../components/Icon.jsx';
import { CrawlupMark } from '../components/CrawlupLogo.jsx';
import { Spinner } from '../components/Spinner.jsx';

// The page a new tenant opens from the host's link (/join/<slug>). No login, no session, nothing stored in the browser, kept out of search engines and
// sending no referrer. Sent once: after the submit the answers are not shown again and can not be changed here (the host edits them).
function useLockedMeta() {
  useEffect(() => {
    const added = [];
    for (const [name, content] of [['robots', 'noindex, nofollow'], ['referrer', 'no-referrer']]) {
      const meta = document.createElement('meta');
      meta.name = name; meta.content = content;
      document.head.appendChild(meta); added.push(meta);
    }
    const title = document.title;
    document.title = 'Join your stay | CrawlUP';
    return () => { added.forEach((m) => m.remove()); document.title = title; };
  }, []);
}

function UnitPicker({ page, value, onChange, label, id, describedBy }) {
  const [roomId, setRoomId] = useState('');
  const room = page.units.find((u) => u.room_id === roomId) || null;
  const chosenIsBed = room && room.mode === 'bed';
  const bedWord = (page.unit_words && page.unit_words.bed) || 'Bed';
  useEffect(() => { if (room && room.mode === 'unit') onChange(room.room_id); else if (!room) onChange(''); }, [roomId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (page.units.length === 0) return <p className="muted join-note">No free {page.unit_words.unit.toLowerCase()} right now. Your host will assign one.</p>;
  const byFloor = page.units.reduce((m, u) => { (m[u.floor] = m[u.floor] || []).push(u); return m; }, {});
  return (
    <div className="stack" style={{ gap: 8 }}>
      <select id={id} aria-describedby={describedBy} className="input" value={roomId} onChange={(e) => setRoomId(e.target.value)} aria-label={label}>
        <option value="">{page.unit_words.pick}</option>
        {Object.entries(byFloor).map(([floor, list]) => (
          <optgroup key={floor} label={floor}>
            {list.map((u) => <option key={u.room_id} value={u.room_id}>{u.mode === 'bed' ? `${u.name} (${u.beds.length} free)` : u.shared ? `${u.name} (${u.people} already in, your host confirms you)` : u.name}</option>)}
          </optgroup>
        ))}
      </select>
      {chosenIsBed ? (
        <select className="input" value={value} onChange={(e) => onChange(e.target.value)} aria-label={bedWord}>
          <option value="">{page.unit_words.pickBed || `Choose a ${bedWord.toLowerCase()}`}</option>
          {room.beds.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
        </select>
      ) : null}
    </div>
  );
}

function Row({ page, f, answers, set }) {
  const id = `jf-${f.key}`;
  const common = { id, 'aria-describedby': f.note ? `${id}-note` : undefined };
  let control;
  if (f.type === 'locked_property') control = <input {...common} className="input" value={page.property.name} readOnly aria-readonly="true" />;
  else if (f.type === 'host_rupees') control = <input {...common} className="input" value={`₹ ${Number(f.value_rupees).toLocaleString('en-IN')} per month`} readOnly aria-readonly="true" />;
  else if (f.type === 'unit') control = <UnitPicker page={page} id={id} label={f.label} value={answers.unit || ''} onChange={(v) => set('unit', v)} describedBy={f.note ? `${id}-note` : undefined} />;
  else if (f.type === 'select') {
    control = (
      <select {...common} className="input" value={answers[f.key] || ''} onChange={(e) => set(f.key, e.target.value)}>
        <option value="">Choose</option>
        {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    );
  } else if (f.type === 'textarea') control = <textarea {...common} className="input" rows={3} maxLength={300} value={answers[f.key] || ''} onChange={(e) => set(f.key, e.target.value)} />;
  else if (f.type === 'date') control = <input {...common} className="input" type="date" value={answers[f.key] || ''} {...(f.key === 'move_in_date' ? { min: page.earliest_move_in, max: page.latest_move_in } : {})} onChange={(e) => set(f.key, e.target.value)} />;
  else if (f.type === 'phone') control = <div className="prefixed"><span className="pre" aria-hidden="true">+91</span><input {...common} className="input" type="tel" inputMode="numeric" autoComplete={f.key === 'mobile' ? 'tel-national' : 'off'} maxLength={14} value={answers[f.key] || ''} onChange={(e) => set(f.key, e.target.value)} /></div>;
  else if (f.type === 'rupees') control = <div className="prefixed"><span className="pre" aria-hidden="true">₹</span><input {...common} className="input" inputMode="numeric" value={answers[f.key] || ''} onChange={(e) => set(f.key, e.target.value.replace(/[^\d]/g, ''))} /></div>;
  else control = <input {...common} className="input" type={f.type === 'email' ? 'email' : 'text'} autoComplete="off" maxLength={f.key === 'id_number' ? 30 : 150} value={answers[f.key] || ''} onChange={(e) => set(f.key, e.target.value)} />;
  return (
    <div className="field">
      <label htmlFor={id}>{f.label}{f.required ? <span className="join-req" aria-hidden="true"> *</span> : <span className="muted join-opt"> (optional)</span>}</label>
      {control}
      {f.note ? <span id={`${id}-note`} className="muted join-note">{f.note}</span> : null}
    </div>
  );
}

// The form itself. preview: the host's preview inside the builder (shows the same fields, sends nothing).
export function JoinForm({ page, slug, preview = false }) {
  const [answers, setAnswers] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);
  const set = (k, v) => setAnswers((a) => ({ ...a, [k]: v }));
  const groups = useMemo(() => page.groups.map((g) => ({ ...g, fields: page.fields.filter((f) => f.group === g.key) })).filter((g) => g.fields.length > 0), [page]);

  async function onSubmit(e) {
    e.preventDefault();
    if (preview || busy) return;
    setError('');
    const clean = {};
    for (const f of page.fields) {
      if (['locked_property', 'host_rupees'].includes(f.type)) continue;
      const v = answers[f.key];
      if (v === undefined || String(v).trim() === '') { if (f.required) { setError(`${f.label} is required.`); return; } continue; }
      clean[f.key] = typeof v === 'string' ? v.trim() : v;
    }
    setBusy(true);
    try { setDone(await sendPublicJoin(slug, clean)); } catch (err) { setError(err.message || 'Could not send. Please try again.'); } finally { setBusy(false); }
  }

  if (done) {
    return (
      <div className="join-done" role="status">
        <span className="join-done-ico" aria-hidden="true"><Icon name="check" size={30} /></span>
        <h2>Details received</h2>
        <p>Thank you. Your details were sent to the manager of <strong className="wrap-any">{done.property_name}</strong>.</p>
        <div className="join-ref"><span className="muted">Your reference</span><strong>{done.reference}</strong></div>
        <p className="muted"><Icon name="lock" size={14} /> This form is now locked and can not be changed here. If something is wrong, tell your host and they will fix it.</p>
      </div>
    );
  }
  return (
    <form className="join-form stack" onSubmit={onSubmit} noValidate>
      {preview ? <div className="inline-info" role="note">Preview. This is what a new tenant sees. Nothing you type here is sent.</div> : null}
      {groups.map((g) => (
        <fieldset className="join-group" key={g.key}>
          <legend>{g.label}</legend>
          {g.fields.map((f) => <Row key={f.key} page={page} f={f} answers={answers} set={set} />)}
        </fieldset>
      ))}
      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      <Button type="submit" block disabled={busy || preview}>{busy ? 'Sending' : 'Submit my details'}</Button>
      <p className="muted join-note">You can send this once. After that it is locked.</p>
    </form>
  );
}

export function JoinHeader({ page }) {
  return (
    <header className="join-head">
      <div className="join-brand"><CrawlupMark size={34} /><span>CrawlUP</span></div>
      <h1 className="wrap-any">{page.title}</h1>
      <p className="join-prop wrap-any"><Icon name="building" size={16} /> {page.property.name}</p>
      {page.description ? <p className="join-desc wrap-any">{page.description}</p> : null}
    </header>
  );
}

export default function JoinPage() {
  useLockedMeta();
  const { slug } = useParams();
  const q = useQuery({ queryKey: ['public-join', slug], queryFn: () => getPublicJoin(slug), retry: false, refetchOnWindowFocus: false });
  return (
    <div className="join-page">
      <div className="join-card">
        {q.isPending ? <Spinner label="Opening the form" /> : q.isError ? (
          <div className="join-done" role="alert">
            <h2>This form is not available</h2>
            <p className="muted">The link may be switched off or typed wrongly. Ask your host for a new link.</p>
          </div>
        ) : (
          <>
            <JoinHeader page={q.data} />
            <JoinForm page={q.data} slug={slug} />
          </>
        )}
      </div>
    </div>
  );
}
