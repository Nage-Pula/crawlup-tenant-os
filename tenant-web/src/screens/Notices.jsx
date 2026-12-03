import { useQuery } from '@tanstack/react-query';
import { listNotices } from '../api/me.js';
import { useTenancy } from '../state/useTenancy.jsx';
import { formatIstDay, formatIstTime } from '../lib/datetime.js';
import TenantShell from '../components/TenantShell.jsx';
import Card from '../components/Card.jsx';
import EmptyState from '../components/EmptyState.jsx';
import QueryView from '../components/QueryView.jsx';

export default function Notices() {
  const { tenancy } = useTenancy();
  const q = useQuery({ queryKey: ['notices', tenancy], queryFn: () => listNotices(tenancy), enabled: Boolean(tenancy) });
  return (
    <TenantShell title="Notices" eyebrow="What happened">
      {!tenancy ? <p className="muted">No stay yet.</p> : (
        <QueryView query={q}>
          {(d) => d.items.length === 0 ? <EmptyState icon="bell" title="Nothing yet" text="Payments, reminders, new bills and rent changes show up here." /> : (
            <Card>
              <div className="stack" style={{ gap: 0 }}>
                {d.items.map((n, i) => <div className="list-row" key={i}><div className="grow"><span className="t wrap-any">{n.text}</span><span className="s">{formatIstDay(n.at)}, {formatIstTime(n.at)}</span></div></div>)}
              </div>
            </Card>
          )}
        </QueryView>
      )}
    </TenantShell>
  );
}
