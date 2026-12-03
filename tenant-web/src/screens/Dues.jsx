import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { getDues, getRentHistory } from '../api/me.js';
import { useTenancy } from '../state/useTenancy.jsx';
import { formatPaise } from '../lib/money.js';
import { formatDay, formatMonth } from '../lib/ist.js';
import TenantShell from '../components/TenantShell.jsx';
import Card from '../components/Card.jsx';
import Badge from '../components/Badge.jsx';
import QueryView from '../components/QueryView.jsx';

const NAME = (c) => (c.kind === 'extra' ? c.description : c.utility ? `${c.utility.utility_type} bill` : 'Rent');

export default function Dues() {
  const { tenancy } = useTenancy();
  const dues = useQuery({ queryKey: ['dues', tenancy], queryFn: () => getDues(tenancy), enabled: Boolean(tenancy) });
  const hist = useQuery({ queryKey: ['history', tenancy], queryFn: () => getRentHistory(tenancy), enabled: Boolean(tenancy) });
  return (
    <TenantShell title="Dues" eyebrow="What you owe">
      {!tenancy ? <p className="muted">No stay yet.</p> : (
        <div className="stack">
          <QueryView query={dues}>
            {(d) => (
              <>
                <div className="grid-2">
                  <div className={`stat wide${d.overdue_paise > 0 ? ' alert' : ' solid'}`}><span className="label">{d.overdue_paise > 0 ? 'Overdue' : 'Total due'}</span><span className="num">{formatPaise(d.outstanding_paise)}</span></div>
                  <div className="stat wide"><span className="label">Next due</span><span className="num sm">{d.next_due_date ? formatDay(d.next_due_date) : 'Nothing due'}</span></div>
                  <div className="stat wide"><span className="label">Overdue</span><span className="num">{formatPaise(d.overdue_paise)}</span></div>
                  <div className="stat wide"><span className="label">Advance credit</span><span className="num">{formatPaise(d.credit_paise)}</span></div>
                </div>
                {d.outstanding_paise > 0 ? <Link to="/pay" className="btn block">Pay now</Link> : null}
                <Card title="Open charges">
                  {d.charges.length === 0 ? <p className="muted">Nothing is due. You are all paid up.</p> : (
                    <div className="stack" style={{ gap: 0 }}>
                      {d.charges.map((c) => (
                        <div className="list-row" key={c.public_id}>
                          <div className="grow">
                            <span className="t wrap-any">{NAME(c)}, {formatMonth(c.period_start)}</span>
                            <span className="s">Due {formatDay(c.due_date)}{c.days_charged < c.days_in_period ? `, ${c.days_charged} of ${c.days_in_period} days` : ''}{c.gst_paise > 0 ? `, GST ${formatPaise(c.gst_paise)}` : ''}{c.paid_paise > 0 ? `, paid ${formatPaise(c.paid_paise)}` : ''}</span>
                          </div>
                          <div className="stack" style={{ gap: 4, alignItems: 'flex-end' }}>
                            <span className="num">{formatPaise(c.outstanding_paise)}</span>
                            {c.status === 'overdue' ? <Badge>Overdue</Badge> : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              </>
            )}
          </QueryView>
          <QueryView query={hist}>
            {(h) => (
              <Card title="Rent history">
                <div className="stack" style={{ gap: 0 }}>
                  <div className="list-row"><span className="k">Rent now</span><span className="v num">{formatPaise(h.current_rent_paise)}</span></div>
                  {h.rent_changes.map((c, i) => <div className="list-row" key={i}><span className="k">Rent changed</span><span className="v num wrap-any">{formatPaise(c.new_rent_paise)} from {formatDay(c.effective_from)}</span></div>)}
                  {h.charges.map((c) => (
                    <div className="list-row" key={c.public_id}>
                      <div className="grow"><span className="t wrap-any">{NAME(c)}, {formatMonth(c.period_start)}</span><span className="s">Due {formatDay(c.due_date)}</span></div>
                      <div className="stack" style={{ gap: 4, alignItems: 'flex-end' }}><span className="num">{formatPaise(c.amount_paise)}</span><span className="s">{c.outstanding_paise === 0 ? 'Paid' : `${formatPaise(c.outstanding_paise)} left`}</span></div>
                    </div>
                  ))}
                </div>
              </Card>
            )}
          </QueryView>
        </div>
      )}
    </TenantShell>
  );
}
