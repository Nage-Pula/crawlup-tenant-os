import { trackFeature } from '../lib/pxTracker.js';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getDashboard } from '../api/properties.js';
import { listDues, sendReminder } from '../api/rent.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { useUpi } from '../state/useUpi.js';
import { formatPaise } from '../lib/money.js';
import { formatDay, formatMonthLong, todayIst } from '../lib/ist.js';
import { initials } from '../lib/initials.js';
import { reminderText, whatsappUrl } from '../lib/receipt.js';
import { useMediaQuery } from '../lib/useMediaQuery.js';
import { useAuth } from '../state/AuthContext.jsx';
import MasterSheet from '../components/MasterSheet.jsx';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Chip from '../components/Chip.jsx';
import Badge from '../components/Badge.jsx';
import Icon from '../components/Icon.jsx';
import WhatsAppIcon from '../components/WhatsAppIcon.jsx';
import { formatIstDay, formatIstTime } from '../lib/datetime.js';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import Donut from '../charts/Donut.jsx';
import ChipRow from '../components/ChipRow.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'pending', label: 'Due' },
];
const COLORS = { paid: '#1f5fd0', pending: '#f2b53c', overdue: '#c62828' };

const REMIND_MESSAGES = {
  nothing_due: 'Nothing is due for this tenant.',
  no_phone: 'This tenant has no phone number.',
  not_configured: 'CrawlUP WhatsApp sending is not set up on this server yet.',
  send_failed: 'WhatsApp could not send it. Try again, or share it from your own WhatsApp.',
  error: 'Could not send. Try again.',
};

// "Last notified: 4 Dec 7:12 pm" (IST). Kept on the server (tenancy.last_reminded_at), so it is still there after a refresh.
const stampText = (iso) => `Last notified: ${formatIstDay(iso)} ${formatIstTime(iso)}`;

function RowActions({ d, upi }) {
  const t = d.tenancy;
  const qc = useQueryClient();
  const [state, setState] = useState({ phase: 'idle', reason: null, stamp: null, notified: 0 });
  const text = reminderText({ name: t.tenant.name, unit: t.unit.label, amountPaise: d.total_due_paise, dueDate: d.oldest_due_date, upi });
  const stamp = state.stamp || d.last_reminded_at;

  // One press reminds everyone in this room who owes rent (the server decides who), from the CrawlUP WhatsApp number.
  async function remind() {
    setState((s) => ({ ...s, phase: 'sending', reason: null }));
    try {
      const r = await sendReminder(t.public_id);
      if (r.sent) trackFeature('whatsapp_reminder_sent');
      setState({ phase: r.sent ? 'sent' : 'failed', reason: r.sent ? null : r.reason, stamp: r.last_reminded_at || null, notified: r.notified || 0 });
      if (r.sent) qc.invalidateQueries({ queryKey: ['dues'] });
    } catch {
      setState((s) => ({ ...s, phase: 'failed', reason: 'error' }));
    }
  }

  // Always sent from the CrawlUP number by the server. Only after a failure, a small secondary link offers the host's own WhatsApp (wa.me).
  const fallback = state.phase === 'failed' && (state.reason === 'not_configured' || state.reason === 'send_failed' || state.reason === 'error');
  const notified = state.phase === 'sent' || Boolean(stamp);
  const group = d.room_unpaid_count > 1 ? ` and the other ${d.room_unpaid_count - 1} unpaid in this room` : '';
  return (
    <span className="due-actions">
      <Link to={`/tenancies/${t.public_id}/pay`} className="btn small">Record payment</Link>
      <span className="remind-wrap">
        <button type="button" className={`remind-btn wa-remind${notified ? ' done' : ''}`} onClick={remind} disabled={state.phase === 'sending' || state.phase === 'sent'}
          title={`Sends the WhatsApp rent reminder to ${t.tenant.name}${group}`} aria-label={notified ? `Notified ${t.tenant.name}${group}. Remind again` : `Remind ${t.tenant.name}${group} on WhatsApp`}>
          <WhatsAppIcon size={14} />
          <span className="remind-label">{state.phase === 'sending' ? 'Sending' : notified ? '\u2713 Notified' : state.phase === 'failed' ? 'Try again' : 'Remind'}</span>
        </button>
        {stamp ? <span className="remind-stamp" role="status">{stampText(stamp)}</span> : null}
      </span>
      {state.phase === 'sent' && state.notified > 1 ? <span className="muted" role="status" style={{ fontSize: 12 }}>Sent to {state.notified} people in this room.</span> : null}
      {state.phase === 'failed' ? <span className="field-error" role="alert" style={{ fontSize: 12 }}>{REMIND_MESSAGES[state.reason] || REMIND_MESSAGES.error}</span> : null}
      {fallback ? <a className="muted" style={{ fontSize: 12 }} href={whatsappUrl(t.tenant.phone, text)} onClick={() => trackFeature('whatsapp_reminder_sent')} target="_blank" rel="noopener noreferrer">Share from my WhatsApp</a> : null}
    </span>
  );
}

