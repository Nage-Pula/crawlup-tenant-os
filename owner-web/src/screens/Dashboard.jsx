import { trackFeature } from '../lib/pxTracker.js';
import { lazy, Suspense, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { getDashboard } from '../api/properties.js';
import { useAuth } from '../state/AuthContext.jsx';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { GROUP_META } from '../lib/units.js';
import { formatPaise } from '../lib/money.js';
import { formatIstDay, formatIstTime } from '../lib/datetime.js';
import { formatMonthLong, shortMonthOfKey, todayIst } from '../lib/ist.js';
import { listActivity } from '../api/rent.js';
import { ENTITY_ICON } from './Activity.jsx';
import { useMediaQuery } from '../lib/useMediaQuery.js';
import { usePendingCount } from '../state/usePendingCount.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import ScreenBoundary from '../components/ScreenBoundary.jsx';
import Button from '../components/Button.jsx';
import Icon from '../components/Icon.jsx';
import ErrorState from '../components/ErrorState.jsx';
import PropertyTypeBadge from '../components/PropertyTypeBadge.jsx';
import PropertySwitcher from '../components/PropertySwitcher.jsx';
import UpcomingVacancies from '../components/UpcomingVacancies.jsx';
import EmptyState from '../components/EmptyState.jsx';
import { ScreenSkeleton, SkeletonBlock } from '../components/Spinner.jsx';
import Donut from '../charts/Donut.jsx';
import Sparkline from '../charts/Sparkline.jsx';
import BarChart from '../charts/BarChart.jsx';

// One broken widget shows a small "Reload Screen" card and leaves the rest of the dashboard working.
function Widget({ label, children }) {
  return <ScreenBoundary label={label} compact>{children}</ScreenBoundary>;
}

function greeting() {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date()));
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

// One colour per kind. Kinds are never added together: each gets its own donut and its own numbers.
const GROUP_COLOR = { beds: '#ec4899', desks: '#f37021', flats: '#1f5fd0', shops_offices: '#1e7f4f' };
const GROUP_ORDER = ['beds', 'desks', 'flats', 'shops_offices'];
const VACANT_LABEL = { beds: 'Vacant beds', desks: 'Vacant desks', flats: 'Vacant flats', shops_offices: 'Vacant units' };

function OccBlock({ title, kind, group, color, donut }) {
  return (
    <div className="occ-block">
      <Donut
        label={`${kind} occupancy ${group.percent} percent`}
        segments={[{ value: group.occupied, color }]}
        center={{ top: `${group.percent}%`, ...(donut.showBottom ? { bottom: 'occupied' } : {}) }}
        size={donut.size}
        box={donut.box}
        thickness={donut.thickness}
        topSize={donut.topSize}
        bottomSize={donut.bottomSize}
      />
      <div className="stack">
        {title ? <strong style={{ fontSize: 14 }}>{title}</strong> : null}
        <span className="row" style={{ gap: 8, fontSize: 14 }}>
          <span className="swatch" style={{ background: color }} aria-hidden="true" />
          Occupied <strong className="num">{group.occupied}</strong>
        </span>
        <span className="row" style={{ gap: 8, fontSize: 14 }}>
          <span className="swatch" style={{ background: '#e1e7f2' }} aria-hidden="true" />
          Vacant <strong className="num">{group.vacant}</strong>
        </span>
        {group.reserved > 0 ? (
          <span className="row" style={{ gap: 8, fontSize: 14 }}>
            <span className="swatch" style={{ background: 'var(--amber)' }} aria-hidden="true" />
            Reserved <strong className="num">{group.reserved}</strong>
          </span>
        ) : null}
      </div>
    </div>
  );
}

function OccupancyBody({ keys, occupancy, donut }) {
  const many = keys.length > 1;
  return (
    <div className={`occ-blocks${many ? ' many' : ''}`}>
      {keys.map((k) => (
        <OccBlock key={k} title={many ? GROUP_META[k].label : ''} kind={GROUP_META[k].label} group={occupancy[k]} color={GROUP_COLOR[k]} donut={donut} />
      ))}
    </div>
  );
}

