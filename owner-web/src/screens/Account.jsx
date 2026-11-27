import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { confirmAuthenticator, fetchMe, fetchSecurity, regenerateBackupCodes, revokeTrustedDevices, setPassword, setTwoFactorMethod, setupAuthenticator } from '../api/auth.js';
import BackupCodesModal from '../components/BackupCodesModal.jsx';
import AuthenticatorQr from '../components/AuthenticatorQr.jsx';
import { getAccount, updateAccount } from '../api/account.js';
import { useAuth } from '../state/AuthContext.jsx';
import { useInstall } from '../lib/install.js';
import { isIos, isStandalone } from '../lib/pwa.js';
import { APP_VERSION, SUPPORT_EMAIL } from '../lib/appInfo.js';
import { VPA_MAX, VPA_PATTERN } from '../lib/propertyConfig.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import Switch from '../components/Switch.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const ROLE_LABEL = { owner: 'Owner', staff: 'Staff' };

function Profile({ me, accountName }) {
  return (
    <Card title="Your profile">
      <dl className="kv">
        <div><dt>Name</dt><dd className="wrap-any">{me.name}</dd></div>
        <div><dt>Mobile number</dt><dd className="num">{me.phone}</dd></div>
        <div><dt>Role</dt><dd>{ROLE_LABEL[me.role] || me.role}</dd></div>
        <div><dt>Account</dt><dd className="wrap-any">{accountName}</dd></div>
      </dl>
      <p className="muted" style={{ fontSize: 14, marginTop: 8 }}>To change your name or number, write to support.</p>
    </Card>
  );
}

// Owner only. Properties may use their own UPI id (Property settings): this one is for every property that has none.
function UpiCard() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['account'], queryFn: getAccount });
  const [vpa, setVpa] = useState(null);
  const [payee, setPayee] = useState(null);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [saved, setSaved] = useState(false);
  const mutation = useMutation({
    mutationFn: (body) => updateAccount(body),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['account'] }); setSaved(true); },
    onError: (err) => setFormError(err.message),
  });

  if (query.isPending) return <Card title="Where rent is paid"><p className="muted">Loading.</p></Card>;
  if (query.isError) return <Card title="Where rent is paid"><p className="muted">Could not load your UPI details. Reload the page to try again.</p></Card>;

  const account = query.data.account;
  const vpaValue = vpa === null ? account.default_upi_vpa || '' : vpa;
  const payeeValue = payee === null ? account.payee_name || '' : payee;

  function submit(e) {
    e.preventDefault();
    const found = {};
    const v = vpaValue.trim();
    if (v && (v.length > VPA_MAX || !VPA_PATTERN.test(v))) found.vpa = 'Use the form name@bank, up to 100 characters.';
    if (payeeValue.trim().length > 100) found.payee = 'Use at most 100 characters.';
    setErrors(found);
    setFormError('');
    setSaved(false);
    if (Object.keys(found).length > 0) return;
    mutation.mutate({ default_upi_vpa: v || null, payee_name: payeeValue.trim() || null });
  }

  return (
    <Card title="Where rent is paid">
      <form className="stack" onSubmit={submit} noValidate>
        <p className="muted">Tenants pay this UPI id unless a property has its own (set in Property settings).</p>
        {formError ? <div className="inline-error" role="alert">{formError}</div> : null}
        <Field label="Default UPI id" error={errors.vpa} value={vpaValue} autoComplete="off" placeholder="name@bank" onChange={(e) => { setSaved(false); setVpa(e.target.value); }} />
        <Field label="Name shown to the tenant" error={errors.payee} hint="The name on the UPI id, so the tenant can check it before paying." value={payeeValue} maxLength={100} autoComplete="off" onChange={(e) => { setSaved(false); setPayee(e.target.value); }} />
        <Button type="submit" disabled={mutation.isPending}>{mutation.isPending ? 'Saving' : 'Save UPI details'}</Button>
        {saved ? <p className="saved-note" role="status">Saved. New pay links and reminders use this.</p> : null}
      </form>
    </Card>
  );
}

