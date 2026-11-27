import { trackFeature } from '../lib/pxTracker.js';
import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { getTenancy, recordPayment } from '../api/rent.js';
import { scanPayment } from '../api/ocr.js';
import { useRefreshMoney } from '../state/useMoney.js';
import { formatPaise, paiseToInput, parseRupees } from '../lib/money.js';
import { formatDay, formatMonth, todayIst } from '../lib/ist.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import Chip from '../components/Chip.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import ScanDrop, { PaymentBadge, LowConfidence, SCAN_DOWN, SCAN_UNREAD } from '../components/ScanDrop.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const METHODS = [['upi', 'UPI'], ['cash', 'Cash'], ['bank', 'Bank'], ['other', 'Other']];

// How a rent payment will be applied: oldest unpaid charge first, the rest becomes advance credit. A preview only, the server does it.
function allocationPreview(charges, amountPaise) {
  const open = charges.filter((c) => c.outstanding_paise > 0).sort((a, b) => (a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0));
  const lines = [];
  let left = amountPaise;
  for (const c of open) {
    if (left <= 0) break;
    const take = Math.min(left, c.outstanding_paise);
    lines.push({ key: c.public_id, label: `${c.kind === 'extra' ? c.description : 'Rent'}, ${formatMonth(c.period_start)}`, take, clears: take === c.outstanding_paise });
    left -= take;
  }
  return { lines, credit: left };
}

