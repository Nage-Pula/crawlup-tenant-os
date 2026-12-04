import { trackFeature } from '../lib/pxTracker.js';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { createTenant } from '../api/rent.js';
import { scanId } from '../api/ocr.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { useRefreshMoney } from '../state/useMoney.js';
import { PHONE_MESSAGE, normalizePhone } from '../lib/phone.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import { looksLikeNumber, NUMBER_NAME } from '../lib/tenantName.js';
import ScanDrop, { LowConfidence, SCAN_DOWN, SCAN_UNREAD } from '../components/ScanDrop.jsx';

const ID_TYPES = [
  ['', 'No ID noted'], ['aadhaar', 'Aadhaar'], ['pan', 'PAN'], ['passport', 'Passport'],
  ['driving_licence', 'Driving licence'], ['voter_id', 'Voter ID'], ['other', 'Other'],
];
const BUSINESS_TYPES = new Set(['commercial', 'mixed_use']);

// The server is the judge. When it names a field in its message, the message is shown under that field.
function fieldOf(message) {
  const m = String(message).toLowerCase();
  if (m.includes('phone')) return 'phone';
  if (m.includes('gstin')) return 'gstin';
  if (m.includes('email')) return 'email';
  if (m.includes('id_last4') || m.includes('exactly 4')) return 'id_last4';
  if (m.includes('name')) return 'name';
  return null;
}

