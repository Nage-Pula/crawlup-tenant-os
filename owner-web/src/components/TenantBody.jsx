import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { addExtra, addOccupant, archiveTenant, getTenancy, getTenant, removeOccupant, restoreTenant, retryOpeningBalance, sendReminder, stopExtra } from '../api/rent.js';
import { useAuth } from '../state/AuthContext.jsx';
import { useRefreshMoney } from '../state/useMoney.js';
import { useUpi } from '../state/useUpi.js';
import { formatPaise, parseRupees } from '../lib/money.js';
import { formatDay, formatMonth } from '../lib/ist.js';
import { initials } from '../lib/initials.js';
import { kindLabel, methodLabel, reminderText, whatsappUrl } from '../lib/receipt.js';
import { isWholeUnit } from '../lib/units.js';
import DeleteRecordDialog from './DeleteRecord.jsx';
import { deleteCharge, deletePayment, deleteTenancy, deleteTenant, previewDeleteTenancy, previewDeleteTenant } from '../api/records.js';
import { gstLabel } from '../lib/propertyConfig.js';
import { TYPE_LABEL } from '../lib/utilities.js';
import BillFile from './BillFile.jsx';
import Card from './Card.jsx';
import Badge from './Badge.jsx';
import Button from './Button.jsx';
import Chip from './Chip.jsx';
import ChipRow from './ChipRow.jsx';
import Field from './Field.jsx';
import Switch from './Switch.jsx';
import Icon from './Icon.jsx';
import StatusBadge from './StatusBadge.jsx';
import EmptyState from './EmptyState.jsx';
import ErrorState from './ErrorState.jsx';
import { ScreenSkeleton } from './Spinner.jsx';
import PayLinkCard from './PayLinkCard.jsx';
import TenantAppAccess from './TenantAppAccess.jsx';
import TenantLoginLink from './TenantLoginLink.jsx';
import TenancyDocuments from './TenancyDocuments.jsx';
import TenantProfileEdit from './TenantProfileEdit.jsx';

// All the data of one tenant screen: the tenant, and the tenancy that is open (or the one picked).
export function useTenantData(tenantId) {
  const tenantQuery = useQuery({ queryKey: ['tenant', tenantId], queryFn: () => getTenant(tenantId) });
  const [picked, setPicked] = useState(null);
  const data = tenantQuery.data;
  const tenancies = data ? data.tenancies : [];
  const activeId = (picked && tenancies.some((x) => x.public_id === picked) && picked)
    || (data && data.current_tenancy ? data.current_tenancy.public_id : null)
    || (tenancies[0] ? tenancies[0].public_id : null);
  const tenancyQuery = useQuery({ queryKey: ['tenancy', activeId], queryFn: () => getTenancy(activeId), enabled: Boolean(activeId) });
  return { tenantQuery, tenancyQuery, data, tenancies, activeId, setPicked };
}

export function TenantHeader({ tenant, tenancy, level = 2 }) {
  const Heading = `h${level}`;
  return (
    <>
      <div className="avatar" aria-hidden="true">{initials(tenant.name)}</div>
      <div className="stack" style={{ gap: 4, minWidth: 0, alignItems: 'flex-start' }}>
        <Heading className="wrap-any" style={{ fontSize: level === 1 ? 24 : 20, maxWidth: '100%' }}>{tenant.name}</Heading>
        <span className="wrap-any" style={{ fontSize: 14, color: 'var(--sky)' }}>
          {tenancy ? tenancy.unit.label : tenant.business_name || 'No unit yet'}
        </span>
        <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {tenant.status === 'archived' ? <Badge>Archived</Badge> : null}
          {tenancy && tenancy.status === 'ended' ? <Badge>Moved out</Badge> : null}
        </span>
      </div>
    </>
  );
}

function utilityName(c) {
  const u = c.utility;
  const label = u ? TYPE_LABEL[u.utility_type] : null;
  return label && !(u.utility_type === 'other') ? label : c.description.replace(/\s\d{4}-\d{2}.*$/, '') || 'Utility';
}

