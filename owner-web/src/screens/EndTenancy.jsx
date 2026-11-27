import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { endTenancy, getTenancy } from '../api/rent.js';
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
import StatusBadge from '../components/StatusBadge.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const METHODS = [['upi', 'UPI'], ['cash', 'Cash'], ['bank', 'Bank'], ['other', 'Other']];

// Ending a tenancy, in two steps. Step 1 asks for the move out date and shows the final bill (worked out by the server, nothing saved).
// Step 2 makes the owner settle the advance and the deposit to the paisa before the end button works.
export default function EndTenancy() {
  const { id } = useParams();
  const navigate = useNavigate();
  const refresh = useRefreshMoney();
  const today = todayIst();
  const query = useQuery({ queryKey: ['tenancy', id], queryFn: () => getTenancy(id) });
  const ty = query.data ? query.data.tenancy : null;

  const [endDate, setEndDate] = useState(today);
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [method, setMethod] = useState('upi');
  const [reference, setReference] = useState('');
  const [deductions, setDeductions] = useState([]);
  const [refundText, setRefundText] = useState(null);

  const previewMutation = useMutation({
    mutationFn: () => endTenancy(id, { end_date: endDate, preview: true }),
    onSuccess: (res) => { setPreview(res); setError(''); setDeductions([]); setRefundText(null); },
    onError: (err) => setError(err.message),
  });

  const endMutation = useMutation({
    mutationFn: (body) => endTenancy(id, body),
    onSuccess: async (res) => {
      await refresh();
      navigate(`/tenants/${res.tenancy.tenant.public_id}`, { replace: true });
    },
    onError: (err) => setError(err.message),
  });

  const header = <PageHeader title="End tenancy" onBack={() => navigate(-1)} />;
  if (query.isPending) return <AppShell nav={false}>{header}<ScreenSkeleton /></AppShell>;
  if (query.isError) return <AppShell nav={false}>{header}<ErrorState error={query.error} onRetry={() => query.refetch()} /></AppShell>;
  if (ty.status === 'ended') {
    return <AppShell nav={false}>{header}<EmptyState icon="users" title="Already ended" text={`This tenancy ended on ${formatDay(ty.end_date)}.`} /></AppShell>;
  }

  const head = (
    <Card>
      <div className="stack" style={{ gap: 2 }}>
        <strong className="wrap-any">{ty.tenant.name}</strong>
        <span className="muted wrap-any" style={{ fontSize: 14 }}>{ty.unit.label}, moved in {formatDay(ty.start_date)}</span>
      </div>
    </Card>
  );

  if (!preview) {
    const bad = !endDate || endDate > today || endDate < ty.start_date;
    return (
      <AppShell nav={false}>
        {header}
        <form className="t2-form" onSubmit={(e) => { e.preventDefault(); if (!bad) previewMutation.mutate(); }} noValidate>
          {head}
          <Card title="Step 1 of 2: move out date">
            <div className="stack">
              {error ? <div className="inline-error" role="alert">{error}</div> : null}
              <Field label="Last day the tenant lives here" type="date" value={endDate} min={ty.start_date} max={today} onChange={(e) => setEndDate(e.target.value)}
                error={endDate > today ? 'The move out date cannot be in the future.' : endDate && endDate < ty.start_date ? 'It cannot be before the move in date.' : ''} />
              <Field label="Reason (optional)" value={reason} maxLength={255} onChange={(e) => setReason(e.target.value)} autoComplete="off" />
              <p className="muted" style={{ fontSize: 14 }}>Next you see the final bill. Nothing is saved until you confirm in step 2.</p>
            </div>
          </Card>
          <Button type="submit" block disabled={bad || previewMutation.isPending}>{previewMutation.isPending ? 'Working it out' : 'Show the final bill'}<Icon name="arrowRight" size={20} /></Button>
        </form>
      </AppShell>
    );
  }

  const credit = preview.credit_paise;
  const held = preview.deposit.held_paise;
  const deductionParsed = deductions.map((d) => ({ reason: d.reason.trim(), amount: parseRupees(d.amount, { label: 'amount' }) }));
  const deducted = deductionParsed.reduce((s, d) => s + (d.amount.paise || 0), 0);
  const refundDefault = Math.max(0, held - deducted);
  const refundShown = refundText !== null ? refundText : paiseToInput(refundDefault);
  const refundParsed = refundShown.trim() === '' ? { paise: 0 } : parseRupees(refundShown, { allowZero: true, label: 'refund' });
  const refund = refundParsed.paise || 0;
  const rowsOk = deductionParsed.every((d) => d.reason && d.amount.paise);
  const depositOk = !refundParsed.error && rowsOk && deducted + refund === held;
  const lastCharges = preview.charges.filter((c) => c.amount_paise > 0 || c.days_charged === 0).slice(0, 4);

  function confirm() {
    setError('');
    const body = { end_date: endDate };
    if (reason.trim()) body.end_reason = reason.trim();
    if (credit > 0) { body.credit_refund_paise = credit; body.refund_method = method; }
    if (held > 0) {
      body.deposit_refund_paise = refund;
      body.deposit_deductions = deductionParsed.map((d) => ({ reason: d.reason, amount_paise: d.amount.paise }));
      if (refund > 0) body.refund_method = method;
    }
    if (reference.trim() && (credit > 0 || refund > 0)) body.refund_reference = reference.trim();
    endMutation.mutate(body);
  }

  return (
    <AppShell nav={false}>
      {header}
      <div className="t2-form">
        {head}
        <Card title={`Final bill, moving out ${formatDay(endDate)}`}>
          <div className="stack" style={{ gap: 0 }}>
            {lastCharges.map((c) => (
              <div className="list-row" key={c.public_id}>
                <div className="grow">
                  <span className="t wrap-any">{c.kind === 'extra' ? c.description : 'Rent'}, {formatMonth(c.period_start)}</span>
                  <span className="s">{c.days_charged < c.days_in_period ? `${c.days_charged} of ${c.days_in_period} days` : 'Full month'}</span>
                </div>
                <div className="stack" style={{ gap: 4, alignItems: 'flex-end' }}>
                  <span className="num amt">{formatPaise(c.amount_paise)}</span>
                  <StatusBadge status={c.status} />
                </div>
              </div>
            ))}
            <div className="list-row"><span className="k">Still owed after moving out</span><span className="v num">{formatPaise(preview.owed_paise)}</span></div>
          </div>
          {preview.owed_paise > 0 ? <p className="muted" style={{ fontSize: 14, marginTop: 8 }}>What is still owed stays in Rent as dues after the move out.</p> : null}
        </Card>

        <Card title="Step 2 of 2: settle the money">
          <div className="stack">
            {error ? <div className="inline-error" role="alert">{error}</div> : null}
            {credit > 0 ? (
              <div className="settle-box">
                <strong>Advance to hand back: {formatPaise(credit)}</strong>
                <span className="muted" style={{ fontSize: 14 }}>The tenant paid more than the final bill. The whole amount is refunded.</span>
              </div>
            ) : (
              <p className="muted">No advance to hand back.</p>
            )}

            {held > 0 ? (
              <div className="stack">
                <div className="settle-box">
                  <strong>Deposit held: {formatPaise(held)}</strong>
                  <span className="muted" style={{ fontSize: 14 }}>Deductions plus the refund must add up to exactly this.</span>
                </div>
                {deductions.map((d, i) => (
                  <div className="extra-box" key={i}>
                    <Field label="Deduction for" value={d.reason} maxLength={120} autoComplete="off" onChange={(e) => setDeductions((l) => l.map((v, j) => (j === i ? { ...v, reason: e.target.value } : v)))} />
                    <Field label="Amount kept">
                      {(p) => (
                        <div className="prefixed"><span className="pre" aria-hidden="true">₹</span>
                          <input {...p} className="input" inputMode="decimal" value={d.amount} autoComplete="off" onChange={(e) => { setRefundText(null); setDeductions((l) => l.map((v, j) => (j === i ? { ...v, amount: e.target.value } : v))); }} /></div>
                      )}
                    </Field>
                    <Button variant="ghost" onClick={() => { setRefundText(null); setDeductions((l) => l.filter((_, j) => j !== i)); }}>Remove this deduction</Button>
                  </div>
                ))}
                {deductions.length < 20 ? <Button variant="ghost" onClick={() => setDeductions((l) => [...l, { reason: '', amount: '' }])}><Icon name="plus" size={18} />Add a deduction</Button> : null}
                <Field label="Deposit refunded to the tenant" error={refundParsed.error}>
                  {(p) => (
                    <div className="prefixed"><span className="pre" aria-hidden="true">₹</span>
                      <input {...p} className="input" inputMode="decimal" value={refundShown} autoComplete="off" onChange={(e) => setRefundText(e.target.value)} /></div>
                  )}
                </Field>
                <p className={depositOk ? 'inline-info' : 'inline-error'} role="status">
                  Held {formatPaise(held)} = kept {formatPaise(deducted)} + refund {formatPaise(refund)}
                  {depositOk ? '. This adds up.' : `. It adds up to ${formatPaise(deducted + refund)}, ${deducted + refund > held ? 'more' : 'less'} than held.`}
                </p>
              </div>
            ) : (
              <p className="muted">No deposit is held.</p>
            )}

            {credit > 0 || refund > 0 ? (
              <>
                <div className="field">
                  <span className="label" id="refund-method-label">Refund paid by</span>
                  <div className="chip-wrap" role="group" aria-labelledby="refund-method-label">
                    {METHODS.map(([k, l]) => <Chip key={k} active={method === k} onClick={() => setMethod(k)}>{l}</Chip>)}
                  </div>
                </div>
                <Field label="Reference (optional)" value={reference} maxLength={40} onChange={(e) => setReference(e.target.value)} autoComplete="off" />
              </>
            ) : null}
          </div>
        </Card>

        <div className="stack">
          <Button variant="danger" block disabled={!depositOk || endMutation.isPending} onClick={confirm}>{endMutation.isPending ? 'Ending' : 'End the tenancy'}</Button>
          <Button variant="ghost" block onClick={() => { setPreview(null); setError(''); }}>Change the move out date</Button>
        </div>
      </div>
    </AppShell>
  );
}
