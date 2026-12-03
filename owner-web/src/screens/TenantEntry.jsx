import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { TENANT_APP_ENTRY } from '../tenantos/config.js';
import AuthLayout from '../components/AuthLayout.jsx';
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
  return (
    <AuthLayout back={isStandalone() ? null : { to: '/', label: 'Back to Tenant OS' }} label="Tenant login">
      <div className="auth-mode-tabs" role="tablist" aria-label="Login portal type">
        <Link role="tab" aria-selected="false" className="auth-mode-tab" to="/login-host">Host Login</Link>
        <span role="tab" aria-selected="true" className="auth-mode-tab on">Tenant Login</span>
      </div>

      <div className="card-title auth-animate-in">
        <h1>Tenant Login</h1>
        <p>Opening the renter app</p>
      </div>

      <div className="stack">
        <a className="btn block" href={TENANT_APP_ENTRY}>
          Open the renter app<Icon name="arrowRight" size={20} />
        </a>
        <p className="muted" style={{ textAlign: 'center', margin: 0 }}>
          If nothing happens, use the button above.
        </p>
      </div>
    </AuthLayout>
  );
}