export default function Rent() {
  const [filter, setFilter] = useState('all');
  const [view, setView] = useState(() => { try { return window.localStorage.getItem('rentView') === 'sheet' ? 'sheet' : 'list'; } catch { return 'list'; } });
  const { user } = useAuth();
  const changeView = (v) => { setView(v); try { window.localStorage.setItem('rentView', v); } catch { /* the choice just is not remembered */ } };
  const wide = useMediaQuery('(min-width: 768px)');
  const big = useMediaQuery('(min-width: 1024px)');
  const { propertiesQuery, scope, propertyId, isAll, selected } = useSelectedProperty();
  const duesQuery = useQuery({ queryKey: ['dues', scope], queryFn: () => listDues(scope), enabled: Boolean(scope) });
  const dashQuery = useQuery({ queryKey: ['dashboard', scope], queryFn: () => getDashboard(scope), enabled: Boolean(scope) });
  const upi = useUpi(propertyId);
  const [copied, setCopied] = useState(false);

  const header = <PageHeader eyebrow={`${formatMonthLong(todayIst())}${isAll ? ', all properties' : selected ? `, ${selected.name}` : ''}`} title="Rent collection" />;

  if (propertiesQuery.isPending || (scope && duesQuery.isPending)) return <AppShell>{header}<ScreenSkeleton /></AppShell>;
  if (!scope) return <AppShell>{header}<EmptyState title="No property open" text="Pick a property from the switcher at the top." /></AppShell>;
  if (duesQuery.isError) return <AppShell>{header}<ErrorState error={duesQuery.error} onRetry={() => duesQuery.refetch()} /></AppShell>;

  const all = duesQuery.data.dues;
  const rows = filter === 'all' ? all : filter === 'overdue' ? all.filter((d) => d.overdue_paise > 0) : all.filter((d) => d.pending_paise > 0);
  const money = dashQuery.data;
  const totals = { paid: money ? money.collected_paise : 0, pending: duesQuery.data.pending_paise, overdue: duesQuery.data.overdue_paise };
  const rate = money ? money.collection_rate_percent : 0;

  async function copyUpi() {
    try {
      await navigator.clipboard.writeText(upi);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const toggle = (
    <ChipRow role="group" aria-label="Rent view">
      <Chip active={view === 'list'} onClick={() => changeView('list')}>Dues list</Chip>
      <Chip active={view === 'sheet'} onClick={() => changeView('sheet')}>Master Sheet</Chip>
    </ChipRow>
  );

  if (view === 'sheet') {
    return (
      <AppShell>
        {header}
        {toggle}
        {isAll ? <EmptyState icon="rent" title="Pick one property" text="The Master Sheet has the columns of one property. Choose a property from the switcher at the top." /> : <MasterSheet key={propertyId} propertyId={propertyId} propertyName={selected ? selected.name : ''} isOwner={Boolean(user && user.role === 'owner')} />}
      </AppShell>
    );
  }

  return (
    <AppShell>
      {header}
      {toggle}
      <div className="rent-layout">
        <div className="rent-side">
          <Card>
            <div className="donut-row">
              <Donut
                label={`${rate} percent of rent collected`}
                segments={['paid', 'pending', 'overdue'].map((k) => ({ value: totals[k], color: COLORS[k] }))}
                center={{ top: `${rate}%`, bottom: 'collected' }}
                size={big ? 170 : 120}
                box={100}
                thickness={14}
                topSize={big ? 18 : 20}
                bottomSize={big ? 7 : 8}
              />
              <div className="stack donut-legend" style={{ gap: 10, flex: 1, minWidth: 0 }}>
                {[['paid', 'Collected this month'], ['pending', 'Due soon'], ['overdue', 'Overdue']].map(([k, label]) => (
                  <div className="row" key={k} style={{ gap: 8 }}>
                    <span style={{ width: 12, height: 12, borderRadius: 4, background: COLORS[k], flex: 'none' }} aria-hidden="true" />
                    <div className="stack" style={{ gap: 0 }}>
                      <span className="muted" style={{ fontSize: 14 }}>{label}</span>
                      <span className="num" style={{ fontSize: 15, fontWeight: 600 }}>{formatPaise(totals[k])}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </Card>

          {upi ? (
            <section className="hero cta" aria-label="Your UPI id">
              <span className="glyph" aria-hidden="true"><Icon name="qr" size={22} /></span>
              <div className="grow">
                <p style={{ fontSize: 14, color: 'var(--sky)' }}>Your UPI id, sent in reminders</p>
                <p className="num wrap-any" style={{ fontSize: 14, fontWeight: 600 }}>{upi}</p>
              </div>
              <button type="button" className="btn-white" onClick={copyUpi}>{copied ? 'Copied' : 'Copy'}</button>
            </section>
          ) : (
            <p className="muted" style={{ fontSize: 14 }}>Add your UPI id in Property settings and it goes into every reminder.</p>
          )}
        </div>

        <section className="rent-main panel-card" aria-label="Dues">
          <ChipRow role="group" aria-label="Filter dues">
            {FILTERS.map((f) => (
              <Chip key={f.key} active={filter === f.key} onClick={() => setFilter(f.key)}>{f.label}</Chip>
            ))}
          </ChipRow>

          {rows.length === 0 ? (
            <EmptyState
              icon="wallet"
              title={all.length === 0 ? 'Nothing is due' : 'Nothing here'}
              text={all.length === 0 ? 'Every bill made so far is paid. New bills appear on the first of the month.' : 'No dues match this filter.'}
            />
          ) : wide ? (
            <div className="dtable rent-table rent-wa" role="table" aria-label="Rent dues">
              <div className="dhead" role="row">
                <span role="columnheader">Tenant</span>
                <span role="columnheader">Unit</span>
                <span role="columnheader">Oldest due</span>
                <span role="columnheader">Amount</span>
                <span role="columnheader">Status</span>
                <span role="columnheader">Action</span>
              </div>
              {rows.map((d) => (
                <div className="drow" role="row" key={d.tenancy.public_id}>
                  <span role="cell">
                    <Link to={`/tenants/${d.tenancy.tenant.public_id}`} className="row-link">
                      <span className="avatar small" aria-hidden="true">{initials(d.tenancy.tenant.name)}</span>
                      <span className="stack" style={{ gap: 0, minWidth: 0 }}>
                        <span className="ellipsis" title={d.tenancy.tenant.name}>{d.tenancy.tenant.name}</span>
                        {d.tenancy.status === 'ended' ? <span className="s-line">Moved out</span> : null}
                      </span>
                    </Link>
                  </span>
                  <span role="cell" className="ellipsis" title={d.tenancy.unit.label}>{d.tenancy.unit.label}</span>
                  <span role="cell">{formatDay(d.oldest_due_date)}</span>
                  <span role="cell" className="num">{formatPaise(d.total_due_paise)}</span>
                  <span role="cell">{d.overdue_paise > 0 ? <Badge tone="overdue">Overdue</Badge> : <Badge tone="pending">Due</Badge>}</span>
                  <span role="cell"><RowActions d={d} upi={upi} /></span>
                </div>
              ))}
            </div>
          ) : (
            <div className="stack" style={{ gap: 12 }}>
              {rows.map((d) => (
                <div className="due-wrap" key={d.tenancy.public_id}>
                  <Link to={`/tenants/${d.tenancy.tenant.public_id}`} className="due-card">
                    <span className="avatar small" aria-hidden="true">{initials(d.tenancy.tenant.name)}</span>
                    <div className="grow">
                      <span className="t ellipsis" title={d.tenancy.tenant.name}>{d.tenancy.tenant.name}</span>
                      <span className="s wrap-any">{d.tenancy.unit.label}, due {formatDay(d.oldest_due_date)}</span>
                    </div>
                    <div className="right">
                      <span className="num amt">{formatPaise(d.total_due_paise)}</span>
                      {d.overdue_paise > 0 ? <Badge tone="overdue">Overdue</Badge> : <Badge tone="pending">Due</Badge>}
                    </div>
                  </Link>
                  <RowActions d={d} upi={upi} />
                </div>
              ))}
            </div>
          )}
          <p className="muted" style={{ fontSize: 14, textAlign: 'center' }}>
            {all.length === 0 ? '' : `${rows.length} of ${all.length} with dues`}{duesQuery.data.truncated ? ', the list is cut, filter by property to see the rest' : ''}
          </p>
        </section>
      </div>
    </AppShell>
  );
}
