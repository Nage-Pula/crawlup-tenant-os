import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createForm, deleteForm, getFormCatalog, getPublicJoin, listFormSubmissions, listForms, updateForm } from '../api/onboarding.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { formatIstDay } from '../lib/datetime.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import { ConfirmDialog } from '../components/Dialog.jsx';
import WhatsAppIcon from '../components/WhatsAppIcon.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';
import { JoinForm, JoinHeader } from './JoinPage.jsx';

// Integrations > Onboarding forms (owner only). One public link per property: pick what to ask (Included) and what must be answered (Required), preview
// it, then share the link on WhatsApp or as a QR. Whoever fills it lands in Tenants with an "Onboarded via Form" badge.

function Qr({ text }) {
  const canvas = useRef(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    import('qrcode').then((m) => (m.default || m).toCanvas(canvas.current, text, { width: 200, margin: 2, errorCorrectionLevel: 'M' })).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [text]);
  return failed ? <p className="muted">The QR could not be drawn. Use the link.</p> : <canvas ref={canvas} width="200" height="200" className="of-qr" role="img" aria-label="QR code of the onboarding form link" />;
}

function SharePanel({ form }) {
  const [copied, setCopied] = useState(false);
  const [qr, setQr] = useState(false);
  const text = `Hi! Please fill your details for ${form.property.name} here: ${form.link}`;
  async function copy() {
    try { await navigator.clipboard.writeText(form.link); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* clipboard blocked: the link is shown to copy by hand */ }
  }
  return (
    <div className="stack" style={{ gap: 10 }}>
      <input className="input of-link" readOnly value={form.link} aria-label="Form link" onFocus={(e) => e.target.select()} />
      <div className="of-actions">
        <Button variant="ghost" onClick={copy}><Icon name="check" size={16} />{copied ? 'Copied' : 'Copy link'}</Button>
        <a className="btn wa" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer"><WhatsAppIcon size={16} />Share on WhatsApp</a>
        <Button variant="ghost" onClick={() => setQr((v) => !v)}><Icon name="qr" size={16} />{qr ? 'Hide QR' : 'QR code'}</Button>
      </div>
      {qr ? <div className="of-qr-wrap"><Qr text={form.link} /></div> : null}
    </div>
  );
}

