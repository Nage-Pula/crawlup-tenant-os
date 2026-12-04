import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { looksLikeNumber, NUMBER_NAME } from '../lib/tenantName.js';
import { useRefreshMoney } from '../state/useMoney.js';
import { updateTenant } from '../api/rent.js';
import { confirmSharedUnit, getTenantOnboarding } from '../api/onboarding.js';
import { formatDay } from '../lib/ist.js';
import Card from './Card.jsx';
import Button from './Button.jsx';
import Field from './Field.jsx';
import Icon from './Icon.jsx';
import { Dialog } from './Dialog.jsx';

const ID_TYPES = [['', 'Not given'], ['aadhaar', 'Aadhaar'], ['pan', 'PAN'], ['passport', 'Passport'], ['driving_licence', 'Driving Licence'], ['voter_id', 'Voter ID'], ['other', 'Other']];
const GENDERS = [['', 'Not given'], ['male', 'Male'], ['female', 'Female'], ['other', 'Other']];
const SHIFTS = [['', 'Not given'], ['day', 'Day'], ['night', 'Night'], ['flexible', 'Flexible']];
const ID_STATUS = [['pending', 'Pending'], ['uploaded', 'Uploaded'], ['verified', 'Verified']];
const TEXT = ['name', 'email', 'emergency_contact_name', 'occupation', 'company_or_college', 'vehicle_number', 'home_address', 'notes'];

const initial = (t) => ({
  name: t.name || '', phone: (t.phone || '').replace(/^\+91/, ''), email: t.email || '', gender: t.gender || '', date_of_birth: t.date_of_birth || '',
  emergency_contact_name: t.emergency_contact_name || '', emergency_contact_phone: (t.emergency_contact_phone || '').replace(/^\+91/, ''),
  id_proof_type: t.id_proof_type || '', id_last4: t.id_last4 || '', occupation: t.occupation || '', company_or_college: t.company_or_college || '',
  work_shift: t.work_shift || '', vehicle_number: t.vehicle_number || '', home_address: t.home_address || '', notes: t.notes || '',
  is_primary_contact: Boolean(t.is_primary_contact), id_proof_status: t.id_proof_status || 'pending',
});

function EditDialog({ tenant, onClose }) {
  const refresh = useRefreshMoney();
  const [form, setForm] = useState(() => initial(tenant));
  const [error, setError] = useState('');
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () => {
      const before = initial(tenant);
      const body = {};
      for (const k of Object.keys(form)) {
        if (form[k] === before[k]) continue;
        const v = typeof form[k] === 'string' ? form[k].trim() : form[k];
        body[k] = k === 'phone' || k === 'emergency_contact_phone' ? (v ? v : null) : (v === '' && k !== 'name' && k !== 'phone' ? null : v);
      }
      if (body.phone === null) delete body.phone;
      return Object.keys(body).length ? updateTenant(tenant.public_id, body) : Promise.resolve(null);
    },
    onSuccess: async () => { await refresh(); onClose(); },
    onError: (e) => setError(e.message),
  });
  // A changed name that is only digits is refused (a phone number or an amount typed in the wrong box). An existing bad name only gets a hint.
  const nameChangedToNumber = form.name.trim() !== tenant.name && looksLikeNumber(form.name);
  const sel = (k, opts, label) => <Field label={label}>{(p) => <select {...p} className="input" value={form[k]} onChange={set(k)}>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}</Field>;
  return (
    <Dialog title={`Edit ${tenant.name}`} onClose={onClose} busy={save.isPending}>
      <form className="stack dlg-body" onSubmit={(e) => { e.preventDefault(); setError(''); if (nameChangedToNumber) { setError(NUMBER_NAME); return; } save.mutate(); }} noValidate>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <Field label="Full name" value={form.name} onChange={set('name')} maxLength={120} autoComplete="off" error={nameChangedToNumber ? NUMBER_NAME : undefined} hint={looksLikeNumber(form.name) && !nameChangedToNumber ? 'This name looks like a number. Type the real name, or delete this tenant if it was added by mistake.' : undefined} />
        <Field label="Mobile number (+91)" value={form.phone} onChange={set('phone')} inputMode="tel" autoComplete="off" />
        <Field label="Email" type="email" value={form.email} onChange={set('email')} autoComplete="off" />
        {sel('gender', GENDERS, 'Gender')}
        <Field label="Date of birth" type="date" value={form.date_of_birth} onChange={set('date_of_birth')} />
        <Field label="Emergency contact name" value={form.emergency_contact_name} onChange={set('emergency_contact_name')} maxLength={120} autoComplete="off" />
        <Field label="Emergency contact phone" value={form.emergency_contact_phone} onChange={set('emergency_contact_phone')} inputMode="tel" autoComplete="off" />
        <label className="check-row" data-tap-ok>
          <input type="checkbox" checked={form.is_primary_contact} onChange={(e) => setForm((f) => ({ ...f, is_primary_contact: e.target.checked }))} />
          <span>Primary Contact (POC). We call this person first, for example a parent or guardian.</span>
        </label>
        {sel('id_proof_type', ID_TYPES, 'ID proof type')}
        {sel('id_proof_status', ID_STATUS, 'ID proof status')}
        <Field label="ID number, last 4 characters" hint="Only the last 4 are kept, never the whole number." value={form.id_last4} onChange={set('id_last4')} maxLength={4} autoComplete="off" />
        <Field label="Occupation" value={form.occupation} onChange={set('occupation')} maxLength={120} autoComplete="off" />
        <Field label="Company or college" value={form.company_or_college} onChange={set('company_or_college')} maxLength={150} autoComplete="off" />
        {sel('work_shift', SHIFTS, 'Work shift')}
        <Field label="Vehicle number" value={form.vehicle_number} onChange={set('vehicle_number')} maxLength={20} autoComplete="off" />
        <Field label="Permanent home address">{(p) => <textarea {...p} className="input" rows={2} maxLength={300} value={form.home_address} onChange={set('home_address')} />}</Field>
        <Field label="Notes">{(p) => <textarea {...p} className="input" rows={2} maxLength={500} value={form.notes} onChange={set('notes')} />}</Field>
        <Button type="submit" block disabled={save.isPending}>{save.isPending ? 'Saving' : 'Save changes'}</Button>
        <p className="muted wh-small">The renter app shows these details too. To change the room, bed or rent, use Assign a unit or Change rent.</p>
      </form>
    </Dialog>
  );
}