export default function RecordPayment() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const refresh = useRefreshMoney();
  const today = todayIst();
  const query = useQuery({ queryKey: ['tenancy', id], queryFn: () => getTenancy(id) });
  const ty = query.data ? query.data.tenancy : null;

  const [kind, setKind] = useState(params.get('kind') === 'deposit' ? 'deposit' : 'rent');
  const [amount, setAmount] = useState(null);
  const [method, setMethod] = useState('upi');
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState(today);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState({});
  const [confirm, setConfirm] = useState(null);
  const [scan, setScan] = useState(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState('');

  const owed = ty ? ty.ledger.overdue_paise + ty.ledger.pending_paise : 0;
  // Until the person types, the amount is what is owed (rent) or what is still expected (deposit).
  const depositLeft = ty ? Math.max(0, ty.ledger.deposit.expected_paise - ty.ledger.deposit.paid_paise) : 0;
  const shown = amount !== null ? amount : paiseToInput(kind === 'rent' ? owed : depositLeft);
  const parsed = parseRupees(shown, { label: 'amount' });

  const mutation = useMutation({
    mutationFn: (body) => recordPayment(id, body),
    onSuccess: async (res) => {
      await refresh();
      navigate(`/payments/${res.payment.public_id}`, { replace: true });
    },
    onError: (err, body) => {
      if (err.status === 400 && err.message === 'amount looks too high' && !body.confirm_large) {
        setConfirm(body);
        return;
      }
      setConfirm(null);
      setErrors({ form: err.message });
    },
  });

  // Reading a screenshot only fills the fields below. Nothing is recorded until the owner presses Record payment.
  async function readScreenshot(file) {
    setScanning(true); setScanError(''); setScan(null);
    try {
      const res = await scanPayment(file, id);
      trackFeature('ocr_scan_payment', { screen: 'record' });
      if (res.ocr_available === false) { setScanError(SCAN_DOWN); return; }
      setScan(res);
      if (!res.utr_number && !res.amount_paise) { setScanError(SCAN_UNREAD); return; }
      if (res.amount_paise) { setAmount(paiseToInput(res.amount_paise)); setConfirm(null); }
      if (res.utr_number) { setReference(res.utr_number); setMethod('upi'); }
    } catch (err) {
      setScanError(err.message || SCAN_DOWN);
    } finally {
      setScanning(false);
    }
  }

  function build(extra = {}) {
    const body = { kind, amount_paise: parsed.paise, method, paid_on: paidOn, ...extra };
    if (reference.trim()) body.reference = reference.trim();
    if (note.trim()) body.note = note.trim();
    return body;
  }

  function submit(e) {
    e.preventDefault();
    const next = {};
    if (parsed.error) next.amount = parsed.error;
    if (!paidOn || paidOn > today) next.paidOn = paidOn > today ? 'The date cannot be in the future.' : 'Pick the date of the payment.';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    setConfirm(null);
    mutation.mutate(build());
  }

  const header = <PageHeader title="Record payment" onBack={() => navigate(-1)} />;
  if (query.isPending) return <AppShell nav={false}>{header}<ScreenSkeleton /></AppShell>;
  if (query.isError) {
    return (
      <AppShell nav={false}>{header}
        {query.error.status === 404 ? <EmptyState icon="wallet" title="Not found" text="This tenancy does not exist." /> : <ErrorState error={query.error} onRetry={() => query.refetch()} />}
      </AppShell>
    );
  }

  const plan = kind === 'rent' && parsed.paise ? allocationPreview(ty.ledger.charges, parsed.paise) : null;
  const ended = ty.status === 'ended';

  return (
    <AppShell nav={false}>
      {header}
      <form className="t2-form" onSubmit={submit} noValidate>
        <Card>
          <div className="stack">
            <div className="stack" style={{ gap: 2 }}>
              <strong className="wrap-any">{ty.tenant.name}</strong>
              <span className="muted wrap-any" style={{ fontSize: 14 }}>{ty.unit.label}, {ty.property.name}</span>
            </div>
            <div className="grid-2">
              <div className="stat wide"><span className="label">{ty.ledger.overdue_paise > 0 ? 'Overdue' : 'Due'}</span><span className="num">{formatPaise(owed)}</span></div>
              <div className="stat wide"><span className="label">Advance credit</span><span className="num">{formatPaise(ty.ledger.credit_paise)}</span></div>
            </div>
          </div>
        </Card>

        <Card>
          <div className="stack">
            <ScanDrop label="Upload payment screenshot" hint="Reads the UTR and amount for you. You confirm before saving." busy={scanning} onFile={readScreenshot} testId="scan-payment-input" />
            {scanError ? <p className="inline-note" role="note" data-testid="scan-error">{scanError}</p> : null}
            <PaymentBadge scan={scan} />
            {scan && scan.ocr_available ? <LowConfidence confidence={scan.confidence} /> : null}
            {scan && scan.ocr_available && scan.status_detected && scan.status_detected !== 'success' && scan.status_detected !== 'unknown' ? <p className="inline-warn" role="note">The screenshot says the payment is {scan.status_detected}.</p> : null}
            {errors.form ? <div className="inline-error" role="alert">{errors.form}</div> : null}
            {ended ? null : (
              <div className="field">
                <span className="label" id="kind-label">What is it for</span>
                <div className="chip-wrap" role="group" aria-labelledby="kind-label">
                  <Chip active={kind === 'rent'} onClick={() => { setKind('rent'); setAmount(null); setConfirm(null); }}>Rent</Chip>
                  <Chip active={kind === 'deposit'} onClick={() => { setKind('deposit'); setAmount(null); setConfirm(null); }}>Deposit</Chip>
                </div>
              </div>
            )}
            <Field label="Amount received" error={errors.amount}>
              {(p) => (
                <div className="prefixed"><span className="pre" aria-hidden="true">₹</span>
                  <input {...p} className="input" inputMode="decimal" value={shown} autoComplete="off" onChange={(e) => { setAmount(e.target.value); setConfirm(null); }} /></div>
              )}
            </Field>
            <div className="field">
              <span className="label" id="method-label">How was it paid</span>
              <div className="chip-wrap" role="group" aria-labelledby="method-label">
                {METHODS.map(([k, l]) => <Chip key={k} active={method === k} onClick={() => setMethod(k)}>{l}</Chip>)}
              </div>
            </div>
            <Field label="UPI or bank reference (optional)" hint="The UTR number, for your own records" value={reference} maxLength={40} onChange={(e) => setReference(e.target.value)} autoComplete="off" />
            <Field label="Paid on" error={errors.paidOn} type="date" value={paidOn} max={today} onChange={(e) => setPaidOn(e.target.value)} />
            <Field label="Note (optional)" value={note} maxLength={255} onChange={(e) => setNote(e.target.value)} autoComplete="off" />
          </div>
        </Card>

        {kind === 'rent' ? (
          <Card title="Where the money goes">
            {plan && plan.lines.length + (plan.credit > 0 ? 1 : 0) > 0 ? (
              <div className="stack" style={{ gap: 0 }}>
                {plan.lines.map((l) => (
                  <div className="list-row" key={l.key}>
                    <div className="grow"><span className="t wrap-any">{l.label}</span><span className="s">{l.clears ? 'Paid in full' : 'Part payment'}</span></div>
                    <span className="num amt">{formatPaise(l.take)}</span>
                  </div>
                ))}
                {plan.credit > 0 ? (
                  <div className="list-row">
                    <div className="grow"><span className="t">Advance credit</span><span className="s">{ended ? 'More than is owed' : 'Used for the next bills as they are made'}</span></div>
                    <span className="num amt">{formatPaise(plan.credit)}</span>
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="muted">The oldest unpaid bill is paid first, and anything left over is kept as advance credit.</p>
            )}
          </Card>
        ) : (
          <Card title="Deposit">
            <p className="muted">Deposit expected {formatPaise(ty.ledger.deposit.expected_paise)}, received so far {formatPaise(ty.ledger.deposit.paid_paise)}. A deposit is not rent and never pays a bill.</p>
          </Card>
        )}

        {confirm ? (
          <Card className="confirm-card">
            <div className="stack" role="alertdialog" aria-labelledby="confirm-title">
              <h2 id="confirm-title" style={{ fontSize: 18 }}>Is {formatPaise(confirm.amount_paise)} right?</h2>
              <p>{kind === 'rent' ? `That is more than 12 months of rent (${formatPaise(ty.rent_paise)} a month).` : 'That is more than the deposit expected.'} Check that no zero was added by mistake.</p>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <Button onClick={() => mutation.mutate({ ...confirm, confirm_large: true })} disabled={mutation.isPending}>Yes, record it</Button>
                <Button variant="ghost" onClick={() => { setConfirm(null); }}>No, change the amount</Button>
              </div>
            </div>
          </Card>
        ) : (
          <Button type="submit" block disabled={mutation.isPending}>
            {mutation.isPending ? 'Saving' : `Record payment${parsed.paise ? ` of ${formatPaise(parsed.paise)}` : ''}`}
            {mutation.isPending ? null : <Icon name="check" size={20} />}
          </Button>
        )}
        <p className="muted" style={{ fontSize: 14 }}>Date used: {formatDay(paidOn)}</p>
      </form>
    </AppShell>
  );
}