// Opening money (a deposit already held, dues from before the app) that was agreed but is not in the ledger yet. The button finishes it,
// once: pressing it again changes nothing.
function OpeningPending({ tenancy, canEdit }) {
  const refresh = useRefreshMoney();
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const retry = useMutation({
    mutationFn: () => retryOpeningBalance(tenancy.public_id),
    onSuccess: async () => { setError(''); setDone(true); await refresh(); },
    onError: (err) => { setDone(false); setError(err.message); },
  });
  if (done) return <div className="notice blue" role="status"><strong>Opening balance added.</strong><span>It is in the ledger now, with no receipt.</span></div>;
  if (!tenancy.opening || !tenancy.opening.pending) return null;
  return (
    <div className="notice red" role="alert">
      <strong>The opening balance was not saved</strong>
      <span>{formatPaise(tenancy.opening.deposit_paise)} deposit held and {formatPaise(tenancy.opening.due_paise)} due from before CrawlUP are not in the ledger yet.</span>
      {error ? <span className="field-error">{error}</span> : null}
      {canEdit ? <Button disabled={retry.isPending} onClick={() => { setError(''); retry.mutate(); }}>{retry.isPending ? 'Adding' : 'Retry opening balance'}</Button> : null}
    </div>
  );
}

function Ledger({ tenancy, owner = false }) {
  const refresh = useRefreshMoney();
  const [removing, setRemoving] = useState(null);
  const charges = tenancy.ledger.charges;
  return (
    <Card title="Rent and charges">
      {charges.length === 0 ? (
        <p className="muted">No bill yet. The first one is made when its month starts.</p>
      ) : (
        <div className="stack" style={{ gap: 0 }}>
          {charges.map((c) => (
            <div className="list-row ledger-row" key={c.public_id}>
              <div className="grow">
                <span className="t wrap-any">{c.kind === 'extra' ? c.description : c.kind === 'utility' ? utilityName(c) : 'Rent'}, {formatMonth(c.period_start)}</span>
                <span className="s">
                  Due {formatDay(c.due_date)}
                  {c.kind === 'utility' && c.utility && c.utility.units != null ? `, ${c.utility.units} units` : ''}
                  {c.days_charged < c.days_in_period ? `, ${c.days_charged} of ${c.days_in_period} days` : ''}
                  {c.gst_paise > 0 ? `, GST ${formatPaise(c.gst_paise)}` : ''}
                </span>
              </div>
              <div className="stack" style={{ gap: 4, alignItems: 'flex-end', flex: 'none' }}>
                <span className="num amt">{formatPaise(c.amount_paise)}</span>
                <StatusBadge status={c.status} />
                {c.status === 'partial' || (c.status === 'overdue' && c.paid_paise > 0) ? (
                  <span className="s">{formatPaise(c.outstanding_paise)} left</span>
                ) : null}
                {c.kind === 'utility' && c.utility && c.utility.has_file ? <BillFile billId={c.utility.bill_id} label="View the bill" className="small ledger-file" /> : null}
                {owner && c.kind === 'opening' ? <button type="button" className="del-link" onClick={() => setRemoving(c)}><Icon name="trash" size={16} />Delete charge</button> : null}
              </div>
            </div>
          ))}
        </div>
      )}
      {removing ? (
        <DeleteRecordDialog title="Delete this charge?" confirmLabel="Delete charge" onClose={(done) => { setRemoving(null); if (done) refresh(); }}
          run={async (reason) => { await deleteCharge(removing.public_id, reason); await refresh(); }}>
          <p>The {formatPaise(removing.amount_paise)} opening balance of {formatMonth(removing.period_start)} is removed. Any payment already put on it goes back to advance credit, and the amount due is worked out again straight away.</p>
        </DeleteRecordDialog>
      ) : null}
    </Card>
  );
}