// "Edit details" for any tenant (owner and staff), and, for a person who came in through an onboarding form, where they came from and the stay they asked for.
export default function TenantProfileEdit({ tenant, hasStay }) {
  const [open, setOpen] = useState(false);
  const review = useQuery({ queryKey: ['tenant-onboarding', tenant.public_id], queryFn: () => getTenantOnboarding(tenant.public_id), enabled: Boolean(tenant.onboarded_via_form), retry: false });
  const o = review.data ? review.data.onboarding : null;
  const stay = o && o.stay_request;
  const qc = useQueryClient();
  const [confirmError, setConfirmError] = useState('');
  const confirm = useMutation({
    mutationFn: () => confirmSharedUnit(tenant.public_id),
    onSuccess: async () => { setConfirmError(''); await qc.invalidateQueries(); },
    onError: (e) => setConfirmError(e.message),
  });
  const waiting = Boolean(stay && stay.shared_unit && o.outcome !== 'stay_created' && !hasStay && tenant.status === 'active');
  return (
    <>
      <Card title="Profile" action={<Button variant="ghost" onClick={() => setOpen(true)}><Icon name="edit" size={16} />Edit details</Button>}>
        <div className="stack" style={{ gap: 8 }}>
          {tenant.onboarded_via_form ? <p style={{ margin: 0 }}><span className="of-badge">Onboarded via Form</span></p> : null}
          {[['Gender', tenant.gender], ['Date of birth', tenant.date_of_birth ? formatDay(tenant.date_of_birth) : null], ['Emergency contact', [tenant.emergency_contact_name, tenant.emergency_contact_phone].filter(Boolean).join(' · ') || null],
            ['Occupation', tenant.occupation], ['Company or college', tenant.company_or_college], ['Work shift', tenant.work_shift], ['Vehicle', tenant.vehicle_number], ['Home address', tenant.home_address]]
            .filter(([, v]) => v).map(([k, v]) => <div className="list-row" key={k}><span className="k">{k}</span><span className="v wrap-any">{v}</span></div>)}
        </div>
      </Card>
      {o ? (
        <Card title="Joined through your form">
          <div className="stack" style={{ gap: 8 }}>
            <p className="muted wrap-any" style={{ margin: 0 }}>{o.form_title} · reference {o.reference} · {formatDay(o.submitted_at.slice(0, 10))}</p>
            {stay && stay.unit_label ? <p style={{ margin: 0 }} className="wrap-any">They asked for <strong>{stay.unit_label}</strong>{stay.move_in_date ? ` from ${formatDay(stay.move_in_date)}` : ''}.</p> : null}
            {o.extra && (o.extra.deposit_paid_rupees || o.extra.deposit_utr) ? <p className="muted wrap-any" style={{ margin: 0 }}>They say they paid a deposit of ₹{o.extra.deposit_paid_rupees || '?'}{o.extra.deposit_utr ? ` (UTR ${o.extra.deposit_utr})` : ''}. Check it before you record it.</p> : null}
            {waiting ? (
              <div className="stack" style={{ gap: 8 }}>
                <p className="muted" style={{ margin: 0 }}>{stay.unit_label} already has people. This person waits in your queue until you confirm.</p>
                {confirmError ? <div className="inline-error" role="alert">{confirmError}</div> : null}
                <Button disabled={confirm.isPending} onClick={() => confirm.mutate()}>{confirm.isPending ? 'Confirming' : `Confirm into ${stay.unit_label}`}</Button>
              </div>
            ) : null}
            {!hasStay && !waiting && tenant.status === 'active' ? <Link to={`/tenancies/new?tenant=${tenant.public_id}`} className="btn"><Icon name="plus" size={18} />{stay && stay.unit_label ? 'Assign the unit' : 'Assign a unit'}</Link> : null}
          </div>
        </Card>
      ) : null}
      {open ? <EditDialog tenant={tenant} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