// "Beds 40%, Flats 0%" for the per property list of the All view.
function occupancySummary(occupancy) {
  const parts = GROUP_ORDER.filter((k) => occupancy[k]).map((k) => `${GROUP_META[k].label} ${occupancy[k].percent}%`);
  return parts.length > 0 ? parts.join(', ') : 'No units yet';
}

function PropertyList({ rows, properties, onOpen }) {
  const byId = Object.fromEntries(properties.map((p) => [p.public_id, p]));
  return (
    <Card title="Properties">
      <div className="stack" style={{ gap: 10 }}>
        {rows.map((r) => {
          const p = byId[r.property_id];
          return (
            <button key={r.property_id} type="button" className="sheet-item chooser-item" onClick={() => onOpen(r.property_id)}>
              <span className="sheet-item-name">
                <strong>{r.name}</strong>
                {p && p.city ? <span className="muted"> ({p.city})</span> : null}
                <span className="muted chooser-count">{occupancySummary(r.occupancy)}</span>
              </span>
              <span className="sheet-item-tail"><PropertyTypeBadge type={r.type} /></span>
            </button>
          );
        })}
      </div>
    </Card>
  );
}

function AccountRow() {
  const { user, account, logout } = useAuth();
  const navigate = useNavigate();
  return (
    <Card>
      <div className="row between">
        <div style={{ minWidth: 0 }}>
          <p className="ellipsis" title={user ? user.name : undefined} style={{ fontWeight: 600 }}>{user ? user.name : ''}</p>
          <p className="muted ellipsis" title={account ? account.name : undefined} style={{ fontSize: 14 }}>{account ? account.name : ''}</p>
        </div>
        <Button
          variant="danger"
          onClick={() => {
            logout();
            navigate('/login', { replace: true });
          }}
        >
          <Icon name="logout" size={18} />
          Log out
        </Button>
      </div>
    </Card>
  );
}

// "Payments to verify": tenant claims waiting for the owner, for the property chosen in the switcher.
function VerifyTile({ count, to = '/verify', label = 'Payments to verify', icon = 'wallet', say = 'waiting' }) {
  return (
    <Link to={to} className={`verify-tile${count > 0 ? ' has-some' : ''}`} aria-label={`${label}, ${count} ${say}`}>
      <span className="kpi-ico" aria-hidden="true"><Icon name={icon} size={22} /></span>
      <span className="grow stack" style={{ gap: 0 }}>
        <span className="num">{count}</span>
        <span className="label">{label}</span>
      </span>
      <Icon name="chevronRight" size={18} />
    </Link>
  );
}

// recharts is large: the graphs load in their own chunk after the dashboard is on screen.
const OwnerGraphs = lazy(() => import('../charts/OwnerGraphs.jsx'));

