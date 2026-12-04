import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { generateFixed, getPayLink, getUtilities, patchUtilities } from '../api/utilities.js';
import { formatPaise, paiseToInput, parseRupees } from '../lib/money.js';
import { ARRIVALS, BASES, METHODS, SCOPES, TYPES, TYPE_ICON, splitsFor } from '../lib/utilities.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { termsForProperty } from '../lib/terms.js';
import Card from './Card.jsx';
import Button from './Button.jsx';
import Field from './Field.jsx';
import Switch from './Switch.jsx';
import Icon from './Icon.jsx';
import { ConfirmDialog } from './Dialog.jsx';

function blankForm(root) {
  return {
    label: root ? root.label || '' : '',
    method: root ? root.charge_method : 'off',
    rate: root && root.rate_paise != null ? paiseToInput(root.rate_paise) : '',
    scope: root && root.meter_scope ? root.meter_scope : '',
    split: root && root.charge_method !== 'off' && root.charge_method !== 'fixed' ? root.split_rule : '',
    photo: root ? root.require_photo : false,
    fixed: root && root.fixed_paise != null ? paiseToInput(root.fixed_paise) : '',
    basis: root && root.fixed_basis ? root.fixed_basis : '',
    arrival: root && root.arrival ? root.arrival : '',
    consumer: root && root.consumer_no ? root.consumer_no : '',
    biller: root && root.biller_name ? root.biller_name : '',
    payUrl: root && root.pay_url ? root.pay_url : '',
  };
}

// The body for one account. Only the fields of the chosen method are sent: the others are cleared by the server.
function bodyFrom(form, type) {
  const errors = {};
  const out = { utility_type: type, charge_method: form.method };
  if (type === 'other') out.label = form.label.trim() || null;
  if (form.method === 'submeter') {
    const r = parseRupees(form.rate, { label: 'rate' });
    if (r.error) errors.rate = r.error; else out.rate_paise = r.paise;
    if (!form.scope) errors.scope = 'Pick where the meter is.'; else out.meter_scope = form.scope;
    if (!form.split) errors.split = 'Pick how the bill is shared.'; else out.split_rule = form.split;
    out.require_photo = form.photo;
  } else if (form.method === 'fixed') {
    const r = parseRupees(form.fixed, { label: 'amount' });
    if (r.error) errors.fixed = r.error; else out.fixed_paise = r.paise;
    if (!form.basis) errors.basis = 'Pick who pays it.'; else out.fixed_basis = form.basis;
  } else if (form.method === 'govt') {
    if (!form.arrival) errors.arrival = 'Pick how the bill arrives.'; else out.arrival = form.arrival;
    if (form.arrival && form.arrival !== 'manual' && !form.consumer.trim()) errors.consumer = 'Enter the consumer number on the bill.';
    out.consumer_no = form.consumer.trim() || null;
    out.biller_name = form.biller.trim() || null;
    out.pay_url = form.payUrl.trim() || null;
    if (form.scope) out.meter_scope = form.scope;
    if (!form.split) errors.split = 'Pick how the bill is shared.'; else out.split_rule = form.split;
  }
  return { body: out, errors };
}

