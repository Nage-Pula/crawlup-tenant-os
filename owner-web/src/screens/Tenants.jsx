import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import { listTenants } from '../api/rent.js';
import { useAuth } from '../state/AuthContext.jsx';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { formatPaise } from '../lib/money.js';
import { formatDay } from '../lib/ist.js';
import { initials } from '../lib/initials.js';
import { useMediaQuery } from '../lib/useMediaQuery.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Chip from '../components/Chip.jsx';
import ChipRow from '../components/ChipRow.jsx';
import Button from '../components/Button.jsx';
import Icon from '../components/Icon.jsx';
import DueBadge from '../components/DueBadge.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import UsageMeter from '../components/UsageMeter.jsx';
import TenantPanel from '../components/TenantPanel.jsx';
import LoginLinkButton from '../components/LoginLinkButton.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const FILTERS = [
  { key: 'active', label: 'Active' },
  { key: 'archived', label: 'Archived' },
  { key: '', label: 'All' },
];

// POC and ID proof state, small, next to the name.
export function TenantFlags({ t }) {
  const id = t.id_proof_status || 'pending';
  return (
    <span className="t-flags">
      {t.is_primary_contact ? <span className="poc-badge" title="Primary Contact (POC)">POC</span> : null}
      <span className={`id-pill ${id}`} title="ID proof status">ID: {id === 'verified' ? 'Verified' : id === 'uploaded' ? 'Uploaded' : 'Pending'}</span>
    </span>
  );
}

