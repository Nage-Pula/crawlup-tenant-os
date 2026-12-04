import { useEffect, useState } from 'react';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { deleteRecord, listRecords } from './api.js';
import Badge from '../components/Badge.jsx';
import Button from '../components/Button.jsx';
import Chip from '../components/Chip.jsx';
import ChipRow from '../components/ChipRow.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import { Dialog } from '../components/Dialog.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const TABS = [
  { key: 'properties', label: 'Properties', noun: 'property', warn: 'Deletes the property with its buildings, floors, units, beds, and every tenancy, payment and charge inside it. The tenants themselves stay.' },
  { key: 'units', label: 'Flats/Rooms', noun: 'flat or room', warn: 'Deletes the unit with its beds, and every tenancy, payment and charge in it. The tenants themselves stay.' },
  { key: 'tenants', label: 'Tenants', noun: 'tenant', warn: 'Deletes the tenant with their tenancies, payments, charges and tickets, frees the unit, and switches off their app login.' },
  { key: 'payments', label: 'Payments', noun: 'payment', warn: 'Deletes the payment and its receipt. The bills it paid are unpaid again and the amount due is restored.' },
  { key: 'bills', label: 'Bills', noun: 'utility bill', warn: 'Deletes the bill, the charges it made on tenants (payments on them become advance credit) and its meter reading.' },
  { key: 'tickets', label: 'Tickets', noun: 'ticket', warn: 'Deletes the ticket and its messages.' },
];

function DeleteConfirm({ accountId, tab, record, onClose }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const del = useMutation({
    mutationFn: () => deleteRecord(accountId, tab.key, record.id, reason.trim()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['plat-records', accountId] }); qc.invalidateQueries({ queryKey: ['plat-account', accountId] }); qc.invalidateQueries({ queryKey: ['plat-accounts'] }); onClose(true); },
    onError: (e) => setError(e.message),
  });
  return (
    <Dialog title={`Delete this ${tab.noun}?`} onClose={() => onClose(false)} busy={del.isPending}>
      <div className="stack dlg-body">
        <div className="notice amber"><strong className="wrap-any">{record.title}</strong>{record.subtitle ? <span className="wrap-any">{record.subtitle}</span> : null}</div>
        <p>{tab.warn} It cannot be undone, and it is written to the platform audit with your reason.</p>
        <Field label="Reason" hint="Goes in the platform audit. 5 to 200 characters." maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
        {error ? <p className="field-error" role="alert">{error}</p> : null}
        <div className="dlg-actions">
          <Button block variant="danger" disabled={del.isPending || reason.trim().length < 5} onClick={() => { setError(''); del.mutate(); }}>{del.isPending ? 'Deleting' : `Delete ${tab.noun}`}</Button>
          <Button block variant="ghost" disabled={del.isPending} onClick={() => onClose(false)}>Cancel</Button>
        </div>
      </div>
    </Dialog>
  );
}

// "Inspect & manage records": every kind of record of one subscription, with search and a Delete on each row, so a bad tenant, bill, payment,
// unit or property can be removed without deleting the whole customer account.
export default function RecordsDrawer({ account, onClose }) {
  const [tabKey, setTabKey] = useState('tenants');
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  const [target, setTarget] = useState(null);
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  const tab = TABS.find((t) => t.key === tabKey);
  const query = useInfiniteQuery({
    queryKey: ['plat-records', account.public_id, tabKey, dq],
    queryFn: ({ pageParam }) => listRecords(account.public_id, { tab: tabKey, q: dq, limit: 25, before: pageParam }),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.next_cursor || undefined,
  });
  const rows = query.data ? query.data.pages.flatMap((p) => p.records) : [];
  return (
    <Dialog title={`Records of ${account.name}`} onClose={onClose}>
      <div className="stack dlg-body plat-records">
        <p className="muted">Delete one bad record without touching the rest of this subscription. Balances are restored and units freed in the same step.</p>
        <ChipRow role="tablist" aria-label="Record type">
          {TABS.map((t) => <Chip key={t.key} active={tabKey === t.key} onClick={() => { setTabKey(t.key); setQ(''); }}>{t.label}</Chip>)}
        </ChipRow>
        <input className="input" type="search" aria-label={`Search ${tab.label}`} placeholder={`Search ${tab.label.toLowerCase()}`} value={q} onChange={(e) => setQ(e.target.value)} />
        {query.isPending ? <ScreenSkeleton /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : rows.length === 0 ? (
          <EmptyState icon="search" title={`No ${tab.label.toLowerCase()}`} text={dq ? 'Nothing matches the search.' : 'Nothing here.'} />
        ) : (
          <ul className="plat-record-list">
            {rows.map((r) => (
              <li key={r.id} className="plat-record">
                <div className="plat-record-text">
                  <strong className="wrap-any">{r.title}</strong>
                  {r.subtitle ? <span className="muted wrap-any">{r.subtitle}</span> : null}
                </div>
                {r.badge ? <Badge>{r.badge}</Badge> : null}
                <button type="button" className="plat-mini plat-danger" aria-label={`Delete ${r.title}`} onClick={() => setTarget(r)}><Icon name="trash" size={16} />Delete</button>
              </li>
            ))}
          </ul>
        )}
        {query.hasNextPage ? <Button variant="ghost" block disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>{query.isFetchingNextPage ? 'Loading' : 'Show more'}</Button> : null}
      </div>
      {target ? <DeleteConfirm accountId={account.public_id} tab={tab} record={target} onClose={() => setTarget(null)} /> : null}
    </Dialog>
  );
}
