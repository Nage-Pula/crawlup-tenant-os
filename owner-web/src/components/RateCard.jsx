import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { addRecurring, deleteRecurring, getSharingRents, listRecurring, putSharingRents, updateConfig, updateRecurring } from '../api/properties.js';
import { formatPaise, paiseToInput, parseRupees } from '../lib/money.js';
import { SHARING, configPatch, formFromServer, isRateCardType, previewFor, readCard } from '../lib/rateCard.js';
import Card from './Card.jsx';
import Button from './Button.jsx';
import Field from './Field.jsx';
import Switch from './Switch.jsx';
import Chip from './Chip.jsx';
import Icon from './Icon.jsx';
import { ConfirmDialog, Dialog } from './Dialog.jsx';

const BASIS_LABEL = { per_bed: 'per bed', per_unit: 'per unit' };

function RupeeField({ label, hint, error, value, onChange, disabled, placeholder = '0' }) {
  return (
    <Field label={label} hint={hint} error={error}>
      {(p) => (
        <div className="prefixed"><span className="pre" aria-hidden="true">₹</span>
          <input {...p} className="input" inputMode="decimal" value={value} disabled={disabled} placeholder={placeholder} autoComplete="off" onChange={(e) => onChange(e.target.value)} /></div>
      )}
    </Field>
  );
}

// Add or change one monthly extra. It is saved on its own, the moment it is confirmed.
function ExtraDialog({ propertyId, extra, onClose, onSaved }) {
  const [name, setName] = useState(extra ? extra.name : '');
  const [amount, setAmount] = useState(extra ? paiseToInput(extra.amount_paise) : '');
  const [basis, setBasis] = useState(extra ? extra.basis : 'per_bed');
  const [prorate, setProrate] = useState(extra ? extra.prorate : true);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: (body) => (extra ? updateRecurring(propertyId, extra.public_id, body) : addRecurring(propertyId, body)),
    onSuccess: async () => { await onSaved(); onClose(); },
    onError: (err) => setError(err.message),
  });

  function submit(e) {
    e.preventDefault();
    const found = {};
    if (!name.trim()) found.name = 'Give the charge a name, for example Food.';
    const parsed = parseRupees(amount, { label: 'amount' });
    if (parsed.error) found.amount = parsed.error;
    setErrors(found);
    setError('');
    if (Object.keys(found).length > 0) return;
    mutation.mutate({ name: name.trim(), amount_paise: parsed.paise, basis, prorate });
  }

  return (
    <Dialog title={extra ? `Change ${extra.name}` : 'Add a monthly charge'} onClose={onClose} busy={mutation.isPending}>
      <form className="stack dlg-body" onSubmit={submit} noValidate>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <Field label="Name" error={errors.name} value={name} maxLength={60} autoComplete="off" placeholder="Food" onChange={(e) => setName(e.target.value)} />
        <RupeeField label="Amount per month" error={errors.amount} value={amount} onChange={setAmount} />
        <div className="field">
          <span className="label" id="rc-basis">Charged</span>
          <div className="segmented" role="group" aria-labelledby="rc-basis">
            <button type="button" aria-pressed={basis === 'per_bed'} onClick={() => setBasis('per_bed')}>Per bed</button>
            <button type="button" aria-pressed={basis === 'per_unit'} onClick={() => setBasis('per_unit')}>Per unit</button>
          </div>
          <span className="muted" style={{ fontSize: 14 }}>{basis === 'per_bed' ? 'Added to every tenant who takes a bed.' : 'Added to a tenant who takes a whole unit (a flat, a shop).'}</span>
        </div>
        <Switch label="Charge part months by the day" hint="The first and last month are charged for the days lived only." checked={prorate} onChange={setProrate} />
        <div className="dlg-actions">
          <Button type="submit" block disabled={mutation.isPending}>{mutation.isPending ? 'Saving' : extra ? 'Save charge' : 'Add charge'}</Button>
          <Button block variant="ghost" disabled={mutation.isPending} onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Dialog>
  );
}

