import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { getPayment, reversePayment } from '../api/rent.js';
import { useAuth } from '../state/AuthContext.jsx';
import { useRefreshMoney } from '../state/useMoney.js';
import { formatPaise } from '../lib/money.js';
import { formatDay, formatMonth } from '../lib/ist.js';
import { kindLabel, methodLabel, receiptText, whatsappUrl } from '../lib/receipt.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Badge from '../components/Badge.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';
import DeleteRecordDialog from '../components/DeleteRecord.jsx';
import { deletePayment } from '../api/records.js';

const WHAT_CHANGES = {
  rent: 'The bills this payment paid become unpaid again, and any advance it made is taken back. The receipt stays on the books, marked Reversed.',
  deposit: 'The deposit held goes down by this amount. The receipt stays on the books, marked Reversed.',
  rent_refund: 'The refund is cancelled: the advance is yours to refund again. The receipt stays on the books, marked Reversed.',
  deposit_refund: 'The refund is cancelled: the deposit is held again. The receipt stays on the books, marked Reversed.',
};

export default function Receipt() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [deleting, setDeleting] = useState(false);
  const { user } = useAuth();
  const owner = Boolean(user && user.role === 'owner');
  const refresh = useRefreshMoney();
  const query = useQuery({ queryKey: ['payment', id], queryFn: () => getPayment(id) });
  const [copied, setCopied] = useState('');
  const [reversing, setReversing] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  const reverse = useMutation({
    mutationFn: () => reversePayment(id, { reason: reason.trim() }),
    onSuccess: async () => { setReversing(false); setError(''); await refresh(); },
    onError: (err) => setError(err.message),
  });

  const header = <PageHeader title="Receipt" onBack={() => navigate(-1)} />;
  if (query.isPending) return <AppShell nav={false}>{header}<ScreenSkeleton /></AppShell>;
  if (query.isError) {
    return (
      <AppShell nav={false}>{header}
        {query.error.status === 404 ? <EmptyState icon="wallet" title="Receipt not found" text="This receipt does not exist." /> : <ErrorState error={query.error} onRetry={() => query.refetch()} />}
      </AppShell>
    );
  }

  const p = query.data.payment;
  const r = p.receipt || {};
  const text = receiptText(p);
  const reversed = p.status === 'reversed';

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('Copied. Paste it anywhere.');
    } catch {
      setCopied('Copy was blocked by the browser. Select the receipt text and copy it by hand.');
    }
  }

  function submitReverse(e) {
    e.preventDefault();
    if (!reason.trim()) { setError('Write why this payment is reversed.'); return; }
    setError('');
    reverse.mutate();
  }

  return (
    <AppShell nav={false}>
      {header}
      <div className="t2-form">
        <Card className={`receipt-card${reversed ? ' reversed' : ''}`}>
          <div className="stack">
            <div className="row between" style={{ alignItems: 'flex-start' }}>
              <div className="stack" style={{ gap: 2 }}>
                <span className="muted" style={{ fontSize: 14 }}>Receipt number</span>
                <span className="num" style={{ fontSize: 24, fontWeight: 700 }}>{p.receipt_no}</span>
              </div>
              {reversed ? <Badge tone="overdue">Reversed</Badge> : <Badge tone="paid">{kindLabel(p.kind)}</Badge>}
            </div>
            <div className="num receipt-amount">{formatPaise(p.amount_paise)}</div>
            <div className="stack" style={{ gap: 0 }}>
              <div className="list-row"><span className="k">From</span><span className="v wrap-any">{r.tenant_name || p.tenant.name}</span></div>
              {r.business_name ? <div className="list-row"><span className="k">Business</span><span className="v wrap-any">{r.business_name}</span></div> : null}
              {r.gstin ? <div className="list-row"><span className="k">GSTIN</span><span className="v wrap-any">{r.gstin}</span></div> : null}
              <div className="list-row"><span className="k">Property</span><span className="v wrap-any">{r.property_name || p.property.name}</span></div>
              <div className="list-row"><span className="k">Unit</span><span className="v wrap-any">{r.unit_label || p.unit_label}</span></div>
              <div className="list-row"><span className="k">Paid on</span><span className="v">{formatDay(p.paid_on)}</span></div>
              <div className="list-row"><span className="k">Method</span><span className="v">{methodLabel(p.method)}</span></div>
              {p.reference ? <div className="list-row"><span className="k">Reference</span><span className="v wrap-any">{p.reference}</span></div> : null}
              {r.gst_paise > 0 ? <div className="list-row"><span className="k">Rent</span><span className="v num">{formatPaise(r.rent_base_paise)}</span></div> : null}
              {r.gst_paise > 0 ? <div className="list-row"><span className="k">GST</span><span className="v num">{formatPaise(r.gst_paise)}</span></div> : null}
              {r.advance_credit_paise > 0 ? <div className="list-row"><span className="k">Advance kept</span><span className="v num">{formatPaise(r.advance_credit_paise)}</span></div> : null}
              {p.note ? <div className="list-row"><span className="k">Note</span><span className="v wrap-any">{p.note}</span></div> : null}
            </div>
            {p.allocations.length > 0 ? (
              <div className="stack" style={{ gap: 0 }}>
                <span className="group-label">Paid towards</span>
                {p.allocations.map((a) => (
                  <div className="list-row" key={a.charge_id}>
                    <span className="t wrap-any grow">{a.kind === 'extra' ? a.description : 'Rent'}, {formatMonth(a.period_start)}</span>
                    <span className="num amt">{formatPaise(a.amount_paise)}</span>
                  </div>
                ))}
              </div>
            ) : null}
            {reversed && p.reversal ? <div className="inline-error" role="status">Reversed on {formatDay(p.reversal.reversed_at.slice(0, 10))}: {p.reversal.reason}</div> : null}
          </div>
        </Card>

        <div className="receipt-actions">
          <Button onClick={copy}><Icon name="check" size={18} />Copy as text</Button>
          <a className="btn accent" href={whatsappUrl(p.tenant.phone, text)} target="_blank" rel="noopener noreferrer"><Icon name="send" size={18} />Share on WhatsApp</a>
        </div>
        {copied ? <p className="inline-info" role="status">{copied}</p> : null}
        <Link to={`/tenants/${p.tenant.public_id}`} className="tap-link">Open {p.tenant.name}</Link>

        {owner && !reversed ? (
          reversing ? (
            <Card title="Reverse this payment">
              <form className="stack" onSubmit={submitReverse} noValidate>
                <p>{WHAT_CHANGES[p.kind]}</p>
                {error ? <div className="inline-error" role="alert">{error}</div> : null}
                <Field label="Reason (required)" value={reason} maxLength={255} onChange={(e) => setReason(e.target.value)} autoComplete="off" />
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <Button type="submit" variant="danger" disabled={reverse.isPending}>{reverse.isPending ? 'Reversing' : 'Reverse payment'}</Button>
                  <Button variant="ghost" onClick={() => { setReversing(false); setError(''); }}>Cancel</Button>
                </div>
              </form>
            </Card>
          ) : (
            <Button variant="danger" onClick={() => setReversing(true)}>Reverse this payment</Button>
          )
        ) : null}

        {owner ? <Button variant="ghost" className="del-btn" onClick={() => setDeleting(true)}><Icon name="trash" size={18} />Delete / undo payment</Button> : null}
        {deleting ? (
          <DeleteRecordDialog title="Delete this payment?" confirmLabel="Delete payment" onClose={(done) => { setDeleting(false); if (done) navigate(-1); }}
            run={async (why) => { await deletePayment(id, why); await refresh(); }}>
            <p>Receipt {p.receipt_no} of {formatPaise(p.amount_paise)} is removed for good and the amount due is restored straight away. Use this for a payment recorded by mistake. If the money really came and was returned, reverse it instead so the receipt stays on the books.</p>
          </DeleteRecordDialog>
        ) : null}
      </div>
    </AppShell>
  );
}
