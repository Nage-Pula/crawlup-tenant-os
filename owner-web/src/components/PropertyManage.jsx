import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { deleteProperty, updateProperty } from '../api/properties.js';
import Card from './Card.jsx';
import Button from './Button.jsx';
import Field from './Field.jsx';
import { ConfirmDialog, NameDialog } from './Dialog.jsx';
import { DeleteStructureDialog } from './DeleteRecord.jsx';
import Icon from './Icon.jsx';

function useRefreshProperties() {
  const queryClient = useQueryClient();
  // A property name shows in the switcher, the dashboard, rent, reports, bills and the activity log, so every cached screen is refreshed (the active ones
  // refetch at once, the rest the next time they open). The new name is there everywhere without a reload.
  return () => queryClient.invalidateQueries();
}

// The "Rename Property" action: the current name with one button that opens a one field dialog. Owner and staff can both rename (the server checks the
// name: 1 to 191 characters, not blank).
export function RenameProperty({ property }) {
  const refresh = useRefreshProperties();
  const [open, setOpen] = useState(false);
  return (
    <div className="card rename-bar">
      <div className="rename-text">
        <span className="label muted">Property name</span>
        <strong className="wrap-any rename-name">{property.name}</strong>
      </div>
      <Button variant="ghost" className="small" onClick={() => setOpen(true)} aria-label={`Rename ${property.name}`}><Icon name="edit" size={16} />Rename Property</Button>
      {open ? (
        <NameDialog
          title="Rename property"
          label="Property name"
          initial={property.name}
          maxLength={191}
          confirmLabel="Rename"
          onSubmit={async (name) => { if (name !== property.name) { await updateProperty(property.public_id, { name }); await refresh(); } }}
          onCancel={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}

const DETAIL_FIELDS = [
  { key: 'name', label: 'Property name', max: 191 },
  { key: 'address_line', label: 'Address', max: 255 },
  { key: 'area', label: 'Area or locality', max: 100 },
  { key: 'city', label: 'City', max: 100 },
  { key: 'state', label: 'State', max: 100 },
  { key: 'pincode', label: 'Pincode', max: 6, numeric: true },
];

// Name and address. Owner and staff can both edit these. The type and the rent settings are not here.
export function PropertyDetails({ property }) {
  const refresh = useRefreshProperties();
  const [values, setValues] = useState(() => Object.fromEntries(DETAIL_FIELDS.map((f) => [f.key, property[f.key] || ''])));
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  function setValue(key, value) {
    setSaved(false);
    setValues((v) => ({ ...v, [key]: value }));
  }

  async function submit(e) {
    e.preventDefault();
    const found = {};
    if (!values.name.trim()) found.name = 'Enter the property name.';
    if (values.pincode.trim() && !/^\d{6}$/.test(values.pincode.trim())) found.pincode = 'A pincode has exactly 6 digits.';
    setErrors(found);
    setFormError('');
    if (Object.keys(found).length > 0) return;
    const body = {};
    for (const f of DETAIL_FIELDS) {
      const next = values[f.key].trim();
      if (next !== (property[f.key] || '')) body[f.key] = f.key === 'name' ? next : next || null;
    }
    if (Object.keys(body).length === 0) {
      setSaved(true);
      return;
    }
    setBusy(true);
    try {
      await updateProperty(property.public_id, body);
      await refresh();
      setSaved(true);
    } catch (err) {
      setFormError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Property details">
      <form className="stack" onSubmit={submit} noValidate>
        {formError ? <div className="inline-error" role="alert">{formError}</div> : null}
        {DETAIL_FIELDS.map((f) => (
          <Field
            key={f.key}
            label={f.label}
            error={errors[f.key]}
            value={values[f.key]}
            maxLength={f.max}
            inputMode={f.numeric ? 'numeric' : undefined}
            autoComplete="off"
            onChange={(e) => setValue(f.key, f.numeric ? e.target.value.replace(/\D/g, '') : e.target.value)}
          />
        ))}
        <Button type="submit" disabled={busy}>{busy ? 'Saving' : 'Save details'}</Button>
        {saved ? <p className="saved-note" role="status">Saved.</p> : null}
      </form>
    </Card>
  );
}

// Hide (mark inactive) and delete. Owner only. A property with open tenancies can not be hidden, one that ever had a tenant can not
// be deleted: the server says so, and after a refused delete the dialog offers to mark it inactive instead.
export function PropertyVisibility({ property }) {
  const navigate = useNavigate();
  const refresh = useRefreshProperties();
  const [step, setStep] = useState(null);
  const hide = async () => { await updateProperty(property.public_id, { status: 'inactive' }); await refresh(); navigate('/home'); };
  return (
    <Card title="Hide or delete this property">
      <div className="stack">
        <p className="muted">Hiding keeps every record and takes the property out of the switcher and the lists. You can show it again from the Inactive group.</p>
        <div className="dlg-actions">
          <Button variant="ghost" block onClick={() => setStep('inactive')}>Mark property inactive</Button>
          <Button variant="danger" block onClick={() => setStep('delete')}>Delete property</Button>
        </div>
      </div>
      {step === 'inactive' ? (
        <ConfirmDialog title={`Mark ${property.name} inactive?`} confirmLabel="Mark inactive" onConfirm={hide} onCancel={() => setStep(null)}>
          <p>It disappears from the switcher and from your daily screens. Its tenants, payments and receipts stay in your records.</p>
          <p className="muted" style={{ fontSize: 14 }}>A property with a tenant still living in it can not be hidden. End those tenancies first.</p>
        </ConfirmDialog>
      ) : null}
      {step === 'delete' ? (
        <DeleteStructureDialog
          kind="property" id={property.public_id} name={property.name}
          title={`Delete ${property.name}?`}
          confirmLabel="Delete property"
          plain={() => deleteProperty(property.public_id)}
          onDeleted={async () => { await refresh(); navigate('/home'); }}
          onClose={() => setStep(null)}
          fallback={{ when: (err) => err.status === 409 && /inactive/.test(err.message), label: 'Mark inactive instead', run: hide }}
        >
          <p>This deletes the property with its buildings, floors, units and beds. This can not be undone.</p>
          <p className="muted" style={{ fontSize: 14 }}>If a tenant has ever lived here, you are offered to delete it with its tenancies and payments, or to mark it inactive instead.</p>
        </DeleteStructureDialog>
      ) : null}
    </Card>
  );
}

// Properties that were hidden. Collapsed. The owner can show or delete them, staff only see them.
export function InactiveProperties({ properties, owner }) {
  const refresh = useRefreshProperties();
  const [confirm, setConfirm] = useState(null); // { kind, property }
  if (properties.length === 0) return null;
  return (
    <Card>
      <details className="inactive-group">
        <summary>Inactive properties ({properties.length})</summary>
        <ul className="inactive-list">
          {properties.map((p) => (
            <li key={p.public_id} className="inactive-item">
              <span className="wrap-any"><strong>{p.name}</strong>{p.city ? <span className="muted"> ({p.city})</span> : null}</span>
              {owner ? (
                <span className="inactive-actions">
                  <Button variant="ghost" className="small" aria-label={`Mark ${p.name} active`} onClick={() => setConfirm({ kind: 'active', property: p })}>Mark active</Button>
                  <Button variant="danger" className="small" aria-label={`Delete ${p.name}`} onClick={() => setConfirm({ kind: 'delete', property: p })}>Delete</Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
        {owner ? null : <p className="muted" style={{ fontSize: 14 }}>Only the owner can show or delete a property.</p>}
      </details>
      {confirm && confirm.kind === 'active' ? (
        <ConfirmDialog title={`Mark ${confirm.property.name} active?`} confirmLabel="Mark active" onConfirm={async () => { await updateProperty(confirm.property.public_id, { status: 'active' }); await refresh(); }} onCancel={() => setConfirm(null)}>
          <p>It comes back to the switcher and the lists.</p>
        </ConfirmDialog>
      ) : null}
      {confirm && confirm.kind === 'delete' ? (
        <DeleteStructureDialog
          kind="property" id={confirm.property.public_id} name={confirm.property.name}
          title={`Delete ${confirm.property.name}?`} confirmLabel="Delete property"
          plain={() => deleteProperty(confirm.property.public_id)}
          onDeleted={() => refresh()}
          onClose={() => setConfirm(null)}
        >
          <p>This deletes the property with its buildings, floors, units and beds. This can not be undone.</p>
          <p className="muted" style={{ fontSize: 14 }}>If a tenant has ever lived here, you are offered to delete it with its tenancies and payments. Otherwise it stays here, hidden.</p>
        </DeleteStructureDialog>
      ) : null}
    </Card>
  );
}