export default function Dashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { propertiesQuery, properties, selected, isAll, scope, select, terms } = useSelectedProperty();
  const wide = useMediaQuery('(min-width: 768px)');

  useEffect(() => { trackFeature('dashboard_view'); }, []);

  const firstName = (user && user.name ? user.name.split(' ')[0] : '') || 'there';

  // Real numbers: one request for one property or for all of them (consolidated): occupancy, rent collected, dues, trend.
  const waiting = usePendingCount();
  const dashboardQuery = useQuery({ queryKey: ['dashboard', scope], queryFn: () => getDashboard(scope), enabled: Boolean(scope) });
  const owner = Boolean(user && user.role === 'owner');
  // The activity log is for the owner only, so staff do not get the card.
  const activityQuery = useQuery({
    queryKey: ['activity', 'recent', scope],
    queryFn: () => listActivity({ limit: 5, property_id: scope && scope !== 'all' ? scope : undefined }),
    enabled: Boolean(scope) && owner,
  });

  const mobileHeader = (
    <header className="topbar" style={{ alignItems: 'flex-start' }}>
      <div className="stack" style={{ gap: 4, minWidth: 0, flex: 1 }}>
        <div className="row" style={{ gap: 8 }}>
          <div className="logo-chip">
            <img src={`${import.meta.env.BASE_URL}crawlup-logo.png`} alt="CrawlUP" />
          </div>
          <span className="muted ellipsis" title={`${greeting()}, ${firstName}`} style={{ fontSize: 14 }}>{greeting()}, {firstName}</span>
        </div>
        <PropertySwitcher />
      </div>
      <button type="button" className="icon-btn" aria-label="Notifications" style={{ marginTop: 21 }}>
        <Icon name="bell" size={20} />
      </button>
    </header>
  );
  const header = wide ? <PageHeader eyebrow={`${greeting()}, ${firstName}`} title="Dashboard" /> : mobileHeader;

  if (propertiesQuery.isPending) {
    return (
      <AppShell>
        {header}
        <ScreenSkeleton />
      </AppShell>
    );
  }

  if (propertiesQuery.isError) {
    return (
      <AppShell>
        {header}
        <ErrorState error={propertiesQuery.error} onRetry={() => propertiesQuery.refetch()} />
      </AppShell>
    );
  }

  if (!scope) {
    return (
      <AppShell>
        {header}
        <EmptyState title="No property yet" text="No property is open. Pick one from the switcher at the top." />
      </AppShell>
    );
  }

  const occupancy = dashboardQuery.data?.occupancy ?? {};
  const keys = GROUP_ORDER.filter((k) => occupancy[k]);
  const unitTotal = isAll ? properties.reduce((n, p) => n + (p.counts ? p.counts.units : 0), 0) : (selected.counts ? selected.counts.units : 0);
  const byProperty = Array.isArray(dashboardQuery.data?.by_property) ? dashboardQuery.data.by_property : [];
  const pending = dashboardQuery.isPending;
  const failed = dashboardQuery.isError;
  const openProperty = (id) => select(id);
  const money = dashboardQuery.data;
  const collectedPct = money ? money.collection_rate_percent : 0;
  const owedTotal = money ? money.collected_paise + money.pending_paise + money.overdue_paise : 0;
  const duesPaise = money ? money.pending_paise + money.overdue_paise : 0;
  const overdueCount = money ? money.overdue_count : 0;
  const trend = money && Array.isArray(money.trend_6m) ? money.trend_6m : [];
  const verifyCount = money && typeof money.pending_verifications === 'number' ? money.pending_verifications : waiting;
  const billCount = money && typeof money.pending_utility_bills === 'number' ? money.pending_utility_bills : 0;

  const hero = (
    <Widget label="The collection summary"><section className="hero" aria-label="Collected this month">
      <div className="row between">
        <span className="eyebrow">Collected in {formatMonthLong(todayIst())}</span>
      </div>
      <div className="num big">{money ? formatPaise(money.collected_paise) : ''}</div>
      <Sparkline values={trend.length > 1 ? trend.map((m) => m.collected_paise) : [0, 0]} label="Rent collected over the last 6 months" />
      <div className="stack" style={{ gap: 6 }}>
        <div className="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow={collectedPct} aria-label="Collected share">
          <span style={{ width: `${collectedPct}%` }} />
        </div>
        <div className="foot">
          <span>{money ? `${collectedPct}% collected of ${formatPaise(owedTotal)}` : 'Loading'}</span>
          {money && money.advance_credit_paise > 0 ? <span>Advance held {formatPaise(money.advance_credit_paise)}</span> : null}
        </div>
      </div>
    </section></Widget>
  );

  const barCard = (
    <Widget label="The rent chart"><Card
      title="Rent collected, last 6 months"
      action={<span className="aside">in lakh ₹</span>}
    >
      <BarChart
        label="Rent collected by month"
        fluid={wide}
        height={wide ? 190 : 124}
        items={trend.map((m, i) => ({ label: shortMonthOfKey(m.month), value: m.collected_paise, highlight: i === trend.length - 1 }))}
        formatValue={formatPaise}
        formatTop={(v) => (v / 10000000).toFixed(1)}
      />
    </Card></Widget>
  );

  const recent = activityQuery.data && Array.isArray(activityQuery.data.items) ? activityQuery.data.items.slice(0, wide ? 5 : 3) : [];
  const recentCard = owner ? (
    <Widget label="Recent activity"><Card title="Recent activity" action={<Link to="/activity" className="tap-link">See all</Link>}>
      {activityQuery.isPending ? (
        <SkeletonBlock height={90} />
      ) : activityQuery.isError ? (
        <p className="muted">Could not load the activity.</p>
      ) : recent.length === 0 ? (
        <p className="muted">Nothing has happened yet.</p>
      ) : recent.map((a) => (
        <div className="list-row" key={a.public_id}>
          <span className={`ico-circle ${a.entity_type === 'payment' ? 'payment' : a.entity_type === 'tenant' || a.entity_type === 'tenancy' ? 'tenant' : ''}`} aria-hidden="true">
            <Icon name={ENTITY_ICON[a.entity_type] || 'activity'} size={18} />
          </span>
          <div className="grow">
            <span className="t wrap-any">{a.summary}</span>
            <span className="s">{formatIstDay(a.created_at)}, {formatIstTime(a.created_at)}</span>
          </div>
        </div>
      ))}
    </Card></Widget>
  ) : null;

  const duesTile = (extra = {}) => (
    <div className="tile3 left warn" style={extra}>
      <span style={{ display: 'inline-flex' }}><Icon name="wallet" size={28} /></span>
      <div className="stack" style={{ gap: 2 }}>
        <span className="num">{formatPaise(duesPaise)}</span>
        <span className="label">Dues pending</span>
      </div>
    </div>
  );

  const nothingYet = !pending && !failed && keys.length === 0 ? (
    <Card>
      <div className="stack">
        <p className="muted">{terms.noneYet}</p>
        <Button onClick={() => navigate('/rooms/add')}>{terms.add}</Button>
      </div>
    </Card>
  ) : null;

  const propertyList = isAll && !pending && !failed && byProperty.length > 0
    ? <Widget label="The property list"><PropertyList rows={byProperty} properties={properties} onOpen={openProperty} /></Widget>
    : null;

  const graphs = !pending && !failed && keys.length > 0 && scope ? <Widget label="The graphs"><Suspense fallback={null}><OwnerGraphs scope={scope} /></Suspense></Widget> : null;

  if (wide) {
    const kpis = [];
    if (isAll) kpis.push({ key: 'props', label: 'Properties', value: properties.length, icon: 'building' });
    kpis.push({ key: 'units', label: isAll ? 'Units' : terms.tile, value: unitTotal, icon: 'rooms' });
    for (const k of keys) kpis.push({ key: k, label: VACANT_LABEL[k], value: occupancy[k].vacant, icon: k === 'beds' || k === 'desks' ? 'bed' : 'rooms' });
    return (
      <AppShell>
        {header}

        <div className="dash-row1">
          {hero}
          {pending ? (
            <SkeletonBlock height={220} />
          ) : failed ? (
            <ErrorState error={dashboardQuery.error} onRetry={() => dashboardQuery.refetch()} />
          ) : (
            <Card title="Occupancy" className="occ-card">
              <div className="occ-body">
                {keys.length > 0 ? <OccupancyBody keys={keys} occupancy={occupancy} donut={{ size: 150, box: 100, thickness: 14, topSize: 20, bottomSize: 8, showBottom: true }} /> : <p className="muted">{terms.noneYet}</p>}
              </div>
            </Card>
          )}
        </div>

        {pending || failed ? null : (
          <div className="dash-tiles">
            {kpis.map((k) => (
              <div className="kpi" key={k.key}>
                <span className="kpi-ico" aria-hidden="true"><Icon name={k.icon} size={22} /></span>
                <span className="num value">{k.value}</span>
                <span className="label">{k.label}</span>
              </div>
            ))}
            <div className="kpi danger">
              <span className="kpi-ico" aria-hidden="true"><Icon name="wallet" size={22} /></span>
              <span className="num value">{overdueCount}</span>
              <span className="label">Overdue tenants</span>
            </div>
          </div>
        )}

        {pending || failed ? null : <VerifyTile count={verifyCount} />}
        {pending || failed ? null : <VerifyTile count={billCount} to="/bills" label="Bills to review" icon="bill" say="to review" />}

        {pending || failed ? null : <Widget label="Upcoming vacancies"><UpcomingVacancies /></Widget>}

        {nothingYet}
        {propertyList}

        {graphs}

        <div className="dash-row3">
          {barCard}
          {recentCard}
        </div>

      </AppShell>
    );
  }

  const only = keys.length === 1 ? keys[0] : null;

  return (
    <AppShell>
      {header}

      {hero}
      {pending ? (
        <SkeletonBlock height={113} />
      ) : failed ? (
        <ErrorState error={dashboardQuery.error} onRetry={() => dashboardQuery.refetch()} />
      ) : (
        <>
          {only ? (
            <div className="grid-3">
              <div className="tile3">
                <Donut
                  label={`${GROUP_META[only].label} occupancy ${occupancy[only].percent} percent`}
                  segments={[{ value: occupancy[only].occupied, color: GROUP_COLOR[only] }]}
                  center={{ top: `${occupancy[only].percent}%` }}
                  size={64}
                  box={80}
                  thickness={10}
                  topSize={18}
                />
                <span className="label">Occupancy</span>
              </div>
              <div className="tile3 left">
                <span style={{ color: 'var(--blue-600)', display: 'inline-flex' }}><Icon name={only === 'beds' || only === 'desks' ? 'bed' : 'rooms'} size={28} /></span>
                <div className="stack" style={{ gap: 2 }}>
                  <span className="num">{occupancy[only].vacant}</span>
                  <span className="label">{VACANT_LABEL[only]}</span>
                </div>
              </div>
              {duesTile()}
            </div>
          ) : keys.length > 1 ? (
            <>
              <Card title="Occupancy">
                <OccupancyBody keys={keys} occupancy={occupancy} donut={{ size: 64, box: 80, thickness: 10, topSize: 18, bottomSize: 8, showBottom: false }} />
              </Card>
              {duesTile({ width: '100%', flexDirection: 'row', justifyContent: 'flex-start', gap: 12 })}
            </>
          ) : (
            duesTile({ width: '100%', flexDirection: 'row', justifyContent: 'flex-start', gap: 12 })
          )}
          <VerifyTile count={verifyCount} />
          <VerifyTile count={billCount} to="/bills" label="Bills to review" icon="bill" say="to review" />
          <Widget label="Upcoming vacancies"><UpcomingVacancies /></Widget>
          {nothingYet}
        </>
      )}

      {propertyList}

      {graphs}

      {barCard}

      <section aria-label="Quick actions">
        <div className="quick-grid">
          <Link to="/tenants/new" className="quick">
            <Icon name="users" />
            <span>Add tenant</span>
          </Link>
          <Link to="/rent" className="quick">
            <Icon name="wallet" />
            <span>Collect rent</span>
          </Link>
          <button type="button" className="quick accent" onClick={() => navigate('/rooms/add')}>
            <Icon name="plus" />
            <span>{terms.addShort}</span>
          </button>
          <button type="button" className="quick" disabled title="Coming soon">
            <Icon name="report" />
            <span>Reports</span>
          </button>
        </div>
        <p className="muted" style={{ fontSize: 14, marginTop: 6 }}>Reports are coming soon.</p>
      </section>

      {recentCard}

      <AccountRow />
    </AppShell>
  );
}
