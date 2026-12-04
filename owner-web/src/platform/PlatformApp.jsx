import { lazy, Suspense, useEffect, useState } from 'react';

// recharts lives in its own chunk, so the rest of the platform area does not download it.
const ProductHealth = lazy(() => import('./ProductHealth.jsx'));
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clearPlatformToken, createAccount, getAccount, getPlatformToken, getStats, listAccounts, listAudit, listLeads, listRegistrations, listUsers, platformLogin, platformForgotPassword, deleteAccount, listLogs, previewDelete, resetAuthenticator, setPlatformToken, startSupport, updateAccount, updateUser } from './api.js';
import QRCode from 'qrcode';
import AuthenticatorQr from '../components/AuthenticatorQr.jsx';
import { setToken } from '../api/client.js';
import Button from '../components/Button.jsx';
import Card from '../components/Card.jsx';
import Chip from '../components/Chip.jsx';
import ChipRow from '../components/ChipRow.jsx';
import Badge from '../components/Badge.jsx';
import Field from '../components/Field.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { Dialog } from '../components/Dialog.jsx';
import Icon from '../components/Icon.jsx';
import RoleLoginShell from '../components/RoleLoginShell.jsx';
import ScreenBoundary from '../components/ScreenBoundary.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';
import SettingsPage from './RuntimeSettings.jsx';
import TemplatesPage from './Templates.jsx';
import RecordsDrawer from './RecordsDrawer.jsx';
import './platform.css';

const when = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');

// The same shell pattern as the host app: a left sidebar (a fixed rail from 900px, a slide in drawer on a phone) and a content column with a top bar.
// Logout is in the sidebar footer and in the top bar, so it is one tap on every screen size.
const PLAT_NAV = [
  { to: '/platform', label: 'Accounts', icon: 'building', end: true },
  { to: '/platform/registrations', label: 'Registrations', icon: 'users' },
  { to: '/platform/users', label: 'People', icon: 'user' },
  { to: '/platform/leads', label: 'Leads', icon: 'message' },
  { to: '/platform/product', label: 'Product', icon: 'activity' },
  { to: '/platform/templates', label: 'Message templates', icon: 'message' },
  { to: '/platform/settings', label: 'Settings', icon: 'settings' },
  { to: '/platform/logs', label: 'Logs', icon: 'alert' },
  { to: '/platform/audit', label: 'Audit', icon: 'report' },
];

function Shell({ children, onSignOut }) {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  const current = PLAT_NAV.find((n) => (n.end ? pathname === n.to : pathname.startsWith(n.to))) || (pathname.startsWith('/platform/accounts') ? PLAT_NAV[0] : null);
  return (
    <div className="plat plat-shell">
      <a className="skip-link" href="#plat-main">Skip to content</a>
      <aside className={`plat-side${open ? ' open' : ''}`} id="plat-side" aria-label="Platform">
        <div className="plat-side-brand">
          <span className="plat-logo plat-logo-img" aria-hidden="true"><img src={`${import.meta.env.BASE_URL}crawlup-logo.png`} alt="" /></span>
          <span className="plat-side-brand-text"><strong>CrawlUP</strong><span>Super Admin</span></span>
          <button type="button" className="plat-side-close" aria-label="Close menu" onClick={() => setOpen(false)}><Icon name="x" size={20} /></button>
        </div>
        <nav className="plat-side-nav" aria-label="Platform sections">
          {PLAT_NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className="plat-side-link">
              <Icon name={n.icon} size={20} />
              <span>{n.label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="plat-side-foot">
          <button type="button" className="plat-logout" onClick={onSignOut}><Icon name="logout" size={20} /><span>Logout</span></button>
        </div>
      </aside>
      {open ? <button type="button" className="plat-scrim" aria-label="Close menu" onClick={() => setOpen(false)} /> : null}
      <div className="plat-content">
        <header className="plat-bar">
          <button type="button" className="plat-menu-btn" aria-label="Open menu" aria-expanded={open} aria-controls="plat-side" onClick={() => setOpen(true)}><Icon name="more" size={22} /></button>
          <strong className="plat-bar-title ellipsis">{current ? current.label : 'Platform'}</strong>
          <span className="plat-pill-live">Super Admin</span>
          <button type="button" className="plat-bar-logout" onClick={onSignOut}><Icon name="logout" size={18} /><span>Logout</span></button>
        </header>
        <main id="plat-main" className="plat-main"><ScreenBoundary label="This page" resetKey={pathname}>{children}</ScreenBoundary></main>
      </div>
    </div>
  );
}

// Staff sign in: email and password. Nothing is sent to anyone.
// Forgot password: the email, a code from the same app, and a new password.
function Login({ onSignedIn }) {
  const [mode, setMode] = useState('login'); // login | forgot
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const sixDigits = (e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6));
  const signIn = useMutation({
    mutationFn: () => platformLogin({ email: email.trim(), password }),
    onSuccess: (r) => { setPlatformToken(r.token); onSignedIn(); },
    onError: (e) => setError(e.status === 429 ? 'Too many attempts. Try again later.' : e.status === 401 ? 'Those details are not right. Check the email and the password.' : e.status === 404 ? 'Platform sign in is switched off on this server (PLATFORM_ADMIN_ENABLED).' : e.message),
  });
  const reset = useMutation({
    mutationFn: () => platformForgotPassword({ email: email.trim(), code, new_password: newPassword }),
    onSuccess: () => { setMode('login'); setPassword(''); setNewPassword(''); setCode(''); setError(''); setNotice('Your password was changed. Sign in with the new password.'); },
    onError: (e) => setError(e.status === 429 ? 'Too many attempts. Try again later.' : e.status === 401 ? 'The email or the code is not right, or the code has expired.' : e.message),
  });
  const PILLS = [
    { tone: 'gold', title: 'Revenue & Subscriptions', text: 'Live MRR & plan control' },
    { tone: 'green', title: 'Infrastructure & AI', text: 'OCR, DB & WABA health pulse' },
    { tone: 'violet', title: 'Zero-Trust Governance', text: 'Audited admin actions' },
  ];
  const [showPassword, setShowPassword] = useState(false);
  return (
    <RoleLoginShell theme="platform" logoVariant="full" badge="Founder / CEO Console" title="CrawlUP Executive Command" subtitle="Subscriptions, revenue pulse, WABA & system governance." pills={PILLS} label={mode === 'login' ? 'Platform Console sign in' : 'Forgot password'}>
      {mode === 'login' ? (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); setError(''); setNotice(''); signIn.mutate(); }} noValidate>
          <div className="card-title"><h1>Platform Console</h1><p>Staff only. Email and password.</p></div>
          {notice ? <p className="inline-info" role="status">{notice}</p> : null}
          <Field label="Email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Field label="Password">
            {(p) => (
              <div className="phone-row">
                <input {...p} className="input" type={showPassword ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                <button type="button" className="icon-btn" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword((v) => !v)}><Icon name={showPassword ? 'eyeOff' : 'eye'} /></button>
              </div>
            )}
          </Field>
          {error ? <p className="field-error" role="alert">{error}</p> : null}
          <Button type="submit" block disabled={signIn.isPending || !email || !password}>{signIn.isPending ? 'Signing in' : 'Enter Command Console'}{signIn.isPending ? null : <Icon name="arrowRight" size={20} />}</Button>
          <button type="button" className="link-btn" onClick={() => { setMode('forgot'); setError(''); setNotice(''); setCode(''); }}>Forgot password?</button>
        </form>
      ) : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); setError(''); reset.mutate(); }} noValidate>
          <div className="card-title"><h1>Forgot password</h1><p>Enter your email, the 6 digit code from your authenticator app, and the new password.</p></div>
          <Field label="Email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Field label="Authenticator code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={sixDigits} />
          <Field label="New password" type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
          {error ? <p className="field-error" role="alert">{error}</p> : null}
          <Button type="submit" block disabled={reset.isPending || !email || code.length !== 6 || newPassword.length < 8}>{reset.isPending ? 'Please wait' : 'Set the new password'}</Button>
          <button type="button" className="link-btn" onClick={() => { setMode('login'); setError(''); setCode(''); setNewPassword(''); }}>Back to sign in</button>
        </form>
      )}
    </RoleLoginShell>
  );
}