function Preview({ pgLike, preview, previewType, setPreviewType, canPick }) {
  const title = pgLike ? `Preview a new ${preview.sharing.label.toLowerCase()} room` : 'Preview a new tenant';
  return (
    <Card title={title} className="rc-preview">
      <div className="stack">
        {pgLike && canPick ? (
          <div className="chip-wrap" role="group" aria-label="Sharing type to preview">
            {SHARING.map((s) => <Chip key={s.type} active={previewType === s.type} onClick={() => setPreviewType(s.type)}>{s.label}</Chip>)}
          </div>
        ) : null}
        <dl className="kv rc-kv">
          {pgLike ? (
            <>
              <div><dt>Beds created</dt><dd>{preview.beds.join(', ')}</dd></div>
              <div><dt>Rent per bed</dt><dd className="num">{preview.rent != null ? formatPaise(preview.rent) : <span className="muted">Not set yet</span>}</dd></div>
            </>
          ) : null}
          <div><dt>Deposit</dt><dd className="num">{preview.deposit != null ? formatPaise(preview.deposit) : <span className="muted">Not set (typed per tenant)</span>}</dd></div>
          <div><dt>Due date</dt><dd>{preview.dueDay ? `Day ${preview.dueDay} (a suggestion)` : <span className="muted">Not set (picked per tenant)</span>}</dd></div>
          <div>
            <dt>{pgLike ? 'Monthly extras per bed' : 'Monthly extras per unit'}</dt>
            <dd className="num">{preview.extras.length > 0 ? `${formatPaise(preview.extrasTotal)} (${preview.extras.map((x) => x.name).join(' + ')})` : <span className="muted">None</span>}</dd>
          </div>
          <div><dt>Late fee</dt><dd>{preview.lateFee ? `${formatPaise(preview.lateFee.paisePerDay)} a day after ${preview.lateFee.graceDays} days late` : <span className="muted">Off</span>}</dd></div>
        </dl>
        <p className="muted" style={{ fontSize: 14 }}>Only what you have set above is filled in. Every value can be changed when you add the room or the tenant.</p>
      </div>
    </Card>
  );
}

export default function RateCard({ property, config, canEdit }) {
  const queryClient = useQueryClient();
  const propertyId = property.public_id;
  const pgLike = isRateCardType(property.type);
  const sharingQuery = useQuery({ queryKey: ['sharingRents', propertyId], queryFn: () => getSharingRents(propertyId), enabled: pgLike });
  const extrasQuery = useQuery({ queryKey: ['recurring', propertyId], queryFn: () => listRecurring(propertyId) });
  const loading = (pgLike && sharingQuery.isPending) || extrasQuery.isPending;

  if (loading) return <p className="muted">Loading the rate card.</p>;
  if ((pgLike && sharingQuery.isError) || extrasQuery.isError) {
    const err = (sharingQuery.error || extrasQuery.error);
    return <div className="inline-error" role="alert">{err.message}</div>;
  }
  return (
    <RateCardForm
      key={propertyId}
      property={property}
      config={config}
      canEdit={canEdit}
      pgLike={pgLike}
      sharingRents={pgLike ? sharingQuery.data.sharing_rents : []}
      extras={extrasQuery.data.recurring_charges}
      queryClient={queryClient}
    />
  );
}

