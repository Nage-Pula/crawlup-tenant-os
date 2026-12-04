import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { TENANT_APP_ENTRY } from '../tenantos/config.js';
import RoleLoginShell from '../components/RoleLoginShell.jsx';
import Icon from '../components/Icon.jsx';
import { isStandalone } from '../lib/pwa.js';

// /login-tenant: the one same domain address of Tenant Login. nginx answers a full page load of /login-tenant with the renter app, so this
// owner app route is only reached by an in app link or an old cached shell. Reload the same address once so the visible URL stays /login-tenant;
// if that already happened in this tab session (the shell answered again), fall back to the renter app's own address.
const RELOADED_KEY = 'crawlup_login_tenant_reloaded';

export default function TenantEntry() {
  useEffect(() => {
    let again = false;
    try {
      again = Boolean(sessionStorage.getItem(RELOADED_KEY));
      if (again) sessionStorage.removeItem(RELOADED_KEY); else sessionStorage.setItem(RELOADED_KEY, '1');
    } catch { again = true; }
    if (again) window.location.replace(TENANT_APP_ENTRY); else window.location.reload();
  }, []);
  const pills = [
    { tone: 'green', title: 'Instant UPI & Receipt', text: 'Auto-verified payments' },
    { tone: 'blue', title: 'Live Room Sync', text: 'Key status, bills & roommates' },
    { tone: 'gold', title: 'Fast Support', text: 'Track maintenance tickets live' },
  ];
  // Shown for a moment while the page reloads into the renter app: the same emerald split screen, so there is no flash of another look.
  return (
    <RoleLoginShell theme="tenant" back={isStandalone() ? null : { href: '/', label: 'Back to Tenant OS' }} title="Your room, rent & receipts in one place"
      subtitle="Pay rent, see your bills and talk to your host, all from your phone." pills={pills} label="Tenant login">
      <div className="rl-tabs" role="tablist" aria-label="Login portal type">
        <Link role="tab" aria-selected="false" className="rl-tab" to="/login-host">Host Login</Link>
        <span role="tab" aria-selected="true" className="rl-tab on">Tenant Login</span>
      </div>
      <div className="card-title"><h1>Tenant Login</h1><p>Opening the renter app</p></div>
      <div className="stack">
        <a className="btn block" href={TENANT_APP_ENTRY}>Open the renter app<Icon name="arrowRight" size={20} /></a>
        <p className="rl-note">If nothing happens, use the button above.</p>
      </div>
    </RoleLoginShell>
  );
}