const PLAN_CLASS = { pro: 'pro', enterprise: 'pro', free: 'starter', trial: 'trial' };
function PlanPill({ plan }) { return <span className={`plat-plan ${PLAN_CLASS[plan] || 'starter'}`}>{plan}</span>; }
function StatusPill({ status }) { return <span className={`plat-plan ${status === 'active' ? 'ok' : 'expired'}`}>{status === 'active' ? 'active' : status}</span>; }

// Real numbers only, from /platform/stats. Revenue is not tracked in the database, so the violet card counts paying (Pro) accounts instead.
function Kpis({ s }) {
  const by = s.accounts.by_plan_status;
  const sum = (f) => by.filter(f).reduce((t, r) => t + r.count, 0);
  const pro = sum((r) => (r.plan === 'pro' || r.plan === 'enterprise') && r.status === 'active');
  const attention = sum((r) => r.status !== 'active') + s.open_support_sessions;
  const cards = [
    { cls: 'blue', icon: '👥', name: 'Owners / subscriptions', value: s.accounts.total, sub: `${s.users} people in total` },
    { cls: 'green', icon: '🏢', name: 'Properties & units', value: `${s.properties} / ${s.units}`, sub: `${s.tenants} tenants, ${s.active_tenancies} active tenancies` },
    { cls: 'violet', icon: '💎', name: 'Paying accounts (Pro+)', value: pro, sub: `${sum((r) => r.plan === 'trial')} on trial` },
    { cls: 'amber', icon: '⚠️', name: 'Needs attention', value: attention, sub: `${sum((r) => r.status !== 'active')} not active, ${s.open_support_sessions} support sessions` },
  ];
  return (
    <div className="plat-kpis">
      {cards.map((c) => (
        <div key={c.name} className={`plat-kpi ${c.cls}`}>
          <span className="plat-kpi-icon" aria-hidden="true">{c.icon}</span>
          <span className="plat-kpi-name">{c.name}</span>
          <span className="plat-kpi-value">{c.value}</span>
          <span className="plat-kpi-sub">{c.sub}</span>
        </div>
      ))}
    </div>
  );
}

const PLANS = [{ k: '', l: 'All plans' }, { k: 'free', l: 'Free' }, { k: 'trial', l: 'Trial' }, { k: 'pro', l: 'Pro' }];
const STATUSES = [{ k: '', l: 'Any status' }, { k: 'active', l: 'Active' }, { k: 'suspended', l: 'Suspended' }];

