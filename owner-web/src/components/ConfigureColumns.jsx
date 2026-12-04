import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { applyHeadDefault, createChargeHead, listChargeHeads, listUnitDefaults, setUnitDefault, updateChargeHead } from '../api/ledgerSheet.js';
import { formatPaise, paiseToInput, parseRupees } from '../lib/money.js';
import { Dialog } from './Dialog.jsx';
import Button from './Button.jsx';
import Field from './Field.jsx';
import Switch from './Switch.jsx';
import { Spinner } from './Spinner.jsx';

const MODES = [
  ['fixed_monthly', 'Fixed every month (same amount, billed automatically)'],
  ['variable_monthly', 'Varies (you type the amount each month)'],
  ['meter_ocr', 'From meter readings (Utilities)'],
];
const METER_CODES = ['electricity', 'water', 'gas'];

// Per-unit recurring amounts of one column: Flat 101 Water = Rs 400, Dustbin = Rs 100 ...
function UnitAmounts({ head }) {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['charge-head-units', head.public_id], queryFn: () => listUnitDefaults(head.public_id) });
  const [draft, setDraft] = useState({});
  const [message, setMessage] = useState('');
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['charge-head-units', head.public_id] }), qc.invalidateQueries({ queryKey: ['rent-sheet'] })]);
  const save = useMutation({
    mutationFn: ({ tenancyId, amount }) => setUnitDefault(head.public_id, { tenancy_id: tenancyId, amount_paise: amount }),
    onSuccess: async () => { setMessage('Saved.'); await refresh(); },
    onError: (e) => setMessage(e.message),
  });
  const applyAll = useMutation({
    mutationFn: () => applyHeadDefault(head.public_id),
    onSuccess: async (r) => { setMessage(`Applied to ${r.applied} unit${r.applied === 1 ? '' : 's'}.`); await refresh(); },
    onError: (e) => setMessage(e.message),
  });
  if (query.isPending) return <Spinner />;
  if (query.isError) return <p className="field-error" role="alert">{query.error.message}</p>;
  const units = query.data.units;
  return (
    <div className="stack cc-units" style={{ gap: 8 }}>
      {head.default_amount_paise ? (
        <Button variant="ghost" disabled={applyAll.isPending} onClick={() => { setMessage(''); applyAll.mutate(); }}>
          {applyAll.isPending ? 'Applying' : `Give every unit without an amount ${formatPaise(head.default_amount_paise)}`}
        </Button>
      ) : null}
      {units.length === 0 ? <p className="muted">No one is staying here yet.</p> : units.map((u) => {
        const shown = draft[u.tenancy_id] !== undefined ? draft[u.tenancy_id] : (u.amount_paise ? paiseToInput(u.amount_paise) : '');
        const dirty = draft[u.tenancy_id] !== undefined;
        return (
          <div className="cc-unit-row" key={u.tenancy_id}>
            <span className="cc-unit-name wrap-any"><strong>{u.unit_label}</strong><span className="muted"> {u.tenant_name}</span></span>
            <input className="input cc-amount" inputMode="decimal" aria-label={`${head.label} for ${u.unit_label}, rupees a month`} placeholder="none" value={shown}
              onChange={(e) => setDraft((d) => ({ ...d, [u.tenancy_id]: e.target.value }))} />
            <Button variant="ghost" disabled={!dirty || save.isPending} onClick={() => {
              const text = String(shown).trim();
              if (text === '') { save.mutate({ tenancyId: u.tenancy_id, amount: null }); } else {
                const r = parseRupees(text, { allowZero: true, label: 'amount' });
                if (r.error) { setMessage(r.error); return; }
                save.mutate({ tenancyId: u.tenancy_id, amount: r.paise });
              }
              setDraft((d) => { const { [u.tenancy_id]: _gone, ...rest } = d; return rest; });
            }}>Save</Button>
          </div>
        );
      })}
      {message ? <p className="muted" role="status" style={{ fontSize: 14 }}>{message}</p> : null}
      <p className="muted" style={{ fontSize: 13 }}>{head.billing_mode === 'fixed_monthly' ? 'A unit with an amount is billed this much every month from this month. Clearing it stops it from the next month.' : 'This is only a reminder of the usual amount. You type the real amount on the sheet each month.'}</p>
    </div>
  );
}

