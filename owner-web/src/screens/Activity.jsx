import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { getWhatsAppBot } from '../api/whatsappBot.js';
import { listActivity } from '../api/rent.js';
import { useAuth } from '../state/AuthContext.jsx';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { formatIstDay, formatIstTime, istDayKey } from '../lib/datetime.js';
import { addDaysYmd, monthStartOf, todayIst } from '../lib/ist.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Chip from '../components/Chip.jsx';
import Icon from '../components/Icon.jsx';
import Button from '../components/Button.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import ChipRow from '../components/ChipRow.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

// The categories come from one map on the server (audit/categories.js); the keys here are the same ones.
const CATEGORIES = [
  { key: '', label: 'All' },
  { key: 'tenancy', label: 'Tenancy' },
  { key: 'rent', label: 'Rent and charges' },
  { key: 'payments', label: 'Payments and verification' },
  { key: 'property', label: 'Property and units' },
  { key: 'auth', label: 'Auth and security' },
  { key: 'whatsapp', label: 'WhatsApp bot' },
];
const RANGES = [{ key: 'all', label: 'Any time' }, { key: 'today', label: 'Today' }, { key: 'week', label: 'Last 7 days' }, { key: 'month', label: 'This month' }, { key: 'custom', label: 'Custom' }];

// IST calendar days for the range chips. The server reads a plain date as an IST day.
function rangeDates(range, custom) {
  const today = todayIst();
  if (range === 'today') return { from: today, to: today };
  if (range === 'week') return { from: addDaysYmd(today, -6), to: today };
  if (range === 'month') return { from: monthStartOf(today), to: today };
  if (range === 'custom') return { from: custom.from || undefined, to: custom.to || undefined };
  return {};
}

function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

// What the tenant bot did, with a link to the screen where the owner acts on it. Payment screenshots wait in Payments (Verify), complaints are tickets in
// Requests, move out dates show in Upcoming vacancies on the home screen.
const BOT_LINKS = [
  { test: /^(receipt|pay_info)/, to: '/verify', text: 'Open Payments' },
  { test: /^complaint/, to: '/requests', text: 'Open Requests' },
  { test: /^vacate/, to: '/home', text: 'Open Upcoming vacancies' },
];
const botLink = (action) => BOT_LINKS.find((l) => l.test.test(action));

function BotFeed() {
  const query = useQuery({ queryKey: ['whatsapp-bot'], queryFn: getWhatsAppBot, refetchInterval: 30000, retry: false });
  if (query.isPending) return <ScreenSkeleton />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  const rows = Array.isArray(query.data && query.data.activity) ? query.data.activity : [];
  if (rows.length === 0) return <EmptyState icon="message" title="No bot activity yet" text={query.data.enabled ? 'When a tenant uses the WhatsApp bot, it shows here.' : 'The WhatsApp tenant bot is off. Turn it on in Integrations.'} />;
  return (
    <div className="list-card">
      {rows.map((a) => {
        const link = botLink(a.action);
        return (
          <div className="list-row" key={a.public_id} style={{ alignItems: 'flex-start', padding: '12px 0' }}>
            <span className="ico-circle" aria-hidden="true"><Icon name="message" size={18} /></span>
            <div className="grow">
              <span className={`t wrap-any${a.level === 'error' || a.level === 'warn' ? ' bot-warn' : ''}`}>{a.label}</span>
              <span className="s wrap-any">{a.message}</span>
              {link ? <Link className="tap-link" to={link.to}>{link.text}</Link> : null}
            </div>
            <span className="s" style={{ paddingTop: 2, flex: 'none', fontSize: 12, color: 'var(--muted)' }}>{formatIstDay(a.at)} {formatIstTime(a.at)}</span>
          </div>
        );
      })}
    </div>
  );
}

export const ENTITY_ICON = { payment: 'wallet', tenant: 'users', tenancy: 'tenants', property: 'building', property_config: 'settings', room: 'rooms', bed: 'bed', floor: 'rooms', building: 'building', meter_group: 'activity', account: 'users', user: 'users' };

