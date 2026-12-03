import { useEffect } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { getPayment, listPayments } from '../api/me.js';
import { useTenancy } from '../state/useTenancy.jsx';
import { trackFeature } from '../lib/tracker.js';
import { formatPaise } from '../lib/money.js';
import { formatDay, formatMonth } from '../lib/ist.js';
import TenantShell from '../components/TenantShell.jsx';
import Card from '../components/Card.jsx';
import Badge from '../components/Badge.jsx';
import Button from '../components/Button.jsx';
import EmptyState from '../components/EmptyState.jsx';
import QueryView from '../components/QueryView.jsx';

const KIND = { rent: 'Rent', deposit: 'Deposit', deposit_refund: 'Deposit refund', rent_refund: 'Rent refund' };
const METHOD = { upi: 'UPI', cash: 'Cash', bank: 'Bank transfer', other: 'Other' };

export function Payments() {
  const { tenancy } = useTenancy();
  const q = useQuery({ queryKey: ['payments', tenancy], queryFn: () => listPayments(tenancy), enabled: Boolean(tenancy) });
  return (
    <TenantShell title="Payments" eyebrow="Receipts">
      {!tenancy ? <p className="muted">No stay yet.</p> : (
        <QueryView query={q}>
          {(d) => d.items.length === 0 ? <EmptyState icon="wallet" title="No payments yet" text="Payments your host records show up here, each with a receipt." /> : (
            <Card>
              <div className="stack" style={{ gap: 0 }}>
                {d.items.map((p) => (
                  <Link key={p.public_id} to={`/payments/${p.public_id}`} className="list-row" style={{ textDecoration: 'none', color: 'inherit' }}>
                    <div className="grow"><span className="t">{KIND[p.kind] || p.kind}, receipt {p.receipt_no}</span><span className="s">{formatDay(p.paid_on)}, {METHOD[p.method] || p.method}</span></div>
                    <div className="stack" style={{ gap: 4, alignItems: 'flex-end' }}><span className="num">{formatPaise(p.amount_paise)}</span>{p.status === 'reversed' ? <Badge>Reversed</Badge> : null}</div>
                  </Link>
                ))}
              </div>
            </Card>
          )}
        </QueryView>
      )}
    </TenantShell>
  );
}

export function Receipt() {
  const { id } = useParams();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['payment', id], queryFn: () => getPayment(id) });
  useEffect(() => { trackFeature('tenant_receipt_viewed'); }, []);
  return (
    <TenantShell title="Receipt" eyebrow="Payment">
      <Button variant="ghost" onClick={() => navigate('/payments')}>Back to payments</Button>
      <QueryView query={q}>
        {({ payment: p }) => (
          <Card title={`Receipt ${p.receipt_no}`}>
            <div className="stack" style={{ gap: 0 }}>
              <div className="list-row"><span className="k">Amount</span><span className="v num">{formatPaise(p.amount_paise)}</span></div>
              <div className="list-row"><span className="k">Paid on</span><span className="v">{formatDay(p.paid_on)}</span></div>
              <div className="list-row"><span className="k">Type</span><span className="v">{KIND[p.kind] || p.kind}</span></div>
              <div className="list-row"><span className="k">Method</span><span className="v">{METHOD[p.method] || p.method}</span></div>
              {p.reference ? <div className="list-row"><span className="k">Reference</span><span className="v wrap-any">{p.reference}</span></div> : null}
              <div className="list-row"><span className="k">Property</span><span className="v wrap-any">{p.property.name}</span></div>
              <div className="list-row"><span className="k">Unit</span><span className="v wrap-any">{p.unit_label}</span></div>
              {p.allocations.map((a, i) => <div className="list-row" key={i}><span className="k">Applied to</span><span className="v wrap-any">{a.description || KIND[a.kind] || a.kind}{a.period_start ? `, ${formatMonth(a.period_start)}` : ''}: {formatPaise(a.amount_paise)}</span></div>)}
              {p.reversed ? <div className="notice red" role="status"><strong>This payment was reversed</strong><span>Ask your host if you have questions.</span></div> : null}
            </div>
            <div style={{ marginTop: 12 }}><Button variant="ghost" onClick={() => window.print()}>Print or save</Button></div>
          </Card>
        )}
      </QueryView>
    </TenantShell>
  );
}
