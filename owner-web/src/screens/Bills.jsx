import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createBill, distributeBill, getBill, getBillShares, getUtilities, listBills, rejectBill, reverseBill, updateBill } from '../api/utilities.js';
import { scanBill } from '../api/ocr.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { useRefreshMoney } from '../state/useMoney.js';
import { useAuth } from '../state/AuthContext.jsx';
import { formatPaise, paiseToInput, parseRupees } from '../lib/money.js';
import { formatDay, todayIst } from '../lib/ist.js';
import { SOURCE_ICON, SOURCE_LABEL, TYPE_ICON, TYPE_LABEL, currentMonth, periodLabel } from '../lib/utilities.js';
import { useMediaQuery } from '../lib/useMediaQuery.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Chip from '../components/Chip.jsx';
import ChipRow from '../components/ChipRow.jsx';
import Button from '../components/Button.jsx';
import Badge from '../components/Badge.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import BillFile from '../components/BillFile.jsx';
import ScanDrop, { LowConfidence, SCAN_DOWN, SCAN_UNREAD } from '../components/ScanDrop.jsx';
import { PayOnSite } from '../components/UtilitiesTab.jsx';
import { Dialog, ConfirmDialog } from '../components/Dialog.jsx';
import DeleteRecordDialog from '../components/DeleteRecord.jsx';
import { deleteUtilityBill } from '../api/records.js';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const STATUSES = [
  { key: 'to_review', label: 'To review' },
  { key: 'distributed', label: 'Added' },
  { key: 'rejected', label: 'Rejected' },
];
const STATUS_TONE = { to_review: 'pending', distributed: 'paid', rejected: 'overdue' };
const STATUS_TEXT = { to_review: 'To review', distributed: 'Added to tenants', rejected: 'Rejected' };

export function billTitle(b) {
  const a = b.utility_account;
  return a.utility_type === 'other' && a.label ? a.label : TYPE_LABEL[a.utility_type] || 'Utility';
}

function billWhere(b, showProperty) {
  const parts = [];
  if (showProperty) parts.push(b.property.name);
  if (b.room) parts.push(`Room ${b.room.name}`);
  return parts.join(', ');
}