function Editor({ form, onClose }) {
  const qc = useQueryClient();
  const catalog = useQuery({ queryKey: ['form-catalog', form.property.type], queryFn: () => getFormCatalog(form.property.type) });
  const [title, setTitle] = useState(form.title);
  const [description, setDescription] = useState(form.description || '');
  const [rows, setRows] = useState(() => Object.fromEntries(form.fields.map((f) => [f.key, { included: f.included, required: f.required, value: f.value ?? '' }])));
  const [earliest, setEarliest] = useState(form.earliest_move_in || '');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);
  const save = useMutation({
    mutationFn: () => updateForm(form.public_id, {
      title, description: description.trim() ? description.trim() : null, earliest_move_in: earliest || null,
      fields: Object.entries(rows).map(([key, r]) => ({ key, included: r.included, required: r.required, ...(key === 'agreed_rent' && r.included ? { value: Number(r.value) } : {}) })),
    }),
    onSuccess: async () => { setError(''); await qc.invalidateQueries({ queryKey: ['onboarding-forms'] }); },
    onError: (e) => setError(e.message),
  });
  const showPreview = useMutation({ mutationFn: async () => { await save.mutateAsync(); return getPublicJoin(form.slug); }, onSuccess: (p) => setPreview(p), onError: (e) => setError(e.message) });
  if (catalog.isPending) return <ScreenSkeleton />;
  if (catalog.isError) return <ErrorState error={catalog.error} onRetry={() => catalog.refetch()} />;
  const set = (key, patch) => setRows((r) => ({ ...r, [key]: { ...r[key], ...patch } }));
  return (
    <Card title="Edit this form" action={<Button variant="ghost" onClick={onClose}>Close</Button>}>
      <div className="stack">
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <Field label="Form title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} autoComplete="off" />
        <Field label="Short message at the top (optional)" hint="For example: house rules, or what to keep ready.">
          {(p) => <textarea {...p} className="input" rows={2} maxLength={400} value={description} onChange={(e) => setDescription(e.target.value)} />}
        </Field>
        <Field label="Earliest move-in date allowed" hint="People who already live here can pick any date from this day on. Leave empty to allow any past date." type="date" value={earliest} onChange={(e) => setEarliest(e.target.value)} />
        {catalog.data.groups.map((g) => (
          <fieldset className="of-group" key={g.key}>
            <legend>{g.label}</legend>
            {catalog.data.fields.filter((f) => f.group === g.key).map((f) => {
              const r = rows[f.key] || { included: false, required: false, value: '' };
              return (
                <div className="of-field" key={f.key}>
                  <div className="of-field-main">
                    <span className="of-field-name wrap-any">{f.label}{f.locked ? <span className="muted"> (always asked)</span> : null}</span>
                    {f.note ? <span className="muted of-field-note">{f.note}</span> : null}
                  </div>
                  <label className="of-check"><input type="checkbox" checked={r.included} disabled={f.locked} onChange={(e) => set(f.key, { included: e.target.checked, required: e.target.checked ? r.required : false })} />Included</label>
                  {f.host_only ? null : <label className="of-check"><input type="checkbox" checked={r.required} disabled={f.locked || !r.included} onChange={(e) => set(f.key, { required: e.target.checked })} />Required</label>}
                  {f.host_only && r.included ? (
                    <div className="prefixed of-rent"><span className="pre" aria-hidden="true">₹</span><input className="input" inputMode="numeric" aria-label="Agreed monthly rent in rupees" value={r.value} onChange={(e) => set(f.key, { value: e.target.value.replace(/[^\d]/g, '') })} /></div>
                  ) : null}
                </div>
              );
            })}
          </fieldset>
        ))}
        <div className="of-actions">
          <Button disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving' : 'Save form'}</Button>
          <Button variant="ghost" disabled={showPreview.isPending} onClick={() => showPreview.mutate()}><Icon name="eye" size={16} />Save and preview</Button>
        </div>
        {save.isSuccess && !save.isPending ? <p className="saved-note" role="status">Saved. The link shows these fields now.</p> : null}
        {preview ? <div className="of-preview"><JoinHeader page={preview} /><JoinForm page={preview} slug={form.slug} preview /></div> : null}
      </div>
    </Card>
  );
}

function Submissions({ form }) {
  const q = useQuery({ queryKey: ['form-submissions', form.public_id], queryFn: () => listFormSubmissions(form.public_id) });
  if (q.isPending) return <p className="muted">Loading</p>;
  if (q.isError) return <p className="inline-error" role="alert">{q.error.message}</p>;
  if (q.data.submissions.length === 0) return <p className="muted">No one has filled this form yet.</p>;
  const LABEL = { stay_created: 'Stay created', pending_stay: 'Choose the stay', existing_tenant: 'Already a tenant' };
  return (
    <ul className="of-subs">
      {q.data.submissions.map((s) => (
        <li key={s.public_id}>
          {s.tenant ? <Link to={`/tenants/${s.tenant.public_id}`} className="wrap-any">{s.tenant.name}</Link> : <span>Removed tenant</span>}
          <span className="muted">{s.reference} · {formatIstDay(s.created_at)}</span>
          <span className={`occ-chip ${s.outcome === 'stay_created' ? 'occupied' : 'vacant'}`}>{LABEL[s.outcome] || s.outcome}</span>
        </li>
      ))}
    </ul>
  );
}