function InviteDialog({ onClose }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ business_name: '', name: '', phone: '', email: '', city: '', plan: 'trial' });
  const [error, setError] = useState('');
  const [made, setMade] = useState(null);
  const make = useMutation({
    mutationFn: () => createAccount({ ...f, phone: f.phone.trim(), email: f.email.trim() }),
    onSuccess: (r) => { setMade(r); qc.invalidateQueries({ queryKey: ['plat-accounts'] }); qc.invalidateQueries({ queryKey: ['plat-regs'] }); },
    onError: (e) => setError(e.status === 409 ? 'That mobile number already has an owner account.' : e.message),
  });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const ready = f.business_name.trim().length >= 2 && f.name.trim().length >= 2 && f.phone.replace(/\D/g, '').length >= 10 && f.email.includes('@') && f.city.trim().length >= 2;
  return (
    <Dialog title={made ? 'Account opened' : 'Open an account for a host'} onClose={onClose} busy={make.isPending}>
      <div className="stack">
        {made ? (
          <>
            <p className="muted">Show this QR to the host. They scan it in an authenticator app and log in with their mobile number and the 6 digit code. The QR is not stored anywhere, so keep this window open until they have scanned it.</p>
            <AuthenticatorQr uri={made.otpauth_uri} secret={made.secret} />
            <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
              <Link className="btn ghost" to={`/platform/accounts/${made.account_public_id}`} onClick={onClose}>Open account</Link>
              <Button onClick={onClose}>Done</Button>
            </div>
          </>
        ) : (
          <>
            <Field label="Business name" value={f.business_name} maxLength={150} onChange={set('business_name')} />
            <Field label="Host name" value={f.name} maxLength={100} onChange={set('name')} />
            <Field label="Mobile number" inputMode="numeric" value={f.phone} maxLength={14} onChange={set('phone')} />
            <Field label="Email" type="email" value={f.email} maxLength={190} onChange={set('email')} />
            <Field label="City" value={f.city} maxLength={100} onChange={set('city')} />
            <Field label="Plan">{(p) => <select {...p} className="input" value={f.plan} onChange={set('plan')}>{['trial', 'free', 'pro', 'enterprise'].map((x) => <option key={x}>{x}</option>)}</select>}</Field>
            {error ? <p className="field-error" role="alert">{error}</p> : null}
            <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
              <Button disabled={make.isPending || !ready} onClick={() => { setError(''); make.mutate(); }}>{make.isPending ? 'Opening' : 'Open account'}</Button>
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

function Accounts() {
  const [inviting, setInviting] = useState(false);
  const [q, setQ] = useState('');
  const [plan, setPlan] = useState('');
  const [status, setStatus] = useState('');
  const [dq, setDq] = useState('');
  const [deleting, setDeleting] = useState(null);
  const [inspecting, setInspecting] = useState(null);
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  const accounts = useQuery({ queryKey: ['plat-accounts', dq, plan, status], queryFn: () => listAccounts({ q: dq, plan, status, limit: 50 }) });
  const stats = useQuery({ queryKey: ['plat-stats'], queryFn: getStats });
  return (
    <div className="stack plat-stack">
      <div className="row between plat-head">
        <h1 style={{ fontSize: 22 }}>Overview</h1>
        <Button onClick={() => setInviting(true)}>Open account for a host</Button>
      </div>
      {inviting ? <InviteDialog onClose={() => setInviting(false)} /> : null}
      {deleting ? <DeleteDialog account={deleting} onClose={() => setDeleting(null)} /> : null}
      {inspecting ? <RecordsDrawer account={inspecting} onClose={() => setInspecting(null)} /> : null}
      {stats.data ? <Kpis s={stats.data} /> : null}
      {stats.data ? (
        <div className="plat-list plat-quick">
          <Link to="/platform/registrations" className="plat-row"><span className="plat-name">New registrations</span><span className="plat-badges"><Badge tone="paid">{stats.data.registrations_7d} in 7 days</Badge><Badge>{stats.data.registrations_total} total</Badge></span></Link>
          <Link to="/platform/users" className="plat-row"><span className="plat-name">People</span><span className="muted plat-counts">{stats.data.users} people, {stats.data.users_with_authenticator} with an authenticator app</span></Link>
          <Link to="/platform/leads" className="plat-row"><span className="plat-name">Leads</span><span className="muted plat-counts">{stats.data.leads_total} enquiries from the site</span></Link>
        </div>
      ) : null}
      <input className="input" type="search" aria-label="Search accounts by name" placeholder="Search by account name" value={q} onChange={(e) => setQ(e.target.value)} />
      <ChipRow role="group" aria-label="Plan">{PLANS.map((p) => <Chip key={p.l} active={plan === p.k} onClick={() => setPlan(p.k)}>{p.l}</Chip>)}</ChipRow>
      <ChipRow role="group" aria-label="Status">{STATUSES.map((p) => <Chip key={p.l} active={status === p.k} onClick={() => setStatus(p.k)}>{p.l}</Chip>)}</ChipRow>
      {accounts.isPending ? <ScreenSkeleton /> : accounts.isError ? <ErrorState error={accounts.error} onRetry={() => accounts.refetch()} /> : accounts.data.items.length === 0 ? (
        <EmptyState icon="search" title="No accounts" text="No account matches." />
      ) : (
        <div className="plat-table-wrap">
          <table className="plat-table">
            <thead><tr><th>Account</th><th>Plan</th><th>Status</th><th className="num">Properties</th><th className="num">Units</th><th className="num">Tenants</th><th className="num">Users</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {accounts.data.items.map((a) => (
                <tr key={a.public_id}>
                  <td className="plat-cell-name"><Link to={`/platform/accounts/${a.public_id}`} className="wrap-any">{a.name}</Link></td>
                  <td><PlanPill plan={a.plan} /></td>
                  <td><StatusPill status={a.status} /></td>
                  <td className="num">{a.counts.properties}</td><td className="num">{a.counts.units}</td><td className="num">{a.counts.tenants}</td><td className="num">{a.counts.users}</td>
                  <td className="plat-actions">
                    <Link className="btn ghost plat-mini" to={`/platform/accounts/${a.public_id}`}>Open</Link>
                    <button type="button" className="btn ghost plat-mini" onClick={() => setInspecting(a)}>Inspect &amp; Manage Records</button>
                    <button type="button" className="plat-mini plat-danger" onClick={() => setDeleting(a)}>Delete Account &amp; All Data</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function AuditList({ items }) {
  if (!items.length) return <p className="muted">Nothing yet.</p>;
  return (
    <ul className="plat-audit">
      {items.map((r) => (
        <li key={r.public_id}>
          <div className="row between"><strong className="wrap-any">{r.action}</strong><span className="muted plat-when">{when(r.created_at)}</span></div>
          <span className="muted wrap-any">{[r.admin && r.admin.name, r.account && r.account.name, r.reason].filter(Boolean).join(' | ')}</span>
          {r.meta && r.meta.route ? <span className="muted wrap-any">{r.meta.method} {r.meta.route} {r.meta.status}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function SupportDialog({ account, onClose }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const start = useMutation({
    mutationFn: () => startSupport(account.public_id, reason.trim()),
    onSuccess: (r) => { setToken(r.token); window.location.assign(`${import.meta.env.BASE_URL}home`); },
    onError: (e) => setError(e.message),
  });
  return (
    <Dialog title="View as support" onClose={onClose} busy={start.isPending}>
      <div className="stack">
        <p className="muted">You will see {account.name} exactly as the owner does, read only, for 30 minutes. The owner can see in their Activity that support looked. Nothing can be changed.</p>
        <Field label="Reason" hint="A ticket id or the owner login is best, but any note of 5 to 200 characters is fine." placeholder="For example: ticket 4471" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
        {error ? <p className="field-error" role="alert">{error}</p> : null}
        <div className="row" style={{ flexWrap: 'wrap', gap: 10 }}>
          <Button disabled={start.isPending || reason.trim().length < 5} onClick={() => { setError(''); start.mutate(); }}>{start.isPending ? 'Opening' : 'Open read only view'}</Button>
          <Button variant="ghost" onClick={onClose} disabled={start.isPending}>Cancel</Button>
        </div>
      </div>
    </Dialog>
  );
}

// Two steps. 1: exactly what will be wiped (counts from the server) and a reason. 2: type the phrase. Nothing is deleted before step 2.
function DeleteDialog({ account, onClose }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const phrase = `DELETE ${account.name}`;
  const [step, setStep] = useState(1);
  const [confirm, setConfirm] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const pv = useQuery({ queryKey: ['plat-delete-preview', account.public_id], queryFn: () => previewDelete(account.public_id) });
  const del = useMutation({
    mutationFn: () => deleteAccount(account.public_id, { confirm, reason: reason.trim() }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['plat-accounts'] }); qc.invalidateQueries({ queryKey: ['plat-stats'] }); onClose(); navigate('/platform', { replace: true }); },
    onError: (e) => setError(e.message),
  });
  const c = pv.data ? pv.data.counts : null;
  const rows = c ? [['People', c.users], ['Properties', c.properties], ['Units', c.units], ['Tenants', c.tenants], ['Rent charges', c.rent_charges], ['Payments', c.payments], ['Utility bills', c.utility_bills], ['Requests', c.requests]] : [];
  return (
    <Dialog title={`Delete account & all data (step ${step} of 2)`} onClose={onClose} busy={del.isPending}>
      <div className="stack">
        <div className="notice amber"><strong>This permanently deletes {account.name} and everything in it, including stored files. It cannot be undone.</strong></div>
        {pv.isPending ? <p className="muted" aria-busy="true">Counting what will be removed</p> : pv.isError ? <p className="field-error" role="alert">{pv.error.message}</p> : (
          <>
            <dl className="plat-wipe">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
            <p className="muted"><strong>{pv.data.records}</strong> records in total will be wiped.</p>
          </>
        )}
        {step === 1 ? (
          <>
            <Field label="Reason" hint="Goes in the platform audit. 5 to 200 characters." maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
            <div className="row" style={{ flexWrap: 'wrap', gap: 10 }}>
              <Button disabled={!pv.data || reason.trim().length < 5} onClick={() => setStep(2)}>Continue</Button>
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
            </div>
          </>
        ) : (
          <>
            <Field label={`Type exactly: ${phrase}`} autoComplete="off" autoCapitalize="off" spellCheck={false} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            {error ? <p className="field-error" role="alert">{error}</p> : null}
            <div className="row" style={{ flexWrap: 'wrap', gap: 10 }}>
              <Button disabled={del.isPending || confirm !== phrase} onClick={() => { setError(''); del.mutate(); }}>{del.isPending ? 'Deleting' : 'Delete everything'}</Button>
              <Button variant="ghost" onClick={() => setStep(1)} disabled={del.isPending}>Back</Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

const LEVELS = [['', 'All levels'], ['info', 'Info'], ['warn', 'Warn'], ['error', 'Error'], ['critical', 'Critical']];
const SOURCES = [['', 'All sources'], ['api', 'API'], ['auth', 'Auth'], ['whatsapp', 'WhatsApp'], ['ocr', 'OCR'], ['import', 'Import'], ['billing', 'Billing'], ['system', 'System'], ['platform', 'Platform']];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_FILTERS = { owner_account_id: '', tenant_id: '', user_id: '', property_id: '', level: '', source: '', search: '', from: '', to: '' };

// Every in app log line of every subscription, filterable like Datadog: by subscription, tenant, host or user, property, level, source, text and
// an IST time range. Read only. People are shown masked. Times are IST.
function LogsPage() {
  const [draft, setDraft] = useState(EMPTY_FILTERS);
  const [applied, setApplied] = useState(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);
  const bad = ['owner_account_id', 'tenant_id', 'user_id', 'property_id'].filter((k) => draft[k] && !UUID.test(draft[k].trim()));
  const q = useQuery({ queryKey: ['plat-logs', applied, page], queryFn: () => listLogs({ ...Object.fromEntries(Object.entries(applied).map(([k, v]) => [k, v.trim ? v.trim() : v])), page, limit: 50 }), placeholderData: (prev) => prev });
  const set = (k) => (e) => setDraft({ ...draft, [k]: e.target.value });
  const apply = (e) => { e.preventDefault(); if (bad.length) return; setPage(1); setApplied(draft); };
  const totalPages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.limit)) : 1;
  return (
    <div className="stack plat-stack">
      <h1 style={{ fontSize: 22 }}>Logs</h1>
      <p className="muted">All subscriptions. Times are IST. People are masked. Read only.</p>
      <form className="card stack" onSubmit={apply} noValidate>
        <div className="plat-cols">
          <Field label="Subscription id" placeholder="owner account id" error={bad.includes('owner_account_id') ? 'Not a valid id' : ''} value={draft.owner_account_id} onChange={set('owner_account_id')} />
          <Field label="Tenant id" error={bad.includes('tenant_id') ? 'Not a valid id' : ''} value={draft.tenant_id} onChange={set('tenant_id')} />
          <Field label="Host or user id" error={bad.includes('user_id') ? 'Not a valid id' : ''} value={draft.user_id} onChange={set('user_id')} />
          <Field label="Property id" error={bad.includes('property_id') ? 'Not a valid id' : ''} value={draft.property_id} onChange={set('property_id')} />
        </div>
        <div className="plat-cols">
          <Field label="Level">{(p) => <select {...p} className="input" value={draft.level} onChange={set('level')}>{LEVELS.map(([k, l]) => <option key={l} value={k}>{l}</option>)}</select>}</Field>
          <Field label="Source">{(p) => <select {...p} className="input" value={draft.source} onChange={set('source')}>{SOURCES.map(([k, l]) => <option key={l} value={k}>{l}</option>)}</select>}</Field>
          <Field label="Search text" placeholder="message, code, route or request id" maxLength={100} value={draft.search} onChange={set('search')} />
        </div>
        <div className="plat-cols">
          <Field label="From (IST)" type="datetime-local" value={draft.from} onChange={set('from')} />
          <Field label="To (IST)" type="datetime-local" value={draft.to} onChange={set('to')} />
        </div>
        <div className="row" style={{ flexWrap: 'wrap', gap: 10 }}>
          <Button type="submit" disabled={bad.length > 0}>Apply filters</Button>
          <Button type="button" variant="ghost" onClick={() => { setDraft(EMPTY_FILTERS); setApplied(EMPTY_FILTERS); setPage(1); }}>Clear</Button>
        </div>
      </form>
      {q.isPending ? <ScreenSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
        <>
          <p className="muted" role="status">{q.data.total} {q.data.total === 1 ? 'line' : 'lines'}. Info {q.data.counts.info}, warn {q.data.counts.warn}, error {q.data.counts.error}, critical {q.data.counts.critical}.</p>
          {q.data.items.length === 0 ? <EmptyState title="No log lines" text="Nothing matches these filters." /> : (
            <ul className="plat-logs">
              {q.data.items.map((l) => (
                <li key={l.id} className={`plat-log lvl-${l.level}`}>
                  <button type="button" className="plat-log-head" aria-expanded={open === l.id} onClick={() => setOpen(open === l.id ? null : l.id)}>
                    <span className="muted">{when(l.created_at)}</span>
                    <Badge>{l.level}</Badge>
                    <span className="muted">{l.source}</span>
                    <strong className="wrap-any">{l.event_code}</strong>
                    {l.status_code ? <span className="muted">{l.http_method} {l.status_code}</span> : null}
                  </button>
                  <p className="wrap-any" style={{ margin: '4px 0 0' }}>{l.message}</p>
                  <p className="muted wrap-any" style={{ margin: '2px 0 0', fontSize: 14 }}>
                    {[l.subscription ? `subscription ${l.subscription.name}` : 'no subscription', l.property ? `property ${l.property.name}` : null, l.tenant ? `tenant ${l.tenant.name_masked}` : null, l.user ? `${l.user.role} ${l.user.name_masked}` : null].filter(Boolean).join(' · ')}
                  </p>
                  {open === l.id ? (
                    <dl className="plat-log-more">
                      <dt>Route</dt><dd className="wrap-any">{l.route_path || 'none'}</dd>
                      <dt>Duration</dt><dd>{l.duration_ms === null ? 'none' : `${l.duration_ms} ms`}</dd>
                      <dt>Request id</dt><dd className="wrap-any">{l.request_id || 'none'}</dd>
                      <dt>Subscription id</dt><dd className="wrap-any">{l.subscription ? l.subscription.public_id : 'none'}</dd>
                      <dt>Details</dt><dd className="wrap-any">{l.metadata ? JSON.stringify(l.metadata) : 'none'}</dd>
                    </dl>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <div className="row between" style={{ flexWrap: 'wrap', gap: 10 }}>
            <Button variant="ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>Newer</Button>
            <span className="muted">Page {page} of {totalPages}</span>
            <Button variant="ghost" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>Older</Button>
          </div>
        </>
      )}
    </div>
  );
}

function AccountDetail() {
  const { id } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['plat-account', id], queryFn: () => getAccount(id) });
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [dlg, setDlg] = useState(false);
  const [delDlg, setDelDlg] = useState(false);
  const [inspect, setInspect] = useState(false);
  useEffect(() => {
    if (!q.data) return;
    const a = q.data.account;
    setForm({ name: a.name, plan: a.plan, status: a.status, limits: { ...a.limits }, flags: { ...a.feature_flags }, extend: '' });
  }, [q.data]);
  const save = useMutation({
    mutationFn: () => {
      const a = q.data.account;
      const limits = {};
      for (const k of q.data.options.limits) { const v = form.limits[k]; limits[k] = v === undefined || v === '' ? null : Number(v); }
      return updateAccount(id, { ...(form.name.trim() !== a.name ? { name: form.name.trim() } : {}), plan: form.plan, status: form.status, limits, feature_flags: form.flags, ...(form.extend ? { trial_extend_days: Number(form.extend) } : {}) });
    },
    onSuccess: () => { setSaved(true); setError(''); qc.invalidateQueries({ queryKey: ['plat-account', id] }); qc.invalidateQueries({ queryKey: ['plat-accounts'] }); },
    onError: (e) => { setSaved(false); setError(e.message); },
  });
  if (q.isPending || !form) return <ScreenSkeleton />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const { account, users, registration, properties, recent_audit: recent, options } = q.data;
  return (
    <div className="stack plat-stack">
      <Link to="/platform" className="btn ghost plat-back">Back to accounts</Link>
      <div className="row between plat-head">
        <h1 style={{ fontSize: 22 }} className="wrap-any">{account.name}</h1>
        <div className="row" style={{ flexWrap: 'wrap', gap: 10 }}>
          <Button variant="ghost" onClick={() => setInspect(true)}>Inspect &amp; Manage Records</Button>
          <Button onClick={() => setDlg(true)} disabled={account.status !== 'active'}>View as support</Button>
        </div>
      </div>
      <p className="muted">{account.counts.properties} properties, {account.counts.units} units, {account.counts.tenants} tenants, {account.counts.active_tenancies} active tenancies. Created {when(account.created_at)}.</p>
      <div className="plat-cols">
        <Card title="Plan, status and limits">
          <div className="stack">
            <Field label="Business name" maxLength={150} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <Field label="Plan">{(p) => <select {...p} className="input" value={form.plan} onChange={(e) => setForm({ ...form, plan: e.target.value })}>{options.plans.map((x) => <option key={x}>{x}</option>)}</select>}</Field>
            <Field label="Status">{(p) => <select {...p} className="input" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>{options.statuses.map((x) => <option key={x}>{x}</option>)}</select>}</Field>
            <Field label="Extend trial by days" hint={account.trial_ends_at ? `Trial ends ${when(account.trial_ends_at)}.` : 'No trial end date yet.'} inputMode="numeric" maxLength={3} placeholder="0" value={form.extend} onChange={(e) => setForm({ ...form, extend: e.target.value.replace(/\D/g, '') })} />
            {options.limits.map((k) => (
              <Field key={k} label={k.replace(/_/g, ' ')} inputMode="numeric" placeholder="No limit" value={form.limits[k] ?? ''} onChange={(e) => setForm({ ...form, limits: { ...form.limits, [k]: e.target.value.replace(/\D/g, '') } })} />
            ))}
            <span className="label">Feature flags</span>
            {options.feature_flags.map((k) => (
              <label className="imp-check" key={k}>
                <input type="checkbox" checked={form.flags[k] !== false} onChange={(e) => setForm({ ...form, flags: { ...form.flags, [k]: e.target.checked } })} />
                <span>{k.replace(/_/g, ' ')}</span>
              </label>
            ))}
            {form.status === 'suspended' && account.status === 'active' ? <div className="notice amber"><strong>Suspending signs everyone out of this account.</strong></div> : null}
            {error ? <p className="field-error" role="alert">{error}</p> : null}
            {saved ? <p className="muted" role="status">Saved and logged.</p> : null}
            <Button disabled={save.isPending} onClick={() => { setSaved(false); save.mutate(); }}>{save.isPending ? 'Saving' : 'Save changes'}</Button>
          </div>
        </Card>
        <div className="stack">
          {registration ? (
            <Card title="Registration form">
              <ul className="plat-audit">
                <li><strong>Contact</strong><span className="muted wrap-any">{registration.contact_name}</span></li>
                <li><strong>Business</strong><span className="muted wrap-any">{registration.business_name}</span></li>
                <li><strong>Email</strong><span className="muted wrap-any">{registration.email}</span></li>
                <li><strong>City</strong><span className="muted wrap-any">{registration.city}</span></li>
                <li><strong>Properties planned</strong><span className="muted">{registration.expected_properties}</span></li>
                <li><strong>Registered</strong><span className="muted">{when(registration.created_at)}</span></li>
              </ul>
            </Card>
          ) : null}
          <Card title={`Properties (${properties.length})`}>
            {properties.length === 0 ? <p className="muted">No property added yet.</p> : <ul className="plat-audit">{properties.map((p) => <li key={p.public_id}><strong className="wrap-any">{p.name}</strong><span className="muted">{[p.type, p.city, p.status].filter(Boolean).join(', ')}</span></li>)}</ul>}
          </Card>
          <Card title="People">
            <ul className="plat-audit">{users.map((u) => <li key={u.public_id}><strong className="wrap-any">{u.name}</strong><span className="muted">{[u.role, u.status, u.phone_masked, u.authenticator_confirmed ? 'authenticator on' : 'no authenticator', u.signup_pending ? 'sign up not finished' : null].filter(Boolean).join(', ')}</span></li>)}</ul>
          </Card>
        </div>
      </div>
      <Card title="Recent platform audit"><AuditList items={recent} /></Card>
      <Card title="Delete this subscription">
        <div className="stack">
          <p className="muted">Removes this account and everything in it: people, properties, tenants, rent, payments, bills, imports, requests, logs and every stored file. Only this account. This cannot be undone.</p>
          <Button variant="ghost" onClick={() => setDelDlg(true)}>Delete this subscription</Button>
        </div>
      </Card>
      {dlg ? <SupportDialog account={account} onClose={() => setDlg(false)} /> : null}
      {inspect ? <RecordsDrawer account={account} onClose={() => setInspect(false)} /> : null}
      {delDlg ? <DeleteDialog account={account} onClose={() => setDelDlg(false)} /> : null}
    </div>
  );
}

const LEAD_SERVICES = [['', 'All'], ['rental_saas', 'Tenant OS'], ['custom', 'Custom software'], ['ecommerce', 'Ecommerce'], ['other', 'Other']];
const serviceLabel = (k) => (LEAD_SERVICES.find(([v]) => v === k) || [k, k])[1];
// What the visitor typed, made ready for tel:, wa.me and mailto: links. A bare 10 digit Indian number gets +91.
const dialNumber = (p) => { const d = String(p || '').replace(/[^\d+]/g, ''); return d.startsWith('+') ? d : d.length === 10 ? `+91${d}` : d.length === 12 && d.startsWith('91') ? `+${d}` : d; };

function LeadCard({ lead }) {
  const dial = lead.phone ? dialNumber(lead.phone) : '';
  const subject = encodeURIComponent('Your CrawlUP enquiry');
  const body = encodeURIComponent(`Hi ${lead.name},\n\nThank you for writing to CrawlUP about ${serviceLabel(lead.service)}.\n`);
  return (
    <li className="plat-lead">
      <div className="row between plat-lead-top">
        <strong className="wrap-any">{lead.name}</strong>
        <span className="muted plat-when">{when(lead.created_at)}</span>
      </div>
      <div className="plat-badges"><Badge>{serviceLabel(lead.service)}</Badge></div>
      <p className="plat-lead-msg wrap-any">{lead.message}</p>
      <p className="muted wrap-any">{lead.email}{lead.phone ? ` | ${lead.phone}` : ''}</p>
      <div className="plat-lead-actions">
        {lead.phone ? <a className="btn" href={`tel:${dial}`}>Call</a> : null}
        {lead.phone ? <a className="btn ghost" href={`https://wa.me/${dial.replace(/\D/g, '')}`} target="_blank" rel="noopener noreferrer">WhatsApp</a> : null}
        <a className="btn ghost" href={`mailto:${lead.email}?subject=${subject}&body=${body}`}>Email</a>
      </div>
    </li>
  );
}

function LeadsPage() {
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  const [service, setService] = useState('');
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  const leads = useQuery({ queryKey: ['plat-leads', dq, service], queryFn: () => listLeads({ q: dq, service, limit: 100 }) });
  return (
    <div className="stack plat-stack">
      <h1 style={{ fontSize: 22 }}>Leads</h1>
      {leads.data ? <p className="muted">{leads.data.total} enquiries from the company site and the Tenant OS page, newest first.</p> : null}
      <input className="input" type="search" aria-label="Search leads" placeholder="Search name, email, phone or message" value={q} onChange={(e) => setQ(e.target.value)} />
      <ChipRow role="group" aria-label="Service">{LEAD_SERVICES.map(([k, l]) => <Chip key={l} active={service === k} onClick={() => setService(k)}>{l}</Chip>)}</ChipRow>
      {leads.isPending ? <ScreenSkeleton /> : leads.isError ? <ErrorState error={leads.error} onRetry={() => leads.refetch()} /> : leads.data.items.length === 0 ? (
        <EmptyState icon="search" title="No leads" text="No enquiry matches yet." />
      ) : (
        <ul className="plat-leads">{leads.data.items.map((l) => <LeadCard key={l.public_id} lead={l} />)}</ul>
      )}
    </div>
  );
}

function ResetDialog({ person, onClose }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [qr, setQr] = useState('');
  const [secret, setSecret] = useState('');
  const reset = useMutation({
    mutationFn: () => resetAuthenticator(person.public_id, reason.trim()),
    onSuccess: async (r) => { setSecret(r.secret); setQr(await QRCode.toDataURL(r.otpauth_uri, { width: 220, margin: 1 })); },
    onError: (e) => setError(e.message),
  });
  return (
    <Dialog title="Reset authenticator app" onClose={onClose} busy={reset.isPending}>
      <div className="stack">
        {!qr ? (
          <>
            <p className="muted">{person.name} will no longer be able to use the old app. You get a new QR code to show them. It works for 24 hours, and their first right code switches it on. This is logged.</p>
            <Field label="Reason" hint="5 to 200 characters, for example: lost phone, ticket 4471." value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
            {error ? <p className="field-error" role="alert">{error}</p> : null}
            <div className="row" style={{ flexWrap: 'wrap', gap: 10 }}>
              <Button disabled={reset.isPending || reason.trim().length < 5} onClick={() => { setError(''); reset.mutate(); }}>{reset.isPending ? 'Resetting' : 'Make a new QR code'}</Button>
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
            </div>
          </>
        ) : (
          <>
            <p className="muted">Ask {person.name} to scan this in their authenticator app, then log in with the 6 digit code. Do not send this picture in chat. Closing this window removes it.</p>
            <div style={{ display: 'grid', placeItems: 'center' }}><img src={qr} width={220} height={220} alt="New authenticator QR code" style={{ background: '#fff', borderRadius: 12, padding: 6 }} /></div>
            <code className="wrap-any" style={{ textAlign: 'center' }}>{secret}</code>
            <Button onClick={onClose}>Done</Button>
          </>
        )}
      </div>
    </Dialog>
  );
}

function UsersPage() {
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  const [role, setRole] = useState('');
  const [status, setStatus] = useState('');
  const [target, setTarget] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  const users = useQuery({ queryKey: ['plat-users', dq, role, status], queryFn: () => listUsers({ q: dq, role, status, limit: 100 }) });
  const toggle = useMutation({
    mutationFn: (u) => updateUser(u.public_id, { status: u.status === 'active' ? 'inactive' : 'active' }),
    onSuccess: () => { setError(''); qc.invalidateQueries({ queryKey: ['plat-users'] }); },
    onError: (e) => setError(e.message),
  });
  const ROLES = [['', 'Everyone'], ['owner', 'Hosts'], ['staff', 'Staff'], ['tenant', 'Tenants']];
  return (
    <div className="stack plat-stack">
      <h1 style={{ fontSize: 22 }}>People</h1>
      <p className="muted">Every host, staff member and tenant across all accounts. Switch someone off to sign them out, or reset a lost authenticator app.</p>
      <input className="input" type="search" aria-label="Search people" placeholder="Search name, phone or account" value={q} onChange={(e) => setQ(e.target.value)} />
      <ChipRow role="group" aria-label="Role">{ROLES.map(([k, l]) => <Chip key={l} active={role === k} onClick={() => setRole(k)}>{l}</Chip>)}</ChipRow>
      <ChipRow role="group" aria-label="Status">{[['', 'Any status'], ['active', 'Active'], ['inactive', 'Off']].map(([k, l]) => <Chip key={l} active={status === k} onClick={() => setStatus(k)}>{l}</Chip>)}</ChipRow>
      {error ? <p className="field-error" role="alert">{error}</p> : null}
      {users.isPending ? <ScreenSkeleton /> : users.isError ? <ErrorState error={users.error} onRetry={() => users.refetch()} /> : users.data.items.length === 0 ? (
        <EmptyState icon="search" title="No people" text="Nobody matches." />
      ) : (
        <ul className="plat-leads">
          {users.data.items.map((u) => (
            <li key={u.public_id} className="plat-lead">
              <div className="row between plat-lead-top"><strong className="wrap-any">{u.name}</strong><span className="muted plat-when">{when(u.created_at)}</span></div>
              <div className="plat-badges"><Badge>{u.role}</Badge><Badge tone={u.status === 'active' ? 'paid' : 'overdue'}>{u.status === 'active' ? 'active' : 'off'}</Badge><Badge>{u.authenticator_confirmed ? 'authenticator on' : 'no authenticator'}</Badge></div>
              <p className="muted wrap-any">{u.phone_masked} | <Link to={`/platform/accounts/${u.account.public_id}`}>{u.account.name}</Link></p>
              <div className="plat-lead-actions">
                <Button variant="ghost" disabled={toggle.isPending} onClick={() => toggle.mutate(u)}>{u.status === 'active' ? 'Switch off' : 'Switch on'}</Button>
                <Button variant="ghost" onClick={() => setTarget(u)}>Reset authenticator</Button>
                {u.role === 'owner' ? <button type="button" className="plat-mini plat-danger" onClick={() => setDeleting(u.account)}>Delete Account &amp; All Data</button> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {deleting ? <DeleteDialog account={deleting} onClose={() => { setDeleting(null); qc.invalidateQueries({ queryKey: ['plat-users'] }); }} /> : null}
      {target ? <ResetDialog person={target} onClose={() => { setTarget(null); qc.invalidateQueries({ queryKey: ['plat-users'] }); }} /> : null}
    </div>
  );
}

function RegistrationsPage() {
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  const [status, setStatus] = useState('');
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  const regs = useQuery({ queryKey: ['plat-regs', dq, status], queryFn: () => listRegistrations({ q: dq, status, limit: 100 }) });
  return (
    <div className="stack plat-stack">
      <h1 style={{ fontSize: 22 }}>Registrations</h1>
      {regs.data ? <p className="muted">{regs.data.total} hosts have registered, newest first. Pending means they filled the form but never finished the authenticator step.</p> : null}
      <input className="input" type="search" aria-label="Search registrations" placeholder="Search name, business, email, city or phone" value={q} onChange={(e) => setQ(e.target.value)} />
      <ChipRow role="group" aria-label="Status">{[['', 'All'], ['active', 'Active'], ['pending', 'Pending'], ['suspended', 'Suspended']].map(([k, l]) => <Chip key={l} active={status === k} onClick={() => setStatus(k)}>{l}</Chip>)}</ChipRow>
      {regs.isPending ? <ScreenSkeleton /> : regs.isError ? <ErrorState error={regs.error} onRetry={() => regs.refetch()} /> : regs.data.items.length === 0 ? (
        <EmptyState icon="search" title="No registrations" text="No registration matches yet." />
      ) : (
        <ul className="plat-leads">
          {regs.data.items.map((r) => {
            const dial = dialNumber(r.phone);
            return (
              <li key={r.public_id} className="plat-lead">
                <div className="row between plat-lead-top"><strong className="wrap-any">{r.business_name}</strong><span className="muted plat-when">{when(r.created_at)}</span></div>
                <div className="plat-badges">
                  <Badge tone={r.account.status === 'active' ? 'paid' : 'overdue'}>{r.account.status}</Badge>
                  <Badge>{r.account.plan}</Badge>
                  <Badge>{r.authenticator_confirmed ? 'app set up' : 'pending'}</Badge>
                </div>
                <p className="wrap-any">{r.contact_name} | {r.city} | {r.expected_properties} {r.expected_properties === 1 ? 'property' : 'properties'}</p>
                <p className="muted wrap-any">{r.email} | {r.phone}</p>
                <div className="plat-lead-actions">
                  <a className="btn" href={`tel:${dial}`}>Call</a>
                  <a className="btn ghost" href={`https://wa.me/${dial.replace(/\D/g, '')}`} target="_blank" rel="noopener noreferrer">WhatsApp</a>
                  <a className="btn ghost" href={`mailto:${r.email}`}>Email</a>
                  <Link className="btn ghost" to={`/platform/accounts/${r.account.public_id}`}>Open account</Link>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function AuditPage() {
  const [action, setAction] = useState('');
  const q = useQuery({ queryKey: ['plat-audit', action], queryFn: () => listAudit({ action, limit: 100 }) });
  const ACTIONS = [['', 'All'], ['admin.login', 'Logins'], ['account.created', 'Accounts opened'], ['account.updated', 'Changes'], ['account.deleted', 'Subscriptions deleted'], ['platform.user_cascade_deleted', 'Owners deleted'], ['user.updated', 'People changes'], ['user.authenticator_reset', 'Authenticator resets'], ['impersonation.started', 'Support started'], ['impersonation.ended', 'Support ended']];
  return (
    <div className="stack plat-stack">
      <h1 style={{ fontSize: 22 }}>Audit</h1>
      <ChipRow role="group" aria-label="Action">{ACTIONS.map(([k, l]) => <Chip key={l} active={action === k} onClick={() => setAction(k)}>{l}</Chip>)}</ChipRow>
      {q.isPending ? <ScreenSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : <Card><AuditList items={q.data.items} /></Card>}
    </div>
  );
}

export default function PlatformApp() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [signedIn, setSignedIn] = useState(() => Boolean(getPlatformToken()));
  useEffect(() => {
    const out = () => setSignedIn(false);
    window.addEventListener('crawlup:platform-signed-out', out);
    return () => window.removeEventListener('crawlup:platform-signed-out', out);
  }, []);
  const signOut = () => { clearPlatformToken(); qc.clear(); setSignedIn(false); navigate('/platform'); };
  if (!signedIn) return <Login onSignedIn={() => setSignedIn(true)} />;
  return (
    <Shell onSignOut={signOut}>
      <Routes>
        <Route index element={<Accounts />} />
        <Route path="accounts/:id" element={<AccountDetail />} />
        <Route path="registrations" element={<RegistrationsPage />} />
        <Route path="users" element={<UsersPage />} />
        <Route path="leads" element={<LeadsPage />} />
        <Route path="product" element={<Suspense fallback={<div className="card" aria-busy="true" />}><ProductHealth /></Suspense>} />
        <Route path="templates" element={<TemplatesPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="logs" element={<LogsPage />} />
        <Route path="audit" element={<AuditPage />} />
        <Route path="*" element={<Navigate to="/platform" replace />} />
      </Routes>
    </Shell>
  );
}