function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export default function Tenants() {
  const { id } = useParams();
  const { user } = useAuth();
  const isOwner = Boolean(user && user.role === 'owner');
  const { propertiesQuery, scope, isAll, selected } = useSelectedProperty();
  const [status, setStatus] = useState('active');
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim());
  const wide = useMediaQuery('(min-width: 768px)');
  const split = useMediaQuery('(min-width: 1024px)');

  const query = useInfiniteQuery({
    queryKey: ['tenants', { scope, status, q }],
    queryFn: ({ pageParam }) => listTenants({ status, q, property_id: scope && scope !== 'all' ? scope : undefined, limit: 50, before: pageParam }),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.next_cursor || undefined,
    enabled: Boolean(scope),
  });

  const rows = query.data ? query.data.pages.flatMap((p) => p.tenants) : [];
  const selectedId = id || (split && rows[0] ? rows[0].public_id : null);

  const header = (
    <PageHeader
      eyebrow={isAll ? 'All properties' : selected ? selected.name : 'Everyone staying with you'}
      title="Tenants"
      actions={
        <>
          {isOwner ? (
            <Link to="/onboarding-forms" className="btn ghost mobile-hide-label" aria-label="Share onboarding form">
              <Icon name="qr" size={18} />
              <span>Share Onboarding Form</span>
            </Link>
          ) : null}
          {isOwner ? (
            <Link to="/import" className="btn ghost mobile-hide-label" aria-label="Import from a file">
              <Icon name="download" size={18} />
              <span>Import</span>
            </Link>
          ) : null}
          <Link to="/tenants/new" className="btn mobile-hide-label" aria-label="Add tenant">
            <Icon name="plus" size={18} />
            <span>Add tenant</span>
          </Link>
        </>
      }
    />
  );

  if (propertiesQuery.isPending) return <AppShell>{header}<ScreenSkeleton /></AppShell>;

  return (
    <AppShell>
      {header}
      <div className="usage-row"><UsageMeter /></div>
      <div className={`tenants-layout${split ? ' split' : ''}`}>
        <section className="panel-card tenants-main" aria-label="Tenant list">
          <div className="toolbar">
            <ChipRow role="group" aria-label="Filter tenants">
              {FILTERS.map((f) => (
                <Chip key={f.label} active={status === f.key} onClick={() => setStatus(f.key)}>{f.label}</Chip>
              ))}
            </ChipRow>
          </div>
          <div className="search-row">
            <Icon name="search" size={18} />
            <input
              className="input"
              type="search"
              aria-label="Search tenants by name or phone"
              placeholder="Search by name or phone"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              autoComplete="off"
            />
          </div>

          {query.isPending ? (
            <ScreenSkeleton />
          ) : query.isError ? (
            <ErrorState error={query.error} onRetry={() => query.refetch()} />
          ) : rows.length === 0 ? (
            q ? (
              <EmptyState icon="search" title="No tenant found" text="No tenant matches that name or phone number." />
            ) : (
              <EmptyState
                icon="tenants"
                title={status === 'archived' ? 'No archived tenants' : 'No tenants yet'}
                text={status === 'archived' ? 'Tenants you archive appear here.' : 'Add your first tenant, then give them a unit.'}
                action={status === 'archived' ? null : <Link to="/tenants/new" className="btn">Add tenant</Link>}
              />
            )
          ) : wide ? (
            <div className={`dtable tenants-table${isOwner ? ' with-login' : ''}`} role="table" aria-label="Tenants">
              <div className="dhead" role="row">
                <span role="columnheader">Tenant</span>
                <span role="columnheader">Unit</span>
                <span role="columnheader">Rent</span>
                <span role="columnheader" className="col-moved">Since</span>
                <span role="columnheader">Dues</span>
                {isOwner ? <span role="columnheader">Login</span> : null}
              </div>
              {rows.map((t) => {
                const cur = t.current_tenancy;
                const isSel = split && selectedId === t.public_id;
                return (
                  <div className={`drow${isSel ? ' selected' : ''}`} role="row" key={t.public_id}>
                    <span role="cell">
                      <Link to={`/tenants/${t.public_id}`} className="row-link" aria-current={isSel ? 'true' : undefined}>
                        <span className="avatar small" aria-hidden="true">{initials(t.name)}</span>
                        <span className="stack" style={{ gap: 0, minWidth: 0 }}>
                          <span className="ellipsis" title={t.name}>{t.name}{t.onboarded_via_form ? <span className="of-badge" title="This person filled your onboarding form">Onboarded via Form</span> : null}</span>
                          <span className="s-line ellipsis" title={t.phone}>{t.phone.replace(/^\+91/, '+91 ')}</span>
                          <TenantFlags t={t} />
                        </span>
                      </Link>
                    </span>
                    <span role="cell" className="ellipsis" title={cur ? cur.unit.label : undefined}>{cur ? cur.unit.label : '-'}</span>
                    <span role="cell" className="num">{cur ? formatPaise(cur.rent_paise) : '-'}</span>
                    <span role="cell" className="col-moved">{cur ? formatDay(cur.start_date) : '-'}</span>
                    <span role="cell"><DueBadge overdue={t.overdue_paise} pending={t.pending_paise} hasTenancy={Boolean(cur)} /></span>
                    {isOwner ? <span role="cell" className="ll-cell">{t.status === 'active' ? <LoginLinkButton tenant={t} /> : null}</span> : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="stack" style={{ gap: 10 }}>
              {rows.map((t) => {
                const cur = t.current_tenancy;
                return (
                  <div key={t.public_id} className="tenant-card-row">
                    <Link to={`/tenants/${t.public_id}`} className="due-card">
                      <span className="avatar small" aria-hidden="true">{initials(t.name)}</span>
                      <div className="grow">
                        <span className="t ellipsis" title={t.name}>{t.name}</span>
                        {t.onboarded_via_form ? <span className="of-badge">Onboarded via Form</span> : null}
                        <TenantFlags t={t} />
                        <span className="s wrap-any">{cur ? cur.unit.label : t.status === 'archived' ? 'Archived' : 'No unit yet'}</span>
                      </div>
                      <div className="right">
                        <span className="num amt">{cur ? formatPaise(cur.rent_paise) : ''}</span>
                        <DueBadge overdue={t.overdue_paise} pending={t.pending_paise} hasTenancy={Boolean(cur)} />
                      </div>
                    </Link>
                    {isOwner && t.status === 'active' ? <LoginLinkButton tenant={t} /> : null}
                  </div>
                );
              })}
            </div>
          )}
          {query.hasNextPage ? (
            <Button variant="ghost" block disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>
              {query.isFetchingNextPage ? 'Loading' : 'Show more'}
            </Button>
          ) : rows.length > 0 ? (
            <p className="muted" style={{ fontSize: 14, textAlign: 'center' }}>{rows.length} {rows.length === 1 ? 'tenant' : 'tenants'}</p>
          ) : null}
        </section>

        {split ? (
          selectedId ? (
            <TenantPanel tenantId={selectedId} />
          ) : (
            <EmptyState icon="tenants" title="Pick a tenant" text="Choose a tenant on the left to see the details." />
          )
        ) : null}
      </div>
    </AppShell>
  );
}