// One question with a short typed answer (a reason for an undo or a rejection).
function ReasonDialog({ title, label, hint, required, confirmLabel, danger, onSubmit, onCancel }) {
  const [text, setText] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e) {
    e.preventDefault();
    const v = text.trim();
    if (required && v.length < 3) { setFieldError('Write at least 3 letters.'); return; }
    setFieldError('');
    setBusy(true);
    setError('');
    try {
      await onSubmit(v);
      onCancel(true);
    } catch (err) {
      setError((err && err.message) || 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={title} onClose={() => onCancel(false)} busy={busy}>
      <form className="stack dlg-body" onSubmit={submit} noValidate>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <Field label={label} hint={hint} error={fieldError} value={text} maxLength={200} autoComplete="off" onChange={(e) => setText(e.target.value)} />
        <div className="dlg-actions">
          <Button block type="submit" variant={danger ? 'danger' : ''} disabled={busy}>{busy ? 'Please wait' : confirmLabel}</Button>
          <Button block variant="ghost" disabled={busy} onClick={() => onCancel(false)}>Cancel</Button>
        </div>
      </form>
    </Dialog>
  );
}

// The fields of a bill that still waits for review.
function EditBillDialog({ bill, onCancel, onSaved }) {
  const [amount, setAmount] = useState(paiseToInput(bill.amount_paise));
  const [month, setMonth] = useState(bill.period_ym);
  const [due, setDue] = useState(bill.due_date || '');
  const [units, setUnits] = useState(bill.units != null ? String(bill.units) : '');
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    const found = {};
    const r = parseRupees(amount, { label: 'amount' });
    if (r.error) found.amount = r.error;
    if (!/^\d{4}-\d{2}$/.test(month)) found.month = 'Pick the month of the bill.';
    if (units.trim() !== '' && !/^\d+$/.test(units.trim())) found.units = 'Units are a whole number.';
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    setError('');
    try {
      await updateBill(bill.public_id, { amount_paise: r.paise, period_ym: month, due_date: due || null, units: units.trim() === '' ? null : Number(units) });
      await onSaved();
      onCancel(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title="Change the bill" onClose={() => onCancel(false)} busy={busy}>
      <form className="stack dlg-body" onSubmit={submit} noValidate>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <Field label="Amount on the bill" error={errors.amount}>
          {(p) => <div className="prefixed"><span className="pre" aria-hidden="true">₹</span><input {...p} className="input" inputMode="decimal" value={amount} autoComplete="off" onChange={(e) => setAmount(e.target.value)} /></div>}
        </Field>
        <Field label="Month of the bill" type="month" error={errors.month} value={month} onChange={(e) => setMonth(e.target.value)} />
        <Field label="Pay by (optional)" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        <Field label="Units used (optional)" inputMode="numeric" error={errors.units} value={units} autoComplete="off" onChange={(e) => setUnits(e.target.value)} />
        <div className="dlg-actions">
          <Button block type="submit" disabled={busy}>{busy ? 'Saving' : 'Save'}</Button>
          <Button block variant="ghost" disabled={busy} onClick={() => onCancel(false)}>Cancel</Button>
        </div>
      </form>
    </Dialog>
  );
}

// Type in a bill of the board (the way a bill arrives is set in Utilities settings; today every way ends here).
function AddBillDialog({ onCancel, onAdded }) {
  const { properties, propertyId, isAll } = useSelectedProperty();
  const [pid, setPid] = useState(isAll ? '' : propertyId || '');
  const accountsQuery = useQuery({ queryKey: ['utilities', pid], queryFn: () => getUtilities(pid), enabled: Boolean(pid) });
  const govt = ((accountsQuery.data && accountsQuery.data.utility_accounts) || []).filter((a) => a.charge_method === 'govt');
  const [account, setAccount] = useState('');
  const [month, setMonth] = useState(currentMonth(todayIst()));
  const [amount, setAmount] = useState('');
  const [due, setDue] = useState('');
  const [units, setUnits] = useState('');
  const [consumer, setConsumer] = useState('');
  const [file, setFile] = useState(null);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanNote, setScanNote] = useState('');
  const [scanConf, setScanConf] = useState(null);

  // The picture is kept with the bill, and read for you: every field stays editable and nothing is added until Add to review.
  async function readBill(picked) {
    setFile(picked); setScanning(true); setScanNote(''); setScanConf(null);
    try {
      const res = await scanBill(picked, account || undefined);
      if (res.ocr_available === false) { setScanNote(SCAN_DOWN); return; }
      if (!res.amount_paise && !res.due_date && res.units == null && !res.consumer_no) { setScanNote(SCAN_UNREAD); return; }
      if (res.amount_paise) setAmount(paiseToInput(res.amount_paise));
      if (res.period_ym) setMonth(res.period_ym);
      if (res.due_date) setDue(res.due_date);
      if (res.units != null) setUnits(String(res.units));
      if (res.consumer_no) setConsumer(res.consumer_no);
      setScanConf(res.confidence);
      setScanNote(`Read from the bill${res.biller_guess ? ` (${res.biller_guess})` : ''}. Check each value and fix what is wrong.`);
    } catch (err) {
      setScanNote(err.message || SCAN_DOWN);
    } finally {
      setScanning(false);
    }
  }

  async function submit(e) {
    e.preventDefault();
    const found = {};
    if (!pid) found.pid = 'Pick the property.';
    if (!account) found.account = 'Pick which bill this is.';
    const r = parseRupees(amount, { label: 'amount' });
    if (r.error) found.amount = r.error;
    if (!/^\d{4}-\d{2}$/.test(month)) found.month = 'Pick the month of the bill.';
    if (units.trim() !== '' && !/^\d+$/.test(units.trim())) found.units = 'Units are a whole number.';
    if (file && file.size > 5 * 1024 * 1024) found.file = 'The file is too large (5 MB at most).';
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const form = new FormData();
    form.append('utility_account_id', account);
    form.append('period_ym', month);
    form.append('amount_paise', String(r.paise));
    if (due) form.append('due_date', due);
    if (units.trim()) form.append('units', units.trim());
    if (consumer.trim()) form.append('consumer_no', consumer.trim());
    if (file) form.append('doc', file);
    setBusy(true);
    setError('');
    try {
      const res = await createBill(form);
      await onAdded(res.bill);
      onCancel(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const label = (a) => `${a.utility_type === 'other' && a.label ? a.label : TYPE_LABEL[a.utility_type]}${a.room ? ` of room ${a.room.name}` : ''}`;
  return (
    <Dialog title="Type in a bill" onClose={() => onCancel(false)} busy={busy}>
      <form className="stack dlg-body" onSubmit={submit} noValidate>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {properties.length > 1 ? (
          <Field label="Property" error={errors.pid}>
            {(p) => (
              <select {...p} className="select" value={pid} onChange={(e) => { setPid(e.target.value); setAccount(''); }}>
                <option value="">Pick a property</option>
                {properties.map((p2) => <option key={p2.public_id} value={p2.public_id}>{p2.name}</option>)}
              </select>
            )}
          </Field>
        ) : null}
        <Field label="Which bill" error={errors.account} hint={pid && !accountsQuery.isPending && govt.length === 0 ? 'No bill is set to Govt bill yet. Set it in Property settings, Utilities.' : undefined}>
          {(p) => (
            <select {...p} className="select" value={account} disabled={!pid || govt.length === 0} onChange={(e) => setAccount(e.target.value)}>
              <option value="">{pid ? 'Pick one' : 'Pick the property first'}</option>
              {govt.map((a) => <option key={a.public_id} value={a.public_id}>{label(a)}</option>)}
            </select>
          )}
        </Field>
        <Field label="Amount on the bill" error={errors.amount}>
          {(p) => <div className="prefixed"><span className="pre" aria-hidden="true">₹</span><input {...p} className="input" inputMode="decimal" value={amount} autoComplete="off" onChange={(e) => setAmount(e.target.value)} /></div>}
        </Field>
        <Field label="Month of the bill" type="month" error={errors.month} value={month} onChange={(e) => setMonth(e.target.value)} />
        <Field label="Pay by (optional)" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        <Field label="Units used (optional)" inputMode="numeric" error={errors.units} value={units} autoComplete="off" onChange={(e) => setUnits(e.target.value)} />
        <Field label="Consumer number (optional)" value={consumer} maxLength={40} autoComplete="off" onChange={(e) => setConsumer(e.target.value)} />
        <div className="stack" style={{ gap: 8 }}>
          <ScanDrop label="Photo or PDF of the bill (reads it for you)" hint="Optional. Fills the fields below from the bill." pdf busy={scanning} onFile={readBill} testId="scan-bill-input" />
          {file ? <div className="row between" style={{ gap: 8 }}><span className="muted wrap-any" style={{ fontSize: 14 }}>Attached: {file.name}</span><Button variant="ghost" className="small" disabled={scanning} onClick={() => { setFile(null); setScanNote(''); setScanConf(null); }}>Remove</Button></div> : null}
          {errors.file ? <div className="inline-error" role="alert">{errors.file}</div> : null}
          {scanNote ? <p className="inline-note scan-note" role="note" data-testid="scan-note">{scanNote}</p> : null}
          <LowConfidence confidence={scanConf} />
        </div>
        <div className="dlg-actions">
          <Button block type="submit" disabled={busy}>{busy ? 'Adding' : 'Add to review'}</Button>
          <Button block variant="ghost" disabled={busy} onClick={() => onCancel(false)}>Cancel</Button>
        </div>
      </form>
    </Dialog>
  );
}

function Shares({ bill, onChanged }) {
  const refreshMoney = useRefreshMoney();
  const sharesQuery = useQuery({ queryKey: ['bills', 'shares', bill.public_id, bill.amount_paise], queryFn: () => getBillShares(bill.public_id) });
  const [editing, setEditing] = useState(false);
  const [edits, setEdits] = useState({});
  const [error, setError] = useState('');
  const [ask, setAsk] = useState(false);

  if (sharesQuery.isPending) return <p className="muted">Working out who pays.</p>;
  if (sharesQuery.isError) return <div className="inline-error" role="alert">{sharesQuery.error.message}</div>;
  const { shares, note } = sharesQuery.data;

  if (shares.length === 0) {
    return <p className="inline-note" role="note">Nobody is living there to charge. A vacant bed carries no share, so the owner pays this bill. You can reject it.</p>;
  }

  const parsed = shares.map((s) => {
    if (!editing) return { s, paise: s.amount_paise };
    const r = parseRupees(edits[s.tenancy_id] ?? paiseToInput(s.amount_paise), { allowZero: true, label: 'amount' });
    return { s, paise: r.error ? null : r.paise, error: r.error };
  });
  const bad = parsed.some((p) => p.paise == null);
  const total = parsed.reduce((sum, p) => sum + (p.paise || 0), 0);

  async function add() {
    const body = editing ? { shares: parsed.map((p) => ({ tenancy_id: p.s.tenancy_id, amount_paise: p.paise })) } : {};
    await distributeBill(bill.public_id, body);
    await Promise.all([onChanged(), refreshMoney()]);
  }

  return (
    <div className="stack bill-shares">
      <div className="row between">
        <span className="group-label">Who pays what</span>
        <Button variant="ghost" className="small" onClick={() => { setEditing((v) => !v); setEdits({}); setError(''); }}>{editing ? 'Use the split' : 'Change amounts'}</Button>
      </div>
      {note ? <p className="inline-note" role="note">{note}</p> : null}
      <ul className="bill-share-list">
        {parsed.map(({ s, error: err }) => (
          <li key={s.tenancy_id} className="bill-share">
            <div className="rc-row-text">
              <strong className="wrap-any">{s.tenant_name}</strong>
              <span className="muted wrap-any">{s.unit_label}{s.heads > 1 ? `, ${s.heads} people` : ''}</span>
            </div>
            {editing ? (
              <div className="bill-share-edit">
                <div className="prefixed"><span className="pre" aria-hidden="true">₹</span>
                  <input className="input" inputMode="decimal" aria-label={`Amount for ${s.tenant_name}`} aria-invalid={err ? 'true' : undefined} value={edits[s.tenancy_id] ?? paiseToInput(s.amount_paise)} autoComplete="off" onChange={(e) => setEdits((m) => ({ ...m, [s.tenancy_id]: e.target.value }))} />
                </div>
                {err ? <span className="field-error" role="alert">{err}</span> : null}
              </div>
            ) : <span className="num bill-share-amt">{formatPaise(s.amount_paise)}</span>}
          </li>
        ))}
      </ul>
      <div className="row between bill-total">
        <span>Total to tenants</span>
        <strong className="num">{formatPaise(total)}</strong>
      </div>
      {editing && !bad && total !== bill.amount_paise ? (
        <p className="inline-note" role="note">The bill is {formatPaise(bill.amount_paise)}. You are adding {formatPaise(total)}, {total > bill.amount_paise ? `${formatPaise(total - bill.amount_paise)} more` : `${formatPaise(bill.amount_paise - total)} less`}. That is allowed.</p>
      ) : null}
      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      <Button block disabled={bad} onClick={() => { setError(''); setAsk(true); }}>Add to tenants</Button>
      <p className="muted" style={{ fontSize: 14 }}>Each tenant sees their share on their rent. Nothing is charged before you tap this.</p>
      {ask ? (
        <ConfirmDialog title={`Add ${formatPaise(total)} to ${parsed.filter((p) => p.paise > 0).length} tenant${parsed.filter((p) => p.paise > 0).length === 1 ? '' : 's'}?`} confirmLabel="Add to tenants" onCancel={() => setAsk(false)} onConfirm={add}>
          <p>Each one gets a utility charge on their rent. You can undo it while none of it is paid.</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

export function BillPanel({ billId, onGone }) {
  const queryClient = useQueryClient();
  const refreshMoney = useRefreshMoney();
  const { user } = useAuth();
  const owner = user && user.role === 'owner';
  const { isAll } = useSelectedProperty();
  const query = useQuery({ queryKey: ['bills', 'one', billId], queryFn: () => getBill(billId) });
  const [dialog, setDialog] = useState(null);

  const refresh = () => Promise.all([queryClient.invalidateQueries({ queryKey: ['bills'] }), refreshMoney()]);

  if (query.isPending) return <aside className="bill-panel" aria-label="Bill details"><ScreenSkeleton /></aside>;
  if (query.isError) return <aside className="bill-panel" aria-label="Bill details"><ErrorState error={query.error} onRetry={() => query.refetch()} /></aside>;
  const bill = query.data.bill;
  const acct = bill.utility_account;
  const where = billWhere(bill, isAll);
  const editable = bill.status === 'to_review' && bill.source !== 'submeter' && bill.source !== 'fixed';

  return (
    <aside className="bill-panel" aria-label="Bill details">
      <section className="card stack">
        <div className="row bill-head">
          <span className="util-ico" aria-hidden="true"><Icon name={TYPE_ICON[acct.utility_type]} size={22} /></span>
          <div className="rc-row-text">
            <h2 className="wrap-any">{billTitle(bill)}, {periodLabel(bill.period_ym)}</h2>
            {where ? <span className="muted wrap-any">{where}</span> : null}
          </div>
          <Badge tone={STATUS_TONE[bill.status]}>{STATUS_TEXT[bill.status]}</Badge>
        </div>
        <div className="bill-amount num">{formatPaise(bill.amount_paise)}</div>
        <dl className="kv">
          <div><dt>How it came</dt><dd><span className="row" style={{ gap: 8 }}><Icon name={SOURCE_ICON[bill.source] || 'bill'} size={18} />{SOURCE_LABEL[bill.source] || bill.source}</span></dd></div>
          {bill.reading ? <div><dt>Meter</dt><dd className="num">{bill.reading.prev_reading} to {bill.reading.curr_reading}, {bill.units} units at {formatPaise(bill.reading.rate_paise)}</dd></div> : bill.units != null ? <div><dt>Units</dt><dd className="num">{bill.units}</dd></div> : null}
          {bill.due_date ? <div><dt>Pay the board by</dt><dd>{formatDay(bill.due_date)}</dd></div> : null}
          {bill.consumer_no ? <div><dt>Consumer number</dt><dd className="wrap-any">{bill.consumer_no}</dd></div> : null}
          {acct.biller_name ? <div><dt>Board</dt><dd className="wrap-any">{acct.biller_name}</dd></div> : null}
          {bill.reading && bill.reading.note ? <div><dt>Note</dt><dd className="wrap-any">{bill.reading.note}</dd></div> : null}
          {bill.status === 'rejected' && bill.reject_reason ? <div><dt>Why it was rejected</dt><dd className="wrap-any">{bill.reject_reason}</dd></div> : null}
          {bill.status === 'distributed' && bill.distributed_at ? <div><dt>Added to tenants</dt><dd>{formatDay(bill.distributed_at.slice(0, 10))}</dd></div> : null}
        </dl>
        {bill.has_file ? <BillFile billId={bill.public_id} label={bill.reading ? 'View the meter photo' : 'View the bill'} /> : null}
        {acct.charge_method === 'govt' ? <PayOnSite accountId={acct.public_id} label="Pay the board on its site" /> : null}
        {editable ? <Button variant="ghost" className="small" onClick={() => setDialog('edit')}><Icon name="edit" size={18} />Change the bill</Button> : null}
      </section>

      {bill.status === 'to_review' ? (
        <section className="card stack">
          <Shares bill={bill} onChanged={refresh} />
          <Button variant="ghost" block onClick={() => setDialog('reject')}>Reject this bill</Button>
        </section>
      ) : null}

      {bill.status === 'distributed' ? (
        <section className="card stack">
          <p className="muted">The tenants can see their share on their rent.</p>
          {owner ? <Button variant="danger" block onClick={() => setDialog('reverse')}>Undo this bill</Button> : <p className="muted" style={{ fontSize: 14 }}>Only the owner can undo a bill.</p>}
        </section>
      ) : null}

      {owner ? (
        <section className="card stack">
          <Button variant="ghost" block className="del-btn" onClick={() => setDialog('delete')}><Icon name="trash" size={18} />Delete this bill</Button>
        </section>
      ) : null}
      {dialog === 'delete' ? (
        <DeleteRecordDialog title="Delete this bill?" confirmLabel="Delete bill" onClose={(done) => { setDialog(null); if (done && onGone) onGone(); }}
          run={async (reason) => { await deleteUtilityBill(bill.public_id, reason); await refresh(); }}>
          <p>{bill.status === 'distributed' ? 'The charges it made on the tenants are taken back, even where a tenant already paid: that money becomes advance credit and the amounts due are worked out again straight away. ' : ''}{bill.reading ? 'Its meter reading is removed too, so the month can be entered again. ' : ''}It cannot be undone.{bill.status === 'distributed' ? ' To take the charges back and keep the bill for review, use Undo this bill.' : ''}</p>
        </DeleteRecordDialog>
      ) : null}
      {dialog === 'edit' ? <EditBillDialog bill={bill} onCancel={() => setDialog(null)} onSaved={refresh} /> : null}
      {dialog === 'reject' ? (
        <ReasonDialog title="Reject this bill?" label="Why (optional)" hint="Only you and your team see this." confirmLabel="Reject bill" danger onCancel={() => setDialog(null)}
          onSubmit={async (reason) => { await rejectBill(bill.public_id, reason); await refresh(); }} />
      ) : null}
      {dialog === 'reverse' ? (
        <ReasonDialog title="Undo this bill?" label="Why" hint="The charges are taken back from the tenants. Possible only while none of it is paid." required confirmLabel="Undo bill" danger onCancel={(done) => { setDialog(null); if (done && onGone) onGone(); }}
          onSubmit={async (reason) => { await reverseBill(bill.public_id, reason); await refresh(); }} />
      ) : null}
    </aside>
  );
}

function BillCard({ b, selected, showProperty }) {
  const where = billWhere(b, showProperty);
  return (
    <Link to={`/bills/${b.public_id}`} className={`due-card bill-card${selected ? ' selected' : ''}`} aria-current={selected ? 'true' : undefined}>
      <span className="util-ico" aria-hidden="true"><Icon name={TYPE_ICON[b.utility_account.utility_type]} size={22} /></span>
      <div className="grow">
        <span className="t ellipsis" title={`${billTitle(b)}, ${periodLabel(b.period_ym)}`}>{billTitle(b)}, {periodLabel(b.period_ym)}</span>
        <span className="s ellipsis" title={`${where ? `${where}, ` : ''}${SOURCE_LABEL[b.source] || b.source}`}>{where ? `${where}, ` : ''}{SOURCE_LABEL[b.source] || b.source}</span>
      </div>
      <div className="right">
        <span className="num amt">{formatPaise(b.amount_paise)}</span>
        <Badge tone={STATUS_TONE[b.status]}>{STATUS_TEXT[b.status]}</Badge>
      </div>
    </Link>
  );
}

export default function Bills() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { propertiesQuery, scope, isAll } = useSelectedProperty();
  const split = useMediaQuery('(min-width: 1024px)');
  const [status, setStatus] = useState('to_review');
  const [adding, setAdding] = useState(false);

  const query = useInfiniteQuery({
    queryKey: ['bills', 'list', scope, status],
    queryFn: ({ pageParam }) => listBills({ status, property_id: scope && scope !== 'all' ? scope : undefined, limit: 50, before: pageParam }),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.next_cursor || undefined,
    enabled: Boolean(scope),
  });
  const rows = useMemo(() => (query.data ? query.data.pages.flatMap((p) => p.bills) : []), [query.data]);
  const selectedId = id || (split && rows[0] ? rows[0].public_id : null);

  const addButton = (
    <Button className="mobile-hide-label" aria-label="Type in a bill" onClick={() => setAdding(true)}>
      <Icon name="plus" size={18} /><span>Type in a bill</span>
    </Button>
  );

  // A phone shows the list, or (on an address with an id) the one bill.
  if (id && !split) {
    return (
      <AppShell>
        <PageHeader title="Bill" onBack={() => navigate('/bills')} />
        <BillPanel key={id} billId={id} onGone={() => navigate('/bills')} />
      </AppShell>
    );
  }

  const header = <PageHeader eyebrow="Electricity, water and more" title="Bills" actions={addButton} />;
  if (propertiesQuery.isPending) return <AppShell>{header}<ScreenSkeleton /></AppShell>;

  return (
    <AppShell>
      {header}
      <div className={`tenants-layout bills-layout${split ? ' split' : ''}`}>
        <section className="panel-card tenants-main" aria-label="Bills">
          <div className="toolbar">
            <ChipRow role="group" aria-label="Filter bills">
              {STATUSES.map((s) => <Chip key={s.key} active={status === s.key} onClick={() => setStatus(s.key)}>{s.label}</Chip>)}
            </ChipRow>
          </div>
          {query.isPending ? <ScreenSkeleton /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : rows.length === 0 ? (
            <EmptyState icon="bill" title={status === 'to_review' ? 'Nothing to review' : status === 'distributed' ? 'No bill added yet' : 'No rejected bill'}
              text={status === 'to_review' ? 'Meter readings and bills you type in wait here until you add them to the tenants.' : 'They show here once there are some.'}
              action={status === 'to_review' ? <Button onClick={() => setAdding(true)}>Type in a bill</Button> : null} />
          ) : (
            <div className="stack" style={{ gap: 10 }}>
              {rows.map((b) => <BillCard key={b.public_id} b={b} selected={split && selectedId === b.public_id} showProperty={isAll} />)}
            </div>
          )}
          {query.hasNextPage ? <Button variant="ghost" block disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>{query.isFetchingNextPage ? 'Loading' : 'Show more'}</Button> : null}
        </section>
        {split ? (selectedId ? <BillPanel key={selectedId} billId={selectedId} onGone={() => navigate('/bills')} /> : <EmptyState icon="bill" title="Pick a bill" text="Choose a bill on the left to see the details." />) : null}
      </div>
      {adding ? (
        <AddBillDialog onCancel={() => setAdding(false)} onAdded={async (bill) => {
          await queryClient.invalidateQueries({ queryKey: ['bills'] });
          setStatus('to_review');
          navigate(`/bills/${bill.public_id}`);
        }} />
      ) : null}
    </AppShell>
  );
}