function PasswordCard({ hasPassword, done, setDone }) {
  const queryClient = useQueryClient();
  const { replaceToken } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [show, setShow] = useState(false);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const mutation = useMutation({
    mutationFn: () => setPassword({ password: next, currentPassword: hasPassword ? current : undefined }),
    onSuccess: async (res) => {
      replaceToken(res.token);
      setCurrent(''); setNext(''); setRepeat('');
      setDone(hasPassword ? 'Password changed. You were signed out of your other devices.' : 'Password saved. You can now sign in with your number and this password.');
      await queryClient.invalidateQueries({ queryKey: ['me'] });
    },
    onError: (err) => setFormError(err.message),
  });

  function submit(e) {
    e.preventDefault();
    const found = {};
    if (hasPassword && !current) found.current = 'Enter your current password.';
    if (next.length < 8) found.next = 'Use at least 8 characters.';
    else if (new TextEncoder().encode(next).length > 72) found.next = 'That is too long. Use 72 bytes or fewer.';
    if (repeat !== next) found.repeat = 'The two entries differ.';
    setErrors(found);
    setFormError('');
    setDone('');
    if (Object.keys(found).length > 0) return;
    mutation.mutate();
  }

  const type = show ? 'text' : 'password';
  return (
    <Card title={hasPassword ? 'Change password' : 'Set a password'}>
      <form className="stack" onSubmit={submit} noValidate>
        {hasPassword ? null : <p className="muted">With a password you can sign in with your number and password, without waiting for a code.</p>}
        {formError ? <div className="inline-error" role="alert">{formError}</div> : null}
        {hasPassword ? <Field label="Current password" type={type} error={errors.current} value={current} autoComplete="current-password" onChange={(e) => setCurrent(e.target.value)} /> : null}
        <Field label="New password" type={type} error={errors.next} hint="At least 8 characters." value={next} autoComplete="new-password" onChange={(e) => setNext(e.target.value)} />
        <Field label="Repeat the new password" type={type} error={errors.repeat} value={repeat} autoComplete="new-password" onChange={(e) => setRepeat(e.target.value)} />
        <Switch label="Show passwords" checked={show} onChange={setShow} />
        <Button type="submit" disabled={mutation.isPending}>{mutation.isPending ? 'Saving' : hasPassword ? 'Change password' : 'Save password'}</Button>
        {done ? <p className="saved-note" role="status">{done}</p> : null}
      </form>
    </Card>
  );
}

// Sign in with the code of an authenticator app instead of a texted code. Nothing is sent by SMS.
function AuthenticatorCard({ enabled }) {
  const queryClient = useQueryClient();
  const { signIn } = useAuth();
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [codes, setCodes] = useState(null);
  const start = useMutation({
    mutationFn: setupAuthenticator,
    onSuccess: (res) => { setSetup(res); setError(''); },
    onError: (err) => setError(err.status === 409 ? 'The authenticator app is already set up. Ask support to reset it if you lost your phone.' : err.message),
  });
  const confirm = useMutation({
    mutationFn: () => confirmAuthenticator({ setup_token: setup.setup_token, code }),
    onSuccess: async (res) => { signIn(res); setSetup(null); setCode(''); setDone(true); setCodes(res.backup_codes || null); await queryClient.invalidateQueries({ queryKey: ['me'] }); await queryClient.invalidateQueries({ queryKey: ['security'] }); },
    onError: (err) => setError(err.status === 401 ? 'That code is not right. Check the app and try the new code.' : err.status === 429 ? 'Too many wrong codes. Wait a few minutes.' : err.message),
  });

  if (enabled && !setup) {
    return (
      <Card title="Authenticator app">
        {codes ? <BackupCodesModal codes={codes} onDone={() => setCodes(null)} /> : null}
        <p>{done ? 'Done. From now on you log in with the 6 digit code from your app.' : 'On. You log in with the 6 digit code from your authenticator app.'}</p>
        <p className="muted" style={{ fontSize: 14, marginTop: 8 }}>Lost your phone? Write to support to reset it.</p>
      </Card>
    );
  }
  return (
    <Card title="Authenticator app">
      <div className="stack">
        {!setup ? (
          <>
            <p className="muted">Log in with a 6 digit code from an app like Google Authenticator. It works without SMS and without network on your phone.</p>
            {error ? <div className="inline-error" role="alert">{error}</div> : null}
            <Button disabled={start.isPending} onClick={() => { setError(''); start.mutate(); }}>{start.isPending ? 'Please wait' : 'Set up authenticator app'}</Button>
          </>
        ) : (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); setError(''); confirm.mutate(); }} noValidate>
            <p className="muted">Scan this with Google Authenticator, Microsoft Authenticator or Authy, then type the code it shows.</p>
            {error ? <div className="inline-error" role="alert">{error}</div> : null}
            <AuthenticatorQr uri={setup.otpauth_uri} secret={setup.secret} />
            <Field label="6 digit code from the app" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
            <Button type="submit" disabled={confirm.isPending || code.length !== 6}>{confirm.isPending ? 'Checking' : 'Turn on'}</Button>
            <button type="button" className="link-btn" onClick={() => { setSetup(null); setCode(''); setError(''); }}>Cancel</button>
          </form>
        )}
      </div>
    </Card>
  );
}