function Payments({ tenancy, owner = false }) {
  const refresh = useRefreshMoney();
  const [removing, setRemoving] = useState(null);
  const list = tenancy.ledger.payments;
  return (
    <Card title="Payments">
      {list.length === 0 ? (
        <p className="muted">No payment recorded yet.</p>
      ) : (
        <div className="stack" style={{ gap: 0 }}>
          {list.map((p) => (
            <div key={p.public_id} className="pay-row-wrap">
              <Link to={`/payments/${p.public_id}`} className="list-row pay-row">
                <div className="grow">
                  <span className="t">{kindLabel(p.kind)}, receipt {p.receipt_no}</span>
                  <span className="s">{formatDay(p.paid_on)}, {methodLabel(p.method)}</span>
                </div>
                <div className="stack" style={{ gap: 4, alignItems: 'flex-end', flex: 'none' }}>
                  <span className="num amt">{formatPaise(p.amount_paise)}</span>
                  {p.status === 'reversed' ? <Badge tone="overdue">Reversed</Badge> : null}
                </div>
              </Link>
              {owner ? <button type="button" className="del-link" onClick={() => setRemoving(p)}><Icon name="trash" size={16} />Delete / undo payment</button> : null}
            </div>
          ))}
        </div>
      )}
      {removing ? (
        <DeleteRecordDialog title="Delete this payment?" confirmLabel="Delete payment" onClose={(done) => { setRemoving(null); if (done) refresh(); }}
          run={async (reason) => { await deletePayment(removing.public_id, reason); await refresh(); }}>
          <p>Receipt {removing.receipt_no} of {formatPaise(removing.amount_paise)} is removed for good. The bills it paid are unpaid again and the amount due is restored straight away. Use this for a payment typed in by mistake. If the money really came and went, reverse it instead and keep the receipt.</p>
        </DeleteRecordDialog>
      ) : null}
    </Card>
  );
}

function Occupants({ tenancy, canEdit }) {
  const refresh = useRefreshMoney();
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const add = useMutation({
    mutationFn: () => addOccupant(tenancy.public_id, { name: name.trim() }),
    onSuccess: async () => { setName(''); setError(''); await refresh(); },
    onError: (err) => setError(err.message),
  });
  const remove = useMutation({
    mutationFn: (id) => removeOccupant(tenancy.public_id, id),
    onSuccess: refresh,
    onError: (err) => setError(err.message),
  });
  return (
    <Card title="People living here">
      <div className="stack">
        {tenancy.occupants.length === 0 ? <p className="muted">Only the tenant. Add family or flatmates below.</p> : null}
        {tenancy.occupants.map((o) => (
          <div className="list-row" key={o.public_id}>
            <div className="grow"><span className="t wrap-any">{o.name}</span>{o.relation ? <span className="s">{o.relation}</span> : null}</div>
            {canEdit ? <Button variant="ghost" aria-label={`Remove ${o.name}`} onClick={() => remove.mutate(o.public_id)} disabled={remove.isPending}><Icon name="x" size={18} /></Button> : null}
          </div>
        ))}
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {canEdit ? (
          <form className="inline-add" onSubmit={(e) => { e.preventDefault(); if (name.trim()) add.mutate(); }}>
            <input className="input" aria-label="Name of the person to add" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="off" />
            <Button type="submit" disabled={add.isPending || !name.trim()}>Add</Button>
          </form>
        ) : null}
      </div>
    </Card>
  );
}

function Extras({ tenancy, canEdit }) {
  const refresh = useRefreshMoney();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', amount: '', prorate: true });
  const [error, setError] = useState('');
  const add = useMutation({
    mutationFn: (body) => addExtra(tenancy.public_id, body),
    onSuccess: async () => { setForm({ name: '', amount: '', prorate: true }); setOpen(false); setError(''); await refresh(); },
    onError: (err) => setError(err.message),
  });
  const stop = useMutation({ mutationFn: (id) => stopExtra(tenancy.public_id, id), onSuccess: refresh, onError: (err) => setError(err.message) });
  const active = tenancy.extras.filter((x) => x.active);

  function submit(e) {
    e.preventDefault();
    const amount = parseRupees(form.amount, { label: 'amount' });
    if (!form.name.trim()) { setError('Enter a name, for example Maintenance.'); return; }
    if (amount.error) { setError(amount.error); return; }
    add.mutate({ name: form.name.trim(), amount_paise: amount.paise, prorate: form.prorate });
  }

  return (
    <Card title="Monthly extras">
      <div className="stack">
        {active.length === 0 ? <p className="muted">No extra charges. Maintenance or food can be added here.</p> : null}
        {active.map((x) => (
          <div className="list-row" key={x.public_id}>
            <div className="grow"><span className="t wrap-any">{x.name}</span><span className="s">{x.prorate ? 'Part months by the day' : 'Full amount every month'}</span></div>
            <span className="num amt">{formatPaise(x.amount_paise)}</span>
            {canEdit ? <Button variant="ghost" onClick={() => stop.mutate(x.public_id)} disabled={stop.isPending}>Stop</Button> : null}
          </div>
        ))}
        {error && !open ? <div className="inline-error" role="alert">{error}</div> : null}
        {canEdit && !open ? <Button variant="ghost" onClick={() => setOpen(true)}><Icon name="plus" size={18} />Add extra</Button> : null}
        {open ? (
          <form className="stack" onSubmit={submit} noValidate>
            {error ? <div className="inline-error" role="alert">{error}</div> : null}
            <Field label="Name" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} maxLength={80} autoComplete="off" />
            <Field label="Amount per month">
              {(p) => (
                <div className="prefixed"><span className="pre" aria-hidden="true">₹</span>
                  <input {...p} className="input" inputMode="decimal" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} autoComplete="off" /></div>
              )}
            </Field>
            <Switch label="Charge part months by the day" checked={form.prorate} onChange={(on) => setForm((f) => ({ ...f, prorate: on }))} />
            <div className="row"><Button type="submit" disabled={add.isPending}>{add.isPending ? 'Adding' : 'Add extra'}</Button><Button variant="ghost" onClick={() => { setOpen(false); setError(''); }}>Cancel</Button></div>
          </form>
        ) : null}
      </div>
    </Card>
  );
}