export default function OnboardingForms() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const { properties } = useSelectedProperty();
  const [propertyId, setPropertyId] = useState('');
  const [editing, setEditing] = useState(params.get('form') || null);
  const [showSubs, setShowSubs] = useState(null);
  const [error, setError] = useState('');
  const [askDelete, setAskDelete] = useState(null);
  const forms = useQuery({ queryKey: ['onboarding-forms'], queryFn: listForms });
  const make = useMutation({
    mutationFn: () => createForm({ property_id: propertyId || properties[0].public_id }),
    onSuccess: async (r) => { setError(''); await qc.invalidateQueries({ queryKey: ['onboarding-forms'] }); setEditing(r.form.public_id); },
    onError: (e) => setError(e.message),
  });
  const toggle = useMutation({ mutationFn: ({ id, on }) => updateForm(id, { is_active: on }), onSuccess: () => qc.invalidateQueries({ queryKey: ['onboarding-forms'] }), onError: (e) => setError(e.message) });
  const remove = useMutation({
    mutationFn: (id) => deleteForm(id),
    onSuccess: async (_r, id) => { setError(''); if (editing === id) setEditing(null); if (showSubs === id) setShowSubs(null); await qc.invalidateQueries({ queryKey: ['onboarding-forms'] }); },
    onError: (e) => setError(e.message),
  });
  const list = forms.data ? forms.data.forms : [];
  const open = (id) => { setEditing(id); if (params.get('form')) setParams({}, { replace: true }); };
  return (
    <AppShell>
      <PageHeader eyebrow="Owner only" title="Onboarding forms" onBack={() => window.history.back()} />
      <div className="stack integrations">
        <p className="inline-note" role="note">Send one link to a new tenant. They fill in the details you choose, once, and appear in Tenants straight away. They can not change it afterwards: you can edit everything on their Tenants page.</p>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <Card title="Make a new form">
          <div className="stack">
            <Field label="Property">
              {(p) => (
                <select {...p} className="input" value={propertyId || (properties[0] ? properties[0].public_id : '')} onChange={(e) => setPropertyId(e.target.value)}>
                  {properties.map((x) => <option key={x.public_id} value={x.public_id}>{x.name}</option>)}
                </select>
              )}
            </Field>
            <Button disabled={make.isPending || properties.length === 0} onClick={() => make.mutate()}><Icon name="plus" size={18} />{make.isPending ? 'Making' : 'Make a form'}</Button>
          </div>
        </Card>
        {forms.isPending ? <ScreenSkeleton /> : forms.isError ? <ErrorState error={forms.error} onRetry={() => forms.refetch()} /> : list.length === 0 ? (
          <EmptyState icon="tenants" title="No form yet" text="Make a form for a property and share its link with new tenants." />
        ) : list.map((f) => (
          <Card key={f.public_id} title={f.title} action={
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <span className={`occ-chip ${f.is_active ? 'occupied' : 'vacant'}`}>{f.is_active ? 'Taking invitees' : 'Paused'}</span>
              <button type="button" className="icon-btn" aria-label={`Delete form ${f.title}`} title="Delete form" onClick={() => setAskDelete(f)}><Icon name="trash" size={18} /></button>
            </span>
          }>
            <div className="stack">
              <p className="muted wrap-any" style={{ margin: 0 }}>{f.property.name} · {f.submissions} {f.submissions === 1 ? 'person' : 'people'} filled it</p>
              <SharePanel form={f} />
              <div className="of-actions">
                <Button variant={f.is_active ? 'ghost' : undefined} disabled={toggle.isPending} onClick={() => toggle.mutate({ id: f.public_id, on: !f.is_active })}>
                  <Icon name={f.is_active ? 'pause' : 'play'} size={16} />{f.is_active ? 'Pause' : 'Continue'}
                </Button>
                <Button variant="ghost" onClick={() => open(editing === f.public_id ? null : f.public_id)}><Icon name="edit" size={16} />{editing === f.public_id ? 'Close editor' : 'Choose fields and preview'}</Button>
                <Button variant="ghost" onClick={() => setShowSubs(showSubs === f.public_id ? null : f.public_id)}><Icon name="tenants" size={16} />Who filled it</Button>
              </div>
              {showSubs === f.public_id ? <Submissions form={f} /> : null}
            </div>
            {editing === f.public_id ? <div style={{ marginTop: 12 }}><Editor key={f.public_id} form={f} onClose={() => open(null)} /></div> : null}
          </Card>
        ))}
      </div>
      {askDelete ? (
        <ConfirmDialog title={`Delete "${askDelete.title}"?`} confirmLabel="Delete form" danger onCancel={() => setAskDelete(null)} onConfirm={() => remove.mutateAsync(askDelete.public_id)}>
          <p>Its link stops working for good. People who already filled it stay in Tenants.</p>
        </ConfirmDialog>
      ) : null}
    </AppShell>
  );
}