// How the owner signs in: a code on WhatsApp, the authenticator app, or either. The app choices need the app set up first.
const METHOD_CHOICES = [
  { value: 'whatsapp_otp', label: 'WhatsApp code', hint: 'A 6 digit code is sent to your WhatsApp number.' },
  { value: 'totp', label: 'Authenticator app', hint: 'The code from Google Authenticator or Authy. Needs the app set up.', needsApp: true },
  { value: 'both', label: 'Either one', hint: 'You pick WhatsApp or the app each time you sign in.', needsApp: true },
];

function SignInMethodCard({ hasApp }) {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ['security'], queryFn: fetchSecurity });
  const [error, setError] = useState('');
  const save = useMutation({
    mutationFn: setTwoFactorMethod,
    onSuccess: async () => { setError(''); await queryClient.invalidateQueries({ queryKey: ['security'] }); },
    onError: (err) => setError(err.message),
  });
  if (!q.data) return null;
  const current = q.data.two_factor_method || (hasApp ? 'totp' : null);
  return (
    <Card title="Sign in method">
      <div className="stack">
        <p className="muted">Choose how you confirm it is you when you log in.</p>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {METHOD_CHOICES.map((c) => (
          <label key={c.value} className="imp-check" style={{ alignItems: 'flex-start' }}>
            <input
              type="radio"
              name="two-factor-method"
              checked={current === c.value}
              disabled={save.isPending || (c.needsApp && !hasApp)}
              onChange={() => { setError(''); save.mutate(c.value); }}
            />
            <span><strong>{c.label}</strong><br /><span className="muted" style={{ fontSize: 14 }}>{c.hint}</span></span>
          </label>
        ))}
      </div>
    </Card>
  );
}

