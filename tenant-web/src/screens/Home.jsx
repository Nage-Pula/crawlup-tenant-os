import { useEffect } from 'react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { getProfile } from '../api/me.js';
import { useTenancy } from '../state/useTenancy.jsx';
import { trackFeature } from '../lib/tracker.js';
import { formatPaise } from '../lib/money.js';
import { formatDay } from '../lib/ist.js';
import TenantShell from '../components/TenantShell.jsx';
import Card from '../components/Card.jsx';
import Icon from '../components/Icon.jsx';
import EmptyState from '../components/EmptyState.jsx';
import QueryView from '../components/QueryView.jsx';

function Contact({ owner }) {
  if (!owner) return null;
  return (
    <Card title="Your host">
      <div className="stack" style={{ gap: 10 }}>
        <span className="wrap-any"><strong>{owner.business_name}</strong>{owner.name ? `, ${owner.name}` : ''}</span>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          {owner.phone ? <a className="btn ghost" href={`tel:${owner.phone}`}><Icon name="phone" size={18} />Call</a> : null}
          {owner.whatsapp_url ? <a className="btn ghost" href={owner.whatsapp_url} target="_blank" rel="noopener noreferrer"><Icon name="message" size={18} />WhatsApp</a> : null}
        </div>
      </div>
    </Card>
  );
}

// First sign in with the shared password: invite the tenant to choose their own. Optional, and it can be put off for this visit.
function PasswordNudge() {
  const q = useQuery({ queryKey: ['profile'], queryFn: getProfile });
  const [hidden, setHidden] = useState(() => { try { return sessionStorage.getItem('crawlup_pw_nudge') === '1'; } catch { return false; } });
  if (hidden || !q.data || !q.data.profile.password_is_shared) return null;
  return (
    <div className="notice blue" role="status">
      <strong>Choose your own password?</strong>
      <span>You are signed in with the password your host gave you. You can set your own, or keep it.</span>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <Link to="/profile#password" className="btn">Set my password</Link>
        <button type="button" className="btn ghost" onClick={() => { try { sessionStorage.setItem('crawlup_pw_nudge', '1'); } catch { /* ignore */ } setHidden(true); }}>Not now</button>
      </div>
    </div>
  );
}

export default function Home() {
  const { home } = useTenancy();
  useEffect(() => { trackFeature('tenant_home_view'); }, []);
  return (
    <TenantShell title="Home" eyebrow="Your stay">
      <QueryView query={home}>
        {(d) => !d.selected ? (
          <EmptyState icon="home" title="No stay yet" text="Your host has not added a stay for you. Contact your host if this looks wrong." />
        ) : (
          <div className="stack">
            <PasswordNudge />
            <div className="grid-2">
              <div className={`stat wide solid`}><span className="label">{d.selected.overdue_paise > 0 ? 'Overdue' : 'Due now'}</span><span className="num">{formatPaise(d.selected.outstanding_paise)}</span></div>
              <div className="stat wide"><span className="label">Monthly rent</span><span className="num">{formatPaise(d.selected.rent_paise)}</span></div>
              <div className="stat wide"><span className="label">Next due</span><span className="num sm">{d.selected.next_due_date ? formatDay(d.selected.next_due_date) : 'Nothing due'}</span></div>
              <div className="stat wide"><span className="label">Advance credit</span><span className="num">{formatPaise(d.selected.credit_paise)}</span></div>
            </div>
            {d.selected.status === 'active' ? <Link to="/pay" className="btn block">{d.selected.outstanding_paise > 0 ? `Pay ${formatPaise(d.selected.outstanding_paise)}` : 'Pay'}</Link> : <p className="muted">This stay has ended.</p>}
            <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))', alignItems: 'start' }}>
            <Card title="Where you stay">
              <div className="stack" style={{ gap: 0 }}>
                <div className="list-row"><span className="k">Property</span><span className="v wrap-any">{d.selected.property.name}</span></div>
                {d.selected.property.address ? <div className="list-row"><span className="k">Address</span><span className="v wrap-any">{d.selected.property.address}</span></div> : null}
                <div className="list-row"><span className="k">Unit</span><span className="v wrap-any">{d.selected.unit.label}</span></div>
                <div className="list-row"><span className="k">Moved in</span><span className="v">{formatDay(d.selected.start_date)}</span></div>
                <div className="list-row"><span className="k">Rent due day</span><span className="v">{d.selected.due_day} of each month</span></div>
                <div className="list-row"><span className="k">Deposit</span><span className="v num">{formatPaise(d.selected.deposit.held_paise)} held of {formatPaise(d.selected.deposit.expected_paise)}</span></div>
              </div>
            </Card>
            <Contact owner={d.owner} />
            </div>
          </div>
        )}
      </QueryView>
    </TenantShell>
  );
}