function RateCardForm({ property, config, canEdit, pgLike, sharingRents, extras, queryClient }) {
  const propertyId = property.public_id;
  const [form, setForm] = useState(() => formFromServer(config, sharingRents));
  const [previewType, setPreviewType] = useState('triple');
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [saved, setSaved] = useState(false);
  const [dialog, setDialog] = useState(null); // { kind: 'extra', extra } | { kind: 'remove', extra }
  const card = useMemo(() => readCard(form), [form]);
  const preview = previewFor({ type: previewType, card, extras, pgLike });

  const set = (patchValues) => { setSaved(false); setForm((f) => ({ ...f, ...patchValues })); };
  const refreshExtras = () => queryClient.invalidateQueries({ queryKey: ['recurring', propertyId] });

  const save = useMutation({
    mutationFn: async () => {
      if (pgLike) await putSharingRents(propertyId, SHARING.filter((s) => card.sharing[s.type] != null).map((s) => ({ sharing_type: s.type, rent_paise: card.sharing[s.type] })));
      await updateConfig(propertyId, configPatch(card));
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['config', propertyId] }),
        queryClient.invalidateQueries({ queryKey: ['sharingRents', propertyId] }),
        queryClient.invalidateQueries({ queryKey: ['properties'] }),
      ]);
      setSaved(true);
    },
    onError: (err) => setFormError(err.message),
  });

  function submit(e) {
    e.preventDefault();
    setSaved(false);
    setFormError('');
    setErrors(card.errors);
    if (Object.keys(card.errors).length > 0) return;
    save.mutate();
  }

  const off = !canEdit;
  return (
    <>
    <form className="rc-layout" onSubmit={submit} noValidate>
      <div className="rc-main stack">
        <p className="inline-note" role="note">These fill new rooms and tenants. You can change any value when you add one.</p>
        {off ? <p className="inline-note" role="note">Only the owner can change the rate card.</p> : null}
        {formError ? <div className="inline-error" role="alert">{formError}</div> : null}

        {pgLike ? (
          <Card title="Rent by sharing type">
            <div className="stack">
              <p className="muted">A new room of this sharing type gets these beds and this rent. One bed can still be edited on its own. Leave a row empty to type the rent for each room yourself.</p>
              {SHARING.map((s) => (
                <div className="rc-row" key={s.type}>
                  <div className="rc-row-text"><strong>{s.label}</strong><span className="muted">{s.beds} {s.beds === 1 ? 'bed' : 'beds'} per room</span></div>
                  <RupeeField label={`Rent per bed, ${s.label.toLowerCase()}`} value={form.sharing[s.type]} disabled={off} error={errors[`sharing_${s.type}`]} placeholder="Not set"
                    onChange={(v) => set({ sharing: { ...form.sharing, [s.type]: v } })} />
                </div>
              ))}
            </div>
          </Card>
        ) : null}

        <Card title="Deposit">
          <div className="stack">
            <div className="field">
              <span className="label" id="rc-dep">Deposit rule</span>
              <div className="segmented" role="group" aria-labelledby="rc-dep">
                {[['none', 'Not set'], ['months', 'Months of rent'], ['fixed', 'Fixed amount']].map(([key, text]) => (
                  <button key={key} type="button" disabled={off} aria-pressed={form.depositMode === key} onClick={() => set({ depositMode: key })}>{text}</button>
                ))}
              </div>
            </div>
            {form.depositMode === 'months' ? (
              <>
                <div className="chip-wrap" role="group" aria-label="Months of rent">
                  {[1, 2, 3].map((m) => <Chip key={m} active={form.depositMonths === String(m)} onClick={() => { if (!off) set({ depositMonths: String(m) }); }}>{m} {m === 1 ? 'month' : 'months'}</Chip>)}
                </div>
                <Field label="Months of rent" error={errors.depositMonths} hint="Filled when you add a tenant: this many months of that tenant's rent." value={form.depositMonths} disabled={off} inputMode="numeric" autoComplete="off" onChange={(e) => set({ depositMonths: e.target.value.replace(/\D/g, '').slice(0, 2) })} />
              </>
            ) : null}
            {form.depositMode === 'fixed' ? <RupeeField label="Deposit amount" error={errors.depositFixed} hint="The same deposit for every new tenant." value={form.depositFixed} disabled={off} onChange={(v) => set({ depositFixed: v })} /> : null}
            {form.depositMode === 'none' ? <p className="muted">No deposit is filled in. You type it for each tenant.</p> : null}
          </div>
        </Card>

        <Card title="Rent due day">
          <div className="stack">
            <Field label="Suggested due day" error={errors.dueDay} hint="1 to 28. Only a suggestion: every tenant can have their own day. Empty means you pick it for each tenant." value={form.dueDay} disabled={off} inputMode="numeric" autoComplete="off" placeholder="Not set" onChange={(e) => set({ dueDay: e.target.value.replace(/\D/g, '').slice(0, 2) })} />
          </div>
        </Card>

        <Card title="Charges added every month">
          <div className="stack">
            <p className="muted">Food, maintenance and the like. A new tenant starts with these, and you can change or remove any of them for that tenant.</p>
            {extras.length === 0 ? <p className="muted">None yet.</p> : (
              <ul className="rc-extras" aria-label="Monthly charges">
                {extras.map((x) => (
                  <li key={x.public_id} className="rc-extra">
                    <div className="rc-row-text">
                      <strong className="wrap-any">{x.name}</strong>
                      <span className="muted num">{formatPaise(x.amount_paise)} {BASIS_LABEL[x.basis]}{x.prorate ? ', part months by the day' : ', full month always'}</span>
                    </div>
                    {canEdit ? (
                      <span className="rc-extra-actions">
                        <Button variant="ghost" className="small" aria-label={`Change ${x.name}`} onClick={() => setDialog({ kind: 'extra', extra: x })}><Icon name="edit" size={18} />Change</Button>
                        <Button variant="danger" className="small" aria-label={`Remove ${x.name}`} onClick={() => setDialog({ kind: 'remove', extra: x })}>Remove</Button>
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            {canEdit ? <Button variant="ghost" onClick={() => setDialog({ kind: 'extra', extra: null })}><Icon name="plus" size={18} />Add a monthly charge</Button> : null}
          </div>
        </Card>

        <Card title="Late fee">
          <div className="stack">
            <Switch label="Charge a late fee" hint="Off by default. For now the settings are only kept with each new tenant; no fee is charged yet." checked={form.lateOn} disabled={off} onChange={(on) => set({ lateOn: on })} />
            {form.lateOn ? (
              <>
                <RupeeField label="Fee per day late" error={errors.latePerDay} value={form.latePerDay} disabled={off} onChange={(v) => set({ latePerDay: v })} />
                <Field label="After how many days late" error={errors.lateGrace} hint="0 to 30 days of grace." value={form.lateGrace} disabled={off} inputMode="numeric" autoComplete="off" placeholder="0" onChange={(e) => set({ lateGrace: e.target.value.replace(/\D/g, '').slice(0, 2) })} />
              </>
            ) : null}
          </div>
        </Card>

        <details className="rc-preview-mobile">
          <summary>{pgLike ? `Preview a new ${preview.sharing.label.toLowerCase()} room` : 'Preview a new tenant'}</summary>
          <Preview pgLike={pgLike} preview={preview} previewType={previewType} setPreviewType={setPreviewType} canPick />
        </details>

        {canEdit ? (
          <div className="wiz-actions">
            <Button type="submit" block disabled={save.isPending}>{save.isPending ? 'Saving' : 'Save rate card'}</Button>
            {saved ? <p className="saved-note" role="status">Saved. New rooms and tenants will use these values.</p> : null}
          </div>
        ) : null}
      </div>

      <aside className="rc-aside" aria-label="Preview">
        <Preview pgLike={pgLike} preview={preview} previewType={previewType} setPreviewType={setPreviewType} canPick />
      </aside>
    </form>

    {/* The dialogs sit outside the form: they have forms of their own, and a form inside a form submits the wrong one. */}
      {dialog && dialog.kind === 'extra' ? <ExtraDialog propertyId={propertyId} extra={dialog.extra} onClose={() => setDialog(null)} onSaved={refreshExtras} /> : null}
      {dialog && dialog.kind === 'remove' ? (
        <ConfirmDialog title={`Remove ${dialog.extra.name}?`} confirmLabel="Remove" danger onCancel={() => setDialog(null)} onConfirm={async () => { await deleteRecurring(propertyId, dialog.extra.public_id); await refreshExtras(); }}>
          <p>New tenants will not get it. Tenants who already have it keep it.</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}