function Details({ tenant, tenancy }) {
  const rows = [
    ['Phone', tenant.phone.replace(/^\+91/, '+91 ')],
    tenant.email ? ['Email', tenant.email] : null,
    tenant.id_proof_type ? ['ID', `${tenant.id_proof_type.replace('_', ' ')} ending ${tenant.id_last4 || '----'}`] : null,
    tenant.business_name ? ['Business', tenant.business_name] : null,
    tenant.gstin ? ['GSTIN', tenant.gstin] : null,
    tenant.notes ? ['Notes', tenant.notes] : null,
    tenancy ? ['Rent is due on day', String(tenancy.due_day)] : null,
    tenancy ? ['Part month rent', tenancy.proration_enabled ? 'By the day' : 'Full month'] : null,
    tenancy ? ['GST', tenancy.gst_enabled ? gstLabel(tenancy.gst_rate_bps) : 'Not charged'] : null,
    tenancy ? ['Yearly increase', tenancy.escalation_enabled ? `${tenancy.escalation_pct_bps / 100} percent every ${tenancy.escalation_cycle_months} months, next ${formatDay(tenancy.next_escalation_on)}` : 'Off'] : null,
    tenancy && tenancy.end_reason ? ['Moved out because', tenancy.end_reason] : null,
  ].filter(Boolean);
  return (
    <Card title="Details">
      {rows.map(([k, v]) => (
        <div className="list-row" key={k}><span className="k">{k}</span><span className="v wrap-any">{v}</span></div>
      ))}
    </Card>
  );
}

const REMIND_ERR = {
  not_configured: 'CrawlUP WhatsApp sending is not set up on this server yet.',
  send_failed: 'WhatsApp could not send it. Try again, or share it from your own WhatsApp.',
  nothing_due: 'Nothing is due for this tenant.',
  no_phone: 'This tenant has no phone number.',
  error: 'Could not send. Try again.',
};

// Remind sends the rent reminder from the CrawlUP WhatsApp number (server side). Only after a failure, a small secondary link offers wa.me.
function RemindQuick({ tenancyId, shareUrl }) {
  const refresh = useRefreshMoney();
  const [state, setState] = useState({ phase: 'idle', reason: null });
  async function go() {
    setState({ phase: 'sending', reason: null });
    try {
      const r = await sendReminder(tenancyId);
      setState({ phase: r.sent ? 'sent' : 'failed', reason: r.sent ? null : r.reason });
      if (r.sent && refresh) refresh();
    } catch { setState({ phase: 'failed', reason: 'error' }); }
  }
  const failed = state.phase === 'failed';
  return (
    <>
      <button type="button" className="quick warm" onClick={go} disabled={state.phase === 'sending' || state.phase === 'sent'}>
        <Icon name="send" /><span>{state.phase === 'sending' ? 'Sending' : state.phase === 'sent' ? '\u2713 Sent' : failed ? 'Try again' : 'Remind'}</span>
      </button>
      {failed ? (
        <p className="field-error" role="alert" style={{ gridColumn: '1 / -1', fontSize: 13 }}>
          {REMIND_ERR[state.reason] || REMIND_ERR.error}{shareUrl && state.reason !== 'nothing_due' && state.reason !== 'no_phone' ? <> <a href={shareUrl} target="_blank" rel="noopener noreferrer">Share from my WhatsApp</a></> : null}
        </p>
      ) : null}
    </>
  );
}