// Recovery codes and trusted browsers. Codes are shown once, when they are made.
function SecurityCard() {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ['security'], queryFn: fetchSecurity });
  const [codes, setCodes] = useState(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const regen = useMutation({
    mutationFn: regenerateBackupCodes,
    onSuccess: async (res) => { setConfirming(false); setCodes(res.backup_codes); setError(''); await queryClient.invalidateQueries({ queryKey: ['security'] }); },
    onError: (err) => { setConfirming(false); setError(err.message); },
  });
  const revoke = useMutation({
    mutationFn: revokeTrustedDevices,
    onSuccess: async () => { setNote('Done. Every trusted device must use the app code next time.'); setError(''); await queryClient.invalidateQueries({ queryKey: ['security'] }); },
    onError: (err) => setError(err.message),
  });

  if (!q.data || !q.data.has_authenticator) return null;
  const left = q.data.backup_codes_remaining;
  const devices = q.data.trusted_devices;
  return (
    <Card title="Recovery codes and trusted devices">
      {codes ? <BackupCodesModal codes={codes} onDone={() => setCodes(null)} /> : null}
      <div className="stack">
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {note ? <p className="saved-note" role="status">{note}</p> : null}
        <p>{left === 0 ? 'You have no recovery codes left.' : `${left} of 8 recovery codes left.`}{left <= 2 ? ' Make new ones soon.' : ''}</p>
        {confirming ? (
          <div className="stack">
            <p className="muted">This ends all your old codes. Make 8 new ones?</p>
            <div className="row" style={{ gap: 8 }}>
              <Button disabled={regen.isPending} onClick={() => regen.mutate()}>{regen.isPending ? 'Please wait' : 'Make new codes'}</Button>
              <Button variant="ghost" disabled={regen.isPending} onClick={() => setConfirming(false)}>Cancel</Button>
            </div>
          </div>
        ) : (
          <Button variant="ghost" onClick={() => { setNote(''); setConfirming(true); }}>Make 8 new recovery codes</Button>
        )}
        <p className="muted">{devices === 0 ? 'No device is trusted for 30 days.' : `${devices} trusted ${devices === 1 ? 'device skips' : 'devices skip'} the app code for up to 30 days.`}</p>
        <Button variant="ghost" disabled={revoke.isPending || devices === 0} onClick={() => { setNote(''); revoke.mutate(); }}>{revoke.isPending ? 'Please wait' : 'Log out of all trusted devices'}</Button>
      </div>
    </Card>
  );
}

function InstallCard() {
  const { canInstall, promptInstall } = useInstall();
  const installed = isStandalone();
  return (
    <Card title="Install the app">
      <div className="stack">
        {installed ? <p>The app is installed on this device.</p> : canInstall ? (
          <>
            <p className="muted">Put CrawlUP on your home screen so it opens like an app.</p>
            <Button onClick={promptInstall}><Icon name="download" size={18} />Install app</Button>
          </>
        ) : (
          <p className="muted">{isIos() ? 'On iPhone: tap the Share button in Safari, then Add to Home Screen.' : 'In your browser menu choose Install app or Add to Home screen. If you do not see it, this browser may not offer it.'}</p>
        )}
      </div>
    </Card>
  );
}

export default function Account() {
  const navigate = useNavigate();
  const { user, account, logout } = useAuth();
  const meQuery = useQuery({ queryKey: ['me'], queryFn: fetchMe });
  // Kept here, not in the password card: the card is rebuilt when a first password makes it a Change password card.
  const [notice, setNotice] = useState('');
  const header = <PageHeader title="Account" phoneSwitcher={false} />;

  if (meQuery.isPending) return <AppShell>{header}<ScreenSkeleton /></AppShell>;
  if (meQuery.isError) return <AppShell>{header}<ErrorState error={meQuery.error} onRetry={() => meQuery.refetch()} /></AppShell>;

  const me = meQuery.data.user;
  const accountName = (meQuery.data.account && meQuery.data.account.name) || (account && account.name) || '';
  const owner = Boolean(user && user.role === 'owner');

  return (
    <AppShell>
      {header}
      <div className="stack account-wrap">
        <Profile me={me} accountName={accountName} />
        {owner ? <UpiCard /> : null}
        <PasswordCard key={me.has_password ? 'change' : 'set'} hasPassword={Boolean(me.has_password)} done={notice} setDone={setNotice} />
        <AuthenticatorCard enabled={Boolean(me.has_authenticator)} />
        {owner ? <SignInMethodCard hasApp={Boolean(me.has_authenticator)} /> : null}
        {me.has_authenticator ? <SecurityCard /> : null}
        <InstallCard />
        <Card title="Help and about">
          <div className="stack">
            <p>Write to <a className="tap-link link-pad" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> if something is wrong.</p>
            <p className="muted">CrawlUP, version {APP_VERSION}</p>
            <Button
              variant="ghost"
              block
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
      </div>
    </AppShell>
  );
}