function UtilityCard({ meta, root, meters, canEdit, property, rooms, onSaved, saved, setSaved }) {
  const terms = termsForProperty(property);
  const [form, setForm] = useState(() => blankForm(root));
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const [room, setRoom] = useState('');
  const [removeAsk, setRemoveAsk] = useState(null);
  const [fixedNote, setFixedNote] = useState('');
  const set = (patch) => { setSaved(''); setForm((f) => ({ ...f, ...patch })); };
  const splits = splitsFor(form.scope);
  const sharedMeters = (form.method === 'submeter' || form.method === 'govt') && form.scope && form.scope !== 'property';

  const save = useMutation({
    mutationFn: (body) => patchUtilities(property.public_id, body),
    onSuccess: async () => { await onSaved(); setSaved(`${meta.label} saved.`); },
    onError: (err) => setError(err.message),
  });

  function submit(e) {
    e.preventDefault();
    setError('');
    setSaved('');
    if (!root && form.method === 'off') { setErrors({}); setSaved(`Nothing to save. ${meta.label} is not charged to tenants.`); return; }
    const { body, errors: found } = bodyFrom(form, meta.type);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    save.mutate({ accounts: [root ? { public_id: root.public_id, ...body } : body], apply_to_meters: Boolean(sharedMeters) });
  }

  async function addMeter() {
    setError('');
    if (!root) { setError('Save the setting above first, then add a meter.'); return; }
    if (!room) { setError(`Pick the ${terms.unitLower} of the meter.`); return; }
    const { body, errors: found } = bodyFrom(form, meta.type);
    if (Object.keys(found).length > 0) { setErrors(found); setError('Fix the setting above first.'); return; }
    save.mutate({ accounts: [{ ...body, room_id: room, label: undefined }] }, { onSuccess: () => setRoom('') });
  }

  const fixed = useMutation({
    mutationFn: () => generateFixed(property.public_id),
    onSuccess: async (res) => { await onSaved(); setFixedNote(res.created > 0 ? `Made ${res.created} bill${res.created === 1 ? '' : 's'} to review for this month.` : 'This month\'s bill is already made, or nobody lives there yet.'); },
    onError: (err) => setFixedNote(err.message),
  });

  const roomsFree = rooms.filter((r) => !meters.some((m) => m.room && m.room.public_id === r.public_id));
  const off = !canEdit;

  return (
    <Card className="util-card" title={meta.label} action={<span className="util-ico" aria-hidden="true"><Icon name={meta.icon} size={20} /></span>}>
      <form className="stack" onSubmit={submit} noValidate aria-label={`${meta.label} setting`}>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {meta.type === 'other' ? <Field label="Name of this charge" hint="For example Internet or Generator" value={form.label} maxLength={40} disabled={off} autoComplete="off" onChange={(e) => set({ label: e.target.value })} /> : null}
        <div className="field">
          <span className="label" id={`m-${meta.type}`}>How is {meta.label.toLowerCase()} charged?</span>
          <div className="segmented util-methods" role="group" aria-labelledby={`m-${meta.type}`}>
            {METHODS.map((m) => <button key={m.key} type="button" disabled={off} aria-pressed={form.method === m.key} onClick={() => set({ method: m.key })}>{m.label}</button>)}
          </div>
          <span className="muted" style={{ fontSize: 14 }}>{METHODS.find((m) => m.key === form.method).hint}</span>
        </div>

        {form.method === 'submeter' ? (
          <>
            <Field label="Price of one unit" error={errors.rate} hint="What you charge for one unit of the meter." >
              {(p) => <div className="prefixed"><span className="pre" aria-hidden="true">₹</span><input {...p} className="input" inputMode="decimal" value={form.rate} disabled={off} autoComplete="off" onChange={(e) => set({ rate: e.target.value })} /></div>}
            </Field>
            <Field label="Where is the meter?" error={errors.scope}>
              {(p) => (
                <select {...p} className="select" value={form.scope} disabled={off} onChange={(e) => set({ scope: e.target.value, split: e.target.value === 'flat' ? 'whole_unit' : form.split === 'whole_unit' ? '' : form.split })}>
                  <option value="">Pick one</option>
                  {SCOPES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                </select>
              )}
            </Field>
            <Switch label="Ask for a photo of the meter" hint="A reading can not be saved without one." checked={form.photo} disabled={off} onChange={(on) => set({ photo: on })} />
          </>
        ) : null}

        {form.method === 'fixed' ? (
          <>
            <Field label="Amount every month" error={errors.fixed}>
              {(p) => <div className="prefixed"><span className="pre" aria-hidden="true">₹</span><input {...p} className="input" inputMode="decimal" value={form.fixed} disabled={off} autoComplete="off" onChange={(e) => set({ fixed: e.target.value })} /></div>}
            </Field>
            <Field label="Who pays it" error={errors.basis}>
              {(p) => (
                <select {...p} className="select" value={form.basis} disabled={off} onChange={(e) => set({ basis: e.target.value })}>
                  <option value="">Pick one</option>
                  {BASES.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
                </select>
              )}
            </Field>
          </>
        ) : null}

        {form.method === 'govt' ? (
          <>
            <div className="field">
              <span className="label" id={`a-${meta.type}`}>How does the bill arrive?</span>
              <div className="stack util-arrivals" role="radiogroup" aria-labelledby={`a-${meta.type}`}>
                {ARRIVALS.map((a) => (
                  <button key={a.key} type="button" role="radio" aria-label={a.label} aria-checked={form.arrival === a.key} disabled={off} className={`util-arrival${form.arrival === a.key ? ' on' : ''}`} onClick={() => set({ arrival: a.key })}>
                    <span className="util-arrival-top"><strong>{a.label}</strong><span className={`occ-chip ${a.status.state === 'ready' ? 'occupied' : 'vacant'}`}>{a.status.state === 'ready' ? 'Ready' : 'Needs setup'}</span></span>
                    <span className="muted">{a.status.text}</span>
                  </button>
                ))}
              </div>
              {errors.arrival ? <span className="field-error" role="alert">{errors.arrival}</span> : null}
            </div>
            <Field label="Consumer number" error={errors.consumer} hint={form.arrival && form.arrival !== 'manual' ? 'Needed to match the bills that arrive.' : 'The number on the bill. Optional when you type the bill in.'} value={form.consumer} maxLength={40} disabled={off} autoComplete="off" onChange={(e) => set({ consumer: e.target.value })} />
            <Field label="Name of the board" hint="Shown on the bill. Optional." value={form.biller} maxLength={60} disabled={off} autoComplete="off" onChange={(e) => set({ biller: e.target.value })} />
            <Field label="Where is the meter?" hint="Leave as it is if you are not sure.">
              {(p) => (
                <select {...p} className="select" value={form.scope} disabled={off} onChange={(e) => set({ scope: e.target.value, split: e.target.value === 'flat' ? 'whole_unit' : form.split === 'whole_unit' ? '' : form.split })}>
                  <option value="">Not said</option>
                  {SCOPES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                </select>
              )}
            </Field>
            <Field label="Page to pay on (optional)" hint="Only if you want a page other than the board's own. Must start with https." value={form.payUrl} maxLength={255} disabled={off} autoComplete="off" onChange={(e) => set({ payUrl: e.target.value })} />
          </>
        ) : null}

        {form.method === 'submeter' || form.method === 'govt' ? (
          <Field label="How is the bill shared?" error={errors.split}>
            {(p) => (
              <select {...p} className="select" value={form.split} disabled={off} onChange={(e) => set({ split: e.target.value })}>
                <option value="">Pick one</option>
                {splits.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
            )}
          </Field>
        ) : null}
        {form.method === 'submeter' || form.method === 'govt' ? <p className="muted" style={{ fontSize: 14 }}>A vacant bed carries no share: the owner pays for it. Nothing reaches a tenant until you approve the bill.</p> : null}

        {canEdit ? <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving' : `Save ${meta.label.toLowerCase()}`}</Button> : null}
        {saved ? <p className="saved-note" role="status">{saved}</p> : null}
      </form>

      {root && form.method === 'govt' && root.charge_method === 'govt' ? <PayOnSite accountId={root.public_id} /> : null}
      {root && root.charge_method === 'submeter' && root.meter_scope === 'property' ? <Link to={`/meters?account=${root.public_id}`} className="btn ghost small util-link">Enter a reading</Link> : null}
      {root && root.charge_method === 'fixed' && canEdit ? (
        <div className="stack" style={{ gap: 6 }}>
          <Button variant="ghost" className="small" disabled={fixed.isPending} onClick={() => fixed.mutate()}>{fixed.isPending ? 'Making' : 'Make this month\'s bill now'}</Button>
          <span className="muted" style={{ fontSize: 14 }}>It is also made by itself every month. You still add it to the tenants yourself.</span>
          {fixedNote ? <span className="saved-note" role="status">{fixedNote}</span> : null}
        </div>
      ) : null}

      {sharedMeters && root ? (
        <div className="stack util-meters">
          <span className="group-label">Meters</span>
          {meters.length === 0 ? <p className="muted">No meter yet. Add the {terms.unitLower} of each meter.</p> : (
            <ul className="util-meter-list">
              {meters.map((m) => (
                <li key={m.public_id} className="util-meter">
                  <div className="rc-row-text">
                    <strong className="wrap-any">{m.room ? `Room ${m.room.name}` : 'Meter'}</strong>
                    <span className="muted num">{m.last_reading ? `Last reading ${m.last_reading.curr_reading} in ${m.last_reading.period_ym}` : 'No reading yet'}</span>
                  </div>
                  <span className="rc-extra-actions">
                    {m.charge_method === 'submeter' ? <Link to={`/meters?account=${m.public_id}`} className="btn ghost small" aria-label={`Enter a reading for room ${m.room ? m.room.name : ''}`}>Enter a reading</Link> : null}
                    {canEdit ? <Button variant="danger" className="small" aria-label={`Remove the meter of room ${m.room ? m.room.name : ''}`} onClick={() => setRemoveAsk(m)}>Remove</Button> : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {canEdit ? (
            <div className="util-add-meter">
              <Field label={`Add a meter for ${/^[aeiou]/i.test(terms.unit) ? 'an' : 'a'} ${terms.unitLower}`}>
                {(p) => (
                  <select {...p} className="select" value={room} onChange={(e) => setRoom(e.target.value)}>
                    <option value="">Pick {/^[aeiou]/i.test(terms.unit) ? 'an' : 'a'} {terms.unitLower}</option>
                    {roomsFree.map((r) => <option key={r.public_id} value={r.public_id}>{r.name}</option>)}
                  </select>
                )}
              </Field>
              <Button variant="ghost" disabled={save.isPending} onClick={addMeter}><Icon name="plus" size={18} />Add meter</Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {removeAsk ? (
        <ConfirmDialog title={`Remove the meter of room ${removeAsk.room ? removeAsk.room.name : ''}?`} confirmLabel="Remove meter" danger onCancel={() => setRemoveAsk(null)}
          onConfirm={async () => { await patchUtilities(property.public_id, { remove: [removeAsk.public_id] }); await onSaved(); }}>
          <p>Its readings and bills stay in your records. It stops asking for readings.</p>
        </ConfirmDialog>
      ) : null}
    </Card>
  );
}

// The board's own page, opened in a new tab. The app never takes this payment.
export function PayOnSite({ accountId, label = 'Pay on the official site' }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function open() {
    setBusy(true);
    setError('');
    try {
      const res = await getPayLink(accountId);
      window.open(res.url, '_blank', 'noopener');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack" style={{ gap: 4 }}>
      <Button variant="ghost" className="small" disabled={busy} onClick={open}><Icon name="external" size={18} />{label}</Button>
      <span className="muted" style={{ fontSize: 14 }}>You pay the board on its own site. This app never takes the payment.</span>
      {error ? <span className="field-error" role="alert">{error}</span> : null}
    </div>
  );
}

export default function UtilitiesTab({ property, canEdit }) {
  const queryClient = useQueryClient();
  // Kept here, not in the card: the card is built again when the saved setting comes back, and the message must survive that.
  const [notes, setNotes] = useState({});
  const { structureQuery } = useSelectedProperty();
  const query = useQuery({ queryKey: ['utilities', property.public_id], queryFn: () => getUtilities(property.public_id) });
  const rooms = useMemo(() => {
    const out = [];
    for (const b of structureQuery.data?.buildings ?? []) for (const f of b.floors ?? []) for (const r of f.rooms ?? []) out.push({ public_id: r.public_id, name: r.name });
    return out;
  }, [structureQuery.data]);

  if (query.isPending) return <p className="muted">Loading utilities.</p>;
  if (query.isError) return <div className="inline-error" role="alert">{query.error.message}</div>;
  const accounts = query.data.utility_accounts;
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: ['utilities', property.public_id] }),
    queryClient.invalidateQueries({ queryKey: ['bills'] }),
  ]);

  return (
    <div className="stack util-tab">
      <p className="inline-note" role="note">Choose how each bill is charged and how it arrives. Nothing is charged to a tenant until you approve a bill.</p>
      {canEdit ? null : <p className="inline-note" role="note">Only the owner can change how bills are charged.</p>}
      <div className="util-grid">
        {TYPES.map((meta) => {
          const mine = accounts.filter((a) => a.utility_type === meta.type);
          const root = mine.find((a) => !a.room) || null;
          const meters = mine.filter((a) => a.room);
          return <UtilityCard key={`${meta.type}-${root ? root.public_id : 'new'}-${root ? root.charge_method : 'off'}`} meta={{ ...meta, icon: TYPE_ICON[meta.type] }} root={root} meters={meters} canEdit={canEdit} property={property} rooms={rooms} onSaved={refresh} saved={notes[meta.type] || ''} setSaved={(text) => setNotes((n) => ({ ...n, [meta.type]: text }))} />;
        })}
      </div>
    </div>
  );
}