export default function TenantBody({ tenantId }) {
  const { user } = useAuth();
  const owner = Boolean(user && user.role === 'owner');
  const refresh = useRefreshMoney();
  const { tenantQuery, tenancyQuery, data, tenancies, activeId, setPicked } = useTenantData(tenantId);
  const ty = tenancyQuery.data ? tenancyQuery.data.tenancy : null;
  const upi = useUpi(ty ? ty.property.public_id : null);
  const [archiveError, setArchiveError] = useState('');
  const navigate = useNavigate();
  const [removing, setRemoving] = useState(null); // 'tenant' | 'tenancy'
  const archive = useMutation({
    mutationFn: (archived) => (archived ? archiveTenant(tenantId) : restoreTenant(tenantId)),
    onSuccess: async () => { setArchiveError(''); await refresh(); },
    onError: (err) => setArchiveError(err.message),
  });

  if (tenantQuery.isPending) return <ScreenSkeleton />;
  if (tenantQuery.isError) {
    if (tenantQuery.error.status === 404) return <EmptyState icon="users" title="Tenant not found" text="This tenant does not exist or belongs to another account." action={<Link to="/tenants" className="btn">Back to tenants</Link>} />;
    return <ErrorState error={tenantQuery.error} onRetry={() => tenantQuery.refetch()} />;
  }
  const tenant = data.tenant;
  const open = ty && ty.status === 'active';
  const owes = ty ? ty.ledger.overdue_paise + ty.ledger.pending_paise : 0;
  const remind = ty && owes > 0
    ? whatsappUrl(tenant.phone, reminderText({
      name: tenant.name, unit: ty.unit.label, amountPaise: owes, dueDate: ty.ledger.next_due ? ty.ledger.next_due.due_date : null, upi,
    }))
    : null;

  return (
    <div className="stack tenant-body">
      {tenancies.length > 1 ? (
        <ChipRow role="group" aria-label="Stays">
          {tenancies.map((x) => (
            <Chip key={x.public_id} active={x.public_id === activeId} onClick={() => setPicked(x.public_id)}>
              {x.unit.label}{x.status === 'ended' ? ' (ended)' : ''}
            </Chip>
          ))}
        </ChipRow>
      ) : null}

      {!ty ? (
        tenancyQuery.isPending && activeId ? <ScreenSkeleton /> : (
          <Card>
            <div className="stack">
              <p className="muted">{tenant.status === 'archived' ? 'This tenant is archived.' : 'This tenant has no unit yet.'}</p>
              {tenant.status === 'active' ? <Link to={`/tenancies/new?tenant=${tenant.public_id}`} className="btn"><Icon name="plus" size={18} />Assign a unit</Link> : null}
            </div>
          </Card>
        )
      ) : (
        <>
          <div className={`quick-grid ${owner ? 'four' : 'three'}`}>
            {open ? <Link to={`/tenancies/${ty.public_id}/pay`} className="quick"><Icon name="wallet" /><span>Record payment</span></Link> : (owes > 0 ? <Link to={`/tenancies/${ty.public_id}/pay`} className="quick"><Icon name="wallet" /><span>Record payment</span></Link> : <span className="quick is-off"><Icon name="wallet" /><span>Moved out</span></span>)}
            {remind ? <RemindQuick tenancyId={ty.public_id} shareUrl={remind} /> : <span className="quick is-off"><Icon name="send" /><span>No dues</span></span>}
            <a className="quick" href={`tel:${tenant.phone}`}><Icon name="phone" /><span>Call</span></a>
            {owner ? <TenantLoginLink tenant={tenant} /> : null}
          </div>

          <div className="grid-2">
            <div className="stat wide solid"><span className="label">Monthly rent</span><span className="num">{formatPaise(ty.rent_paise)}</span></div>
            <div className={`stat wide${ty.ledger.overdue_paise > 0 ? ' alert' : ''}`}><span className="label">{ty.ledger.overdue_paise > 0 ? 'Overdue' : 'Due'}</span><span className="num">{formatPaise(owes)}</span></div>
            <div className="stat wide"><span className="label">Advance credit</span><span className="num">{formatPaise(ty.ledger.credit_paise)}</span></div>
            <div className="stat wide"><span className="label">Deposit held</span><span className="num">{formatPaise(ty.ledger.deposit.held_paise)}</span></div>
            <div className="stat wide"><span className="label">Moved in</span><span className="num sm">{formatDay(ty.start_date)}</span></div>
            <div className="stat wide"><span className="label">{ty.status === 'ended' ? 'Moved out' : 'Next due'}</span><span className="num sm">{ty.status === 'ended' ? formatDay(ty.end_date) : ty.ledger.next_due ? formatDay(ty.ledger.next_due.due_date) : 'Nothing due'}</span></div>
          </div>

          {owner && open ? (
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <Link to={`/tenancies/${ty.public_id}/rent`} className="btn ghost">Change rent</Link>
              <Link to={`/tenancies/${ty.public_id}/end`} className="btn danger">End tenancy</Link>
            </div>
          ) : null}

          {open ? <PayLinkCard tenant={tenant} tenancy={ty} owedPaise={owes} /> : null}

          <OpeningPending tenancy={ty} canEdit />
          <Ledger tenancy={ty} owner={owner} />
          <Payments tenancy={ty} owner={owner} />
          {isWholeUnit({ rent_basis: ty.unit.rent_basis }) && open ? <Occupants tenancy={ty} canEdit /> : null}
          {open ? <Extras tenancy={ty} canEdit /> : null}
        </>
      )}

      <TenantProfileEdit tenant={tenant} hasStay={Boolean(open)} />
      {owner ? <TenantAppAccess tenant={tenant} /> : null}
      <Details tenant={tenant} tenancy={ty} />
      {ty ? <TenancyDocuments key={ty.public_id} tenancy={ty} /> : null}

      {owner ? (
        <div className="stack">
          {archiveError ? <div className="inline-error" role="alert">{archiveError}</div> : null}
          {tenant.status === 'active' ? (
            <Button variant="ghost" onClick={() => archive.mutate(true)} disabled={archive.isPending}>Archive tenant</Button>
          ) : (
            <Button variant="ghost" onClick={() => archive.mutate(false)} disabled={archive.isPending}>Restore tenant</Button>
          )}
          {ty ? <Button variant="ghost" className="del-btn" onClick={() => setRemoving('tenancy')}><Icon name="trash" size={18} />Delete this tenancy</Button> : null}
          <Button variant="ghost" className="del-btn" onClick={() => setRemoving('tenant')}><Icon name="trash" size={18} />Delete tenant</Button>
        </div>
      ) : null}
      {removing === 'tenant' ? (
        <DeleteRecordDialog title={`Delete ${tenant.name}?`} confirmLabel="Delete tenant" previewKey={['tenant', tenantId]} loadPreview={() => previewDeleteTenant(tenantId)}
          onClose={(done) => { setRemoving(null); if (done) navigate('/tenants', { replace: true }); }}
          run={async (reason) => { await deleteTenant(tenantId, reason); await refresh(); }}>
          <p>This removes the tenant for good, with everything below. The flat, room or bed becomes vacant again and the tenant app login is switched off. It cannot be undone. To keep the history, archive the tenant instead.</p>
        </DeleteRecordDialog>
      ) : null}
      {removing === 'tenancy' && ty ? (
        <DeleteRecordDialog title="Delete this tenancy?" confirmLabel="Delete tenancy" previewKey={['tenancy', ty.public_id]} loadPreview={() => previewDeleteTenancy(ty.public_id)}
          onClose={(done) => { setRemoving(null); if (done) refresh(); }}
          run={async (reason) => { await deleteTenancy(ty.public_id, reason); await refresh(); }}>
          <p>This removes the tenancy of {tenant.name} with its rent, payments and tickets, and the unit becomes vacant. The tenant stays on your list. It cannot be undone.</p>
        </DeleteRecordDialog>
      ) : null}
    </div>
  );
}