export default function Activity() {
  const [params, setParams] = useSearchParams();
  const [category, setCategoryState] = useState(CATEGORIES.some((c) => c.key && c.key === params.get('category')) ? params.get('category') : '');
  const setCategory = (key) => { setCategoryState(key); setParams(key ? { category: key } : {}, { replace: true }); };
  const bot = category === 'whatsapp';
  const [range, setRange] = useState('all');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim());
  const dates = rangeDates(range, custom);
  const { user } = useAuth();
  const owner = Boolean(user && user.role === 'owner');
  const { propertiesQuery, scope, isAll, selected } = useSelectedProperty();

  const query = useInfiniteQuery({
    queryKey: ['activity', { scope, category, q, from: dates.from, to: dates.to }],
    queryFn: ({ pageParam }) => listActivity({ limit: 25, category, q, from: dates.from, to: dates.to, property_id: scope && scope !== 'all' ? scope : undefined, before: pageParam }),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.next_cursor || undefined,
    enabled: Boolean(scope) && owner && !bot,
  });

  const items = query.data ? query.data.pages.flatMap((p) => (p && Array.isArray(p.items) ? p.items : [])) : [];
  const groups = useMemo(() => {
    const byDay = new Map();
    for (const a of items) {
      const key = istDayKey(a.created_at);
      if (!byDay.has(key)) byDay.set(key, { key, label: formatIstDay(a.created_at), items: [] });
      byDay.get(key).items.push(a);
    }
    return [...byDay.values()];
  }, [items]);

  const header = <PageHeader eyebrow={isAll ? 'All properties' : selected ? selected.name : 'Everything that happened'} title="Activity log" />;
  if (!owner) return <AppShell>{header}<EmptyState icon="lock" title="Owner only" text="The activity log is only shown to the owner of the account." /></AppShell>;
  if (propertiesQuery.isPending) return <AppShell>{header}<ScreenSkeleton /></AppShell>;

  // Quick stats are counted from the events that are loaded now (the label says so while more can be loaded).
  const todayKey = todayIst();
  const stats = {
    total: items.length,
    today: items.filter((a) => istDayKey(a.created_at) === todayKey).length,
    payments: items.filter((a) => a.entity_type === 'payment').length,
    tenancy: items.filter((a) => a.entity_type === 'tenant' || a.entity_type === 'tenancy').length,
    people: new Set(items.map((a) => (a.actor && a.actor.name) || 'System')).size,
  };
  const activeLabel = (CATEGORIES.find((c) => c.key === category) || CATEGORIES[0]).label;
  const rangeLabel = (RANGES.find((r) => r.key === range) || RANGES[0]).label;

  return (
    <AppShell>
      {header}
      <div className="act-layout">
        <aside className="act-side" aria-label="Filters and summary">
          <div className="card act-filters">
            <h2 className="act-side-title">Filter</h2>
            {bot ? null : <div className="search-row">
              <Icon name="search" size={18} />
              <input className="input" type="search" aria-label="Search the activity" placeholder="Search what happened or who did it" maxLength={60} value={search} onChange={(e) => setSearch(e.target.value)} autoComplete="off" />
            </div>}
            <ChipRow role="group" aria-label="Category">
              {CATEGORIES.map((f) => <Chip key={f.label} active={category === f.key} onClick={() => setCategory(f.key)}>{f.label}</Chip>)}
            </ChipRow>
            {bot ? null : <ChipRow role="group" aria-label="Date range">
              {RANGES.map((r) => <Chip key={r.key} active={range === r.key} onClick={() => setRange(r.key)}>{r.label}</Chip>)}
            </ChipRow>}
            {!bot && range === 'custom' ? (
              <div className="act-dates">
                <div className="field"><label htmlFor="act-from">From</label><input id="act-from" className="input" type="date" max={custom.to || undefined} value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} /></div>
                <div className="field"><label htmlFor="act-to">To</label><input id="act-to" className="input" type="date" min={custom.from || undefined} value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} /></div>
              </div>
            ) : null}
          </div>

          {bot ? null : (
            <div className="card act-stats">
              <h2 className="act-side-title">Summary</h2>
              <p className="muted act-stats-sub">{activeLabel}{range !== 'all' ? `, ${rangeLabel.toLowerCase()}` : ''}{query.hasNextPage ? ', from the events loaded so far' : ''}</p>
              <dl className="act-stat-grid">
                <div><dt>Events</dt><dd className="num">{stats.total}{query.hasNextPage ? '+' : ''}</dd></div>
                <div><dt>Today</dt><dd className="num">{stats.today}</dd></div>
                <div><dt>Payments</dt><dd className="num">{stats.payments}</dd></div>
                <div><dt>Tenants</dt><dd className="num">{stats.tenancy}</dd></div>
                <div><dt>People</dt><dd className="num">{stats.people}</dd></div>
              </dl>
              <Link to="/rent" className="tap-link">Go to Rent</Link>
            </div>
          )}
        </aside>

        <div className="act-main">
          {bot ? (
            <BotFeed />
          ) : query.isPending ? (
            <ScreenSkeleton />
          ) : query.isError ? (
            <ErrorState error={query.error} onRetry={() => query.refetch()} />
          ) : groups.length === 0 ? (
            <EmptyState icon="activity" title="No activity" text="Nothing matches these filters." />
          ) : (
            groups.map((g) => (
              <section key={g.key} aria-label={g.label}>
                <p className="day-label">{g.label}</p>
                <div className="list-card">
                  {g.items.map((a) => (
                    <div className="list-row" key={a.public_id} style={{ alignItems: 'flex-start', padding: '12px 0' }}>
                      <span className={`ico-circle ${a.entity_type === 'payment' ? 'payment' : a.entity_type === 'tenant' || a.entity_type === 'tenancy' ? 'tenant' : ''}`} aria-hidden="true">
                        <Icon name={ENTITY_ICON[a.entity_type] || 'activity'} size={18} />
                      </span>
                      <div className="grow">
                        <span className="t wrap-any">{a.summary}</span>
                        <span className="s wrap-any">{a.actor && a.actor.name ? `${a.actor.name}${a.actor.role ? `, ${a.actor.role}` : ''}` : 'System'}</span>
                      </div>
                      <span className="s" style={{ paddingTop: 2, flex: 'none', fontSize: 12, color: 'var(--muted)' }}>{formatIstTime(a.created_at)}</span>
                    </div>
                  ))}
                </div>
              </section>
            ))
          )}
          {!bot && query.hasNextPage ? (
            <Button variant="ghost" block disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>{query.isFetchingNextPage ? 'Loading' : 'Show older'}</Button>
          ) : null}
        </div>
      </div>
    </AppShell>
  );
}