export default function AddTenant() {
  const navigate = useNavigate();
  const refresh = useRefreshMoney();
  const { properties, selected, isAll } = useSelectedProperty();
  const [form, setForm] = useState({ name: '', phone: '', email: '', idType: '', last4: '', business: '', gstin: '', notes: '', poc: false, idStatus: 'pending' });
  const [errors, setErrors] = useState({});
  const [consent, setConsent] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanNote, setScanNote] = useState('');
  const [scanConf, setScanConf] = useState(null);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  // Scan ID fills the name, the type and the last 4. Each stays editable. The picture is not kept and the full number is never shown or stored.
  async function readId(file) {
    setScanning(true); setScanNote(''); setScanConf(null);
    try {
      const res = await scanId(file);
      trackFeature('ocr_scan_id');
      if (res.ocr_available === false) { setScanNote(SCAN_DOWN); return; }
      if (!res.full_name && !res.id_proof_type && !res.id_proof_last4) { setScanNote(SCAN_UNREAD); return; }
      setForm((f) => ({
        ...f,
        name: res.full_name || f.name,
        idType: res.id_proof_type || f.idType,
        last4: res.id_proof_last4 || f.last4,
      }));
      setScanConf(res.confidence);
      setScanNote('Filled in from the ID. Check each value and fix what is wrong.');
    } catch (err) {
      setScanNote(err.message || SCAN_DOWN);
    } finally {
      setScanning(false);
    }
  }

  // Business name and GSTIN only matter where tenants run businesses: commercial and mixed use properties.
  const showBusiness = isAll ? properties.some((p) => BUSINESS_TYPES.has(p.type)) : Boolean(selected && BUSINESS_TYPES.has(selected.type));

  const mutation = useMutation({
    mutationFn: createTenant,
    onSuccess: async (res) => {
      trackFeature('tenant_added');
      await refresh();
      navigate(`/tenants/${res.tenant.public_id}`, { replace: true });
    },
    onError: (err) => {
      const field = fieldOf(err.message);
      setErrors(field ? { [field]: err.message } : { form: err.message });
    },
  });

  function submit(e) {
    e.preventDefault();
    const next = {};
    if (!form.name.trim()) next.name = 'Enter the tenant name.';
    else if (looksLikeNumber(form.name)) next.name = NUMBER_NAME;
    if (!normalizePhone(form.phone)) next.phone = PHONE_MESSAGE;
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(form.email.trim())) next.email = 'Enter a valid email address or leave it empty.';
    if (form.idType && !/^[A-Za-z0-9]{4}$/.test(form.last4.trim())) next.id_last4 = 'Enter exactly the last 4 characters of the ID.';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    const body = { name: form.name.trim(), phone: form.phone.trim() };
    if (form.email.trim()) body.email = form.email.trim();
    if (form.idType) { body.id_proof_type = form.idType; body.id_last4 = form.last4.trim(); }
    if (showBusiness && form.business.trim()) body.business_name = form.business.trim();
    if (showBusiness && form.gstin.trim()) body.gstin = form.gstin.trim().toUpperCase();
    if (form.notes.trim()) body.notes = form.notes.trim();
    if (form.poc) body.is_primary_contact = true;
    if (form.idStatus !== 'pending') body.id_proof_status = form.idStatus;
    mutation.mutate(body);
  }

  return (
    <AppShell nav={false}>
      <PageHeader title="Add tenant" onBack={() => navigate('/tenants')} />
      <form className="t2-form" onSubmit={submit} noValidate>
        <Card>
          <div className="stack">
            {errors.form ? <div className="inline-error" role="alert">{errors.form}</div> : null}
            <div className="stack" style={{ gap: 8 }}>
              <label className="check-row" data-tap-ok>
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} data-testid="scan-consent" />
                <span>The tenant agrees to a scan of their ID card.</span>
              </label>
              <ScanDrop label="Scan ID" camera hint="Reads the name, the type and the last 4 only. The picture is not kept. Stored safely: never the full number." busy={scanning} disabled={!consent} onFile={readId} testId="scan-id-input" />
              {scanNote ? <p className="inline-note scan-note" role="note" data-testid="scan-note">{scanNote}</p> : null}
              <LowConfidence confidence={scanConf} />
            </div>
            <Field label="Full name" error={errors.name || (looksLikeNumber(form.name) ? NUMBER_NAME : undefined)} value={form.name} onChange={set('name')} autoComplete="off" maxLength={120} />
            <Field label="Mobile number" error={errors.phone}>
              {(p) => (
                <div className="phone-row">
                  <div className="phone-prefix" aria-hidden="true">+91</div>
                  <input {...p} className="input" type="tel" inputMode="numeric" autoComplete="off" maxLength={10} placeholder="98765 43210"
                    value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value.replace(/\D/g, '') }))} />
                </div>
              )}
            </Field>
            <Field label="Email (optional)" error={errors.email} type="email" value={form.email} onChange={set('email')} autoComplete="off" />
            <Field label="ID proof (optional)">
              {(p) => (
                <select {...p} className="select" value={form.idType} onChange={set('idType')}>
                  {ID_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              )}
            </Field>
            <Field label="ID proof status">
              {(p) => (
                <select {...p} className="select" value={form.idStatus} onChange={set('idStatus')}>
                  <option value="pending">Pending, not received yet</option>
                  <option value="uploaded">Uploaded, received</option>
                  <option value="verified">Verified, checked against the original</option>
                </select>
              )}
            </Field>
            <label className="check-row" data-tap-ok>
              <input type="checkbox" checked={form.poc} onChange={(e) => setForm((f) => ({ ...f, poc: e.target.checked }))} />
              <span>Primary Contact (POC). We call this person first, for example a parent or guardian who does not stay here.</span>
            </label>
            {form.idType ? (
              <Field label="Last 4 characters of the ID" error={errors.id_last4} hint="Only the last 4. Never type the full ID number." maxLength={4} value={form.last4} onChange={set('last4')} autoComplete="off" />
            ) : null}
            {showBusiness ? (
              <>
                <Field label="Business name (optional)" value={form.business} onChange={set('business')} autoComplete="off" maxLength={150} />
                <Field label="GSTIN (optional)" error={errors.gstin} hint="15 characters, printed on the receipts" value={form.gstin} onChange={(e) => setForm((f) => ({ ...f, gstin: e.target.value.toUpperCase() }))} autoComplete="off" maxLength={15} />
              </>
            ) : null}
            <Field label="Notes (optional)" value={form.notes} onChange={set('notes')} autoComplete="off" maxLength={500} />
          </div>
        </Card>
        <Button type="submit" block disabled={mutation.isPending}>
          {mutation.isPending ? 'Saving' : 'Save tenant'}
          {mutation.isPending ? null : <Icon name="check" size={20} />}
        </Button>
      </form>
    </AppShell>
  );
}