function HeadRow({ head, propertyId }) {
  const qc = useQueryClient();
  const [label, setLabel] = useState(head.label);
  const [amount, setAmount] = useState(head.default_amount_paise ? paiseToInput(head.default_amount_paise) : '');
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const done = () => Promise.all([qc.invalidateQueries({ queryKey: ['charge-heads', propertyId] }), qc.invalidateQueries({ queryKey: ['rent-sheet'] })]);
  const change = useMutation({
    mutationFn: (body) => updateChargeHead(head.public_id, body),
    onSuccess: async () => { setError(''); await done(); },
    onError: (e) => { setError(e.message); setLabel(head.label); },
  });
  const canMeter = METER_CODES.includes(head.code);
  return (
    <li className={`cc-head${head.is_active ? '' : ' off'}`}>
      <div className="cc-head-top">
        <input className="input cc-label" aria-label={`Name of the ${head.label} column`} value={label} maxLength={60}
          onChange={(e) => setLabel(e.target.value)} onBlur={() => { const t = label.trim(); if (t && t !== head.label) change.mutate({ label: t }); else setLabel(head.label); }} />
        {head.is_rent ? <span className="muted cc-fixed">Always on</span> : (
          <Switch label={head.is_active ? 'On' : 'Off'} checked={head.is_active} disabled={change.isPending} onChange={(v) => change.mutate({ is_active: v })} />
        )}
      </div>
      {head.is_rent ? <p className="muted" style={{ fontSize: 13 }}>Rent comes from each tenancy.</p> : (
        <div className="stack" style={{ gap: 8 }}>
          <Field label="How it is billed">
            {(p) => (
              <select {...p} className="select" value={head.billing_mode} disabled={change.isPending} onChange={(e) => change.mutate({ billing_mode: e.target.value })}>
                {MODES.filter(([v]) => v !== 'meter_ocr' || canMeter).map(([v, t]) => <option key={v} value={v}>{t}</option>)}
              </select>
            )}
          </Field>
          {head.billing_mode !== 'meter_ocr' ? (
            <>
              <Field label="Usual amount for a unit (Rs a month, optional)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="for example 100"
                onBlur={() => {
                  const text = amount.trim();
                  if (text === '') { if (head.default_amount_paise) change.mutate({ default_amount_paise: null }); return; }
                  const r = parseRupees(text, { allowZero: true, label: 'amount' });
                  if (r.error) { setError(r.error); return; }
                  if (r.paise !== head.default_amount_paise) change.mutate({ default_amount_paise: r.paise });
                }} />
              <Button variant="ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? 'Hide unit amounts' : 'Set amounts for each unit'}</Button>
              {open && head.is_active ? <UnitAmounts head={head} /> : null}
              {open && !head.is_active ? <p className="muted">Switch the column on first.</p> : null}
            </>
          ) : <p className="muted" style={{ fontSize: 13 }}>Filled from the meter readings and bills in Utilities.</p>}
        </div>
      )}
      {error ? <p className="field-error" role="alert">{error}</p> : null}
    </li>
  );
}

// The "Configure columns" drawer: add a column, rename it, switch it on or off, set the usual amount and each unit's monthly amount.
export default function ConfigureColumns({ propertyId, propertyName, onClose }) {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['charge-heads', propertyId], queryFn: () => listChargeHeads(propertyId) });
  const [label, setLabel] = useState('');
  const [mode, setMode] = useState('fixed_monthly');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const add = useMutation({
    mutationFn: (body) => createChargeHead(propertyId, body),
    onSuccess: async () => { setLabel(''); setAmount(''); setError(''); await Promise.all([qc.invalidateQueries({ queryKey: ['charge-heads', propertyId] }), qc.invalidateQueries({ queryKey: ['rent-sheet'] })]); },
    onError: (e) => setError(e.message),
  });
  function submit(e) {
    e.preventDefault();
    setError('');
    const body = { label: label.trim(), billing_mode: mode };
    if (!body.label) { setError('Enter a name for the column.'); return; }
    if (amount.trim() !== '') {
      const r = parseRupees(amount, { allowZero: true, label: 'amount' });
      if (r.error) { setError(r.error); return; }
      body.default_amount_paise = r.paise;
    }
    add.mutate(body);
  }
  return (
    <Dialog title={`Columns of ${propertyName || 'this property'}`} onClose={onClose}>
      <div className="stack dlg-body cc-body">
        <p className="muted" style={{ fontSize: 14 }}>These are the columns of the Master Sheet on the Rent page. Only the ones switched on are shown.</p>
        {query.isPending ? <Spinner /> : query.isError ? <p className="field-error" role="alert">{query.error.message}</p> : (
          <ul className="cc-list">
            {query.data.charge_heads.map((h) => <HeadRow key={`${h.public_id}-${h.label}-${h.billing_mode}-${h.is_active}`} head={h} propertyId={propertyId} />)}
          </ul>
        )}
        <form className="stack cc-add" onSubmit={submit} noValidate>
          <h3 style={{ fontSize: 16 }}>Add a custom column</h3>
          <Field label="Name" value={label} maxLength={60} placeholder="for example Dustbin, WiFi, Food" onChange={(e) => setLabel(e.target.value)} autoComplete="off" />
          <Field label="How it is billed">
            {(p) => <select {...p} className="select" value={mode} onChange={(e) => setMode(e.target.value)}>{MODES.filter(([v]) => v !== 'meter_ocr').map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>}
          </Field>
          <Field label="Usual amount (Rs a month, optional)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          {error ? <div className="inline-error" role="alert">{error}</div> : null}
          <Button type="submit" block disabled={add.isPending}>{add.isPending ? 'Adding' : 'Add column'}</Button>
        </form>
        <Button variant="ghost" block onClick={onClose}>Done</Button>
      </div>
    </Dialog>
  );
}
