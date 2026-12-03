import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { listBills } from '../api/me.js';
import { getBlob } from '../api/client.js';
import { useTenancy } from '../state/useTenancy.jsx';
import { trackFeature } from '../lib/tracker.js';
import { formatPaise } from '../lib/money.js';
import { formatDay } from '../lib/ist.js';
import TenantShell from '../components/TenantShell.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import EmptyState from '../components/EmptyState.jsx';
import QueryView from '../components/QueryView.jsx';

const TYPE = { electricity: 'Electricity', water: 'Water', gas: 'Gas', internet: 'Internet', maintenance: 'Maintenance', other: 'Other' };

function Photo({ id }) {
  const [url, setUrl] = useState(null);
  const [failed, setFailed] = useState(false);
  async function load() { try { setUrl(URL.createObjectURL(await getBlob(`/me/bills/${id}/file`))); } catch { setFailed(true); } }
  if (url) return <img src={url} alt="Bill" style={{ maxWidth: '100%', borderRadius: 12 }} />;
  return <Button variant="ghost" onClick={load}>{failed ? 'Bill not available' : 'Show bill'}</Button>;
}

export default function Bills() {
  const { tenancy } = useTenancy();
  const q = useQuery({ queryKey: ['bills', tenancy], queryFn: () => listBills(tenancy), enabled: Boolean(tenancy) });
  useEffect(() => { trackFeature('tenant_bills_view'); }, []);
  return (
    <TenantShell title="Bills" eyebrow="Electricity, water and more">
      {!tenancy ? <p className="muted">No stay yet.</p> : (
        <QueryView query={q}>
          {(d) => d.items.length === 0 ? <EmptyState icon="bill" title="No bills yet" text="Utility bills your host adds to your charges show up here." /> : (
            <div className="bill-grid" style={{ display: 'grid', gap: 12 }}>
              {d.items.map((b) => (
                <Card key={b.public_id} title={`${b.label || TYPE[b.utility_type] || 'Bill'}, ${b.period_ym}`}>
                  <div className="stack" style={{ gap: 0 }}>
                    <div className="list-row"><span className="k">Your share</span><span className="v num">{formatPaise(b.my_share_paise)}</span></div>
                    <div className="list-row"><span className="k">Whole bill</span><span className="v num">{formatPaise(b.bill_total_paise)}</span></div>
                    <div className="list-row"><span className="k">How it is charged</span><span className="v wrap-any">{b.method}</span></div>
                    <div className="list-row"><span className="k">How it is split</span><span className="v wrap-any">{b.split}</span></div>
                    {b.units != null ? <div className="list-row"><span className="k">Units</span><span className="v num">{b.units}</span></div> : null}
                    {b.reading ? <div className="list-row"><span className="k">Meter</span><span className="v num">{b.reading.prev} to {b.reading.curr}</span></div> : null}
                    {b.due_date ? <div className="list-row"><span className="k">Due</span><span className="v">{formatDay(b.due_date)}</span></div> : null}
                    <div className="list-row"><span className="k">Still to pay</span><span className="v num">{formatPaise(b.outstanding_paise)}</span></div>
                  </div>
                  <div className="row" style={{ flexWrap: 'wrap', marginTop: 8 }}>
                    {b.has_file ? <Photo id={b.public_id} /> : null}
                    {b.pay_url ? <a className="btn ghost" href={b.pay_url} target="_blank" rel="noopener noreferrer">Pay on the supplier site</a> : null}
                  </div>
                </Card>
              ))}
            </div>
          )}
        </QueryView>
      )}
    </TenantShell>
  );
}
