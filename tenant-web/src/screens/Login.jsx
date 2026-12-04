import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { forgotReset, forgotStart, googleLogin, googleVerify, loginPassword, signupConfirm, signupSendCode, signupUseAuthenticator } from '../api/auth.js';
import { useAuth } from '../state/AuthContext.jsx';
import { trackFeature } from '../lib/tracker.js';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import RoleLoginShell from '../components/RoleLoginShell.jsx';
import FloatingWhatsApp from '../components/FloatingWhatsApp.jsx';
import { AUTH_SUPPORT } from '../lib/authSupport.js';
import { isStandalone } from '../lib/pwa.js';
import { useInstall } from '../lib/install.js';
import { OWNER_APP_URL } from '../lib/ownerApp.js';
import Icon from '../components/Icon.jsx';
import GoogleButton from '../components/GoogleButton.jsx';
import AuthenticatorQr from '../components/AuthenticatorQr.jsx';


const tenDigits = (v) => v.replace(/\D/g, '').slice(0, 10);
// /login-tenant?phone=9876543210 (the link in the invite) opens with the number already filled in.
function phoneFromUrl() {
  try { return tenDigits(new URLSearchParams(window.location.search).get('phone') || ''); } catch { return ''; }
}

function PhoneField({ value, onChange }) {
  return (
    <Field label="Mobile number">
      {(p) => (
        <div className="phone-row">
          <div className="phone-prefix" aria-hidden="true">+91</div>
          <input {...p} className="input" type="tel" inputMode="numeric" autoComplete="tel-national" maxLength={10} placeholder="98765 43210" value={value} onChange={(e) => onChange(tenDigits(e.target.value))} />
        </div>
      )}
    </Field>
  );
}

// Sign in is a password (or Google) and nothing else: no code is sent, so signing in never costs a WhatsApp message. A renter whose host just
// switched the app on registers once (a WhatsApp code, Google, their own password). Forgot password sends one code on WhatsApp, or uses the app.
export default function Login() {
  const { token, signIn } = useAuth();
  const { canInstall, promptInstall } = useInstall();
  const [mode, setMode] = useState('login'); // login | register | forgot
  const [phone, setPhone] = useState(phoneFromUrl);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [accounts, setAccounts] = useState(null);
  const [pending, setPending] = useState(null); // the first step waiting for a host choice
  const [reg, setReg] = useState(null); // { setup_token, google_linked }

  if (token) return <Navigate to="/home" replace />;

  function done(res) { trackFeature('tenant_login'); signIn(res); }
  function first(res) {
    if (res.registration_required) { setReg({ setup_token: res.setup_token, google_linked: Boolean(res.google_linked) }); setMode('register'); setError(''); return; }
    done(res);
  }
  function fail(err, retry) {
    if (err.status === 409 && err.body && err.body.accounts) { setAccounts(err.body.accounts); setPending(retry); setError(''); return; }
    if (err.status === 429) setError('Too many attempts. Please wait a few minutes and try again.');
    else if (err.body && err.body.code === 'google_not_linked') setError('This Google account is not linked yet. Sign in with your password first, then link Google.');
    else if (err.status === 401) setError(retry && retry.kind === 'google' ? 'That Google sign in could not be verified. Please try again.' : 'Incorrect phone number or password.');
    else setError(err.message);
  }

  async function submitPassword(e, ownerAccountPublicId) {
    if (e) e.preventDefault();
    if (phone.length < 10) { setError('Enter your 10 digit mobile number.'); return; }
    if (!password) { setError('Enter your password.'); return; }
    setBusy(true); setError('');
    try { first(await loginPassword({ phone, password, ownerAccountPublicId })); } catch (err) { fail(err, { kind: 'password' }); } finally { setBusy(false); }
  }
  async function submitGoogle(credential, ownerAccountPublicId) {
    setBusy(true); setError('');
    try { first(await googleLogin({ credential, ownerAccountPublicId })); } catch (err) { fail(err, { kind: 'google', credential }); } finally { setBusy(false); }
  }

  const title = mode === 'register' ? 'Finish your registration' : mode === 'forgot' ? 'Forgot password' : accounts ? 'Choose your host' : 'Tenant Login';
  const sub = mode === 'register' ? 'Three quick things, only once' : mode === 'forgot' ? 'We confirm it is you, then you choose a new password'
    : accounts ? 'This number is a renter with more than one host. Pick one to open.' : 'Sign in with your mobile number and password';

  const PILLS = [
    { tone: 'green', title: 'Instant UPI & Receipt', text: 'Auto-verified payments' },
    { tone: 'blue', title: 'Live Room Sync', text: 'Key status, bills & roommates' },
    { tone: 'gold', title: 'Fast Support', text: 'Track maintenance tickets live' },
  ];
  const footer = (
    <footer className="rl-foot">
      <div>Need help? <a href={AUTH_SUPPORT.whatsappUrl} target="_blank" rel="noopener noreferrer">WhatsApp {AUTH_SUPPORT.phoneDisplay}</a></div>
      <div className="rl-legal"><a href={AUTH_SUPPORT.privacyUrl}>Privacy Policy</a><a href={AUTH_SUPPORT.termsUrl}>Terms of Service</a></div>
      <p>By continuing you agree to the Terms and Privacy Policy</p>
    </footer>
  );

  return (
    <RoleLoginShell
      theme="tenant" back={OWNER_APP_URL ? { href: OWNER_APP_URL, label: 'Back to Tenant OS' } : null}
      title="Your room, rent & receipts in one place" subtitle="Pay rent, see your bills and talk to your host, all from your phone." pills={PILLS}
      label={title} footer={footer} after={<FloatingWhatsApp />}
    >
      {OWNER_APP_URL ? (
        <div className="rl-tabs" role="tablist" aria-label="Login portal type">
          <a role="tab" aria-selected="false" className="rl-tab" href={`${OWNER_APP_URL}/login-host`}>Host Login</a>
          <span role="tab" aria-selected="true" className="rl-tab on">Tenant Login</span>
        </div>
      ) : null}
      <div className="card-title" key={title}><h1>{title}</h1><p>{sub}</p></div>
      {notice ? <div className="inline-info" role="status">{notice}</div> : null}
      {error ? <div className="inline-error" role="alert">{error}</div> : null}

      {mode === 'login' && accounts ? (
        <div className="stack">
          {accounts.map((a) => (
            <Button key={a.public_id} type="button" variant="ghost" block disabled={busy}
              onClick={() => (pending && pending.kind === 'google' ? submitGoogle(pending.credential, a.public_id) : submitPassword(null, a.public_id))}>{a.name}</Button>
          ))}
          <button type="button" className="link-btn" onClick={() => { setAccounts(null); setPending(null); }}>Back</button>
        </div>
      ) : null}

      {mode === 'login' && !accounts ? (
        <form className="stack" onSubmit={submitPassword} noValidate>
          <PhoneField value={phone} onChange={setPhone} />
          <Field label="Password">
            {(p) => (
              <div className="phone-row">
                <input {...p} className="input" type={showPassword ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                <button type="button" className="icon-btn" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword((v) => !v)}><Icon name={showPassword ? 'eyeOff' : 'eye'} /></button>
              </div>
            )}
          </Field>
          <Button type="submit" block disabled={busy}>{busy ? 'Please wait' : 'Log in'}{busy ? null : <Icon name="arrowRight" size={20} />}</Button>
          <button type="button" className="link-btn tap-link" onClick={() => { setMode('forgot'); setError(''); setNotice(''); }}>Forgot password?</button>
          <GoogleButton disabled={busy} onCredential={(credential) => submitGoogle(credential)} />
          <p className="rl-note">Sign in with the login link or password shared by your host.</p>
          {!isStandalone() ? (
            <div className="rl-pwa">
              <span>{'\ud83d\udcf2'} Install CrawlUP PWA</span>
              {canInstall ? <button type="button" className="rl-pwa-btn" onClick={promptInstall}>Install App</button> : <span className="rl-pwa-ready">PWA Ready</span>}
            </div>
          ) : null}
        </form>
      ) : null}

      {mode === 'register' ? <Register reg={reg} phone={phone} onDone={done} onBack={() => { setMode('login'); setReg(null); setError(''); }} setError={setError} /> : null}
      {mode === 'forgot' ? <Forgot initialPhone={phone} onDone={(msg) => { setMode('login'); setNotice(msg); setError(''); setPassword(''); }} onBack={() => { setMode('login'); setError(''); }} setError={setError} /> : null}
    </RoleLoginShell>
  );
}

// One page, three parts: link Google, confirm the number (a WhatsApp code, or the authenticator app), choose a password.
function Register({ reg, phone, onDone, onBack, setError }) {
  const [ticket, setTicket] = useState(null);
  const [verify, setVerify] = useState(null); // { method, setup? }
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const googleOk = reg.google_linked || ticket;

  async function onGoogle(credential) {
    setBusy(true); setError('');
    try { const r = await googleVerify(credential); setTicket({ ticket: r.google_ticket, email: r.email }); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  async function sendCode() {
    setBusy(true); setError('');
    try {
      const r = await signupSendCode(reg.setup_token);
      setVerify(r.method === 'authenticator' ? { method: 'authenticator', setup: r, notice: 'This number is not on WhatsApp, so we use the Google Authenticator app instead.' } : { method: 'whatsapp' });
      setCode('');
    } catch (err) { setError(err.status === 429 ? 'Too many codes were asked for. Please wait a few minutes.' : err.message); } finally { setBusy(false); }
  }
  async function useApp() {
    setBusy(true); setError('');
    try { setVerify({ method: 'authenticator', setup: await signupUseAuthenticator(reg.setup_token) }); setCode(''); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  async function finish(e) {
    e.preventDefault();
    if (!googleOk) { setError('Link your Google account first.'); return; }
    if (!verify) { setError('Confirm your mobile number first.'); return; }
    if (code.length !== 6) { setError('Enter the 6 digit code.'); return; }
    if (password.length < 8) { setError('Choose a password of at least 8 characters.'); return; }
    if (password !== confirm) { setError('The two passwords are not the same.'); return; }
    setBusy(true); setError('');
    try {
      onDone(await signupConfirm({ setup_token: reg.setup_token, method: verify.method, code, password, ...(ticket ? { google_ticket: ticket.ticket } : {}) }));
    } catch (err) {
      if (err.status === 401 && /expired|start again/.test(err.message)) { setError('This registration expired. Please sign in again with the password from your host.'); onBack(); }
      else if (err.status === 429) setError('Too many wrong codes. Please wait a few minutes and try again.');
      else if (err.status === 401) setError('That code is not right. Please try again.');
      else setError(err.message);
    } finally { setBusy(false); }
  }

  return (
    <form className="stack" onSubmit={finish} noValidate>
      <div className="stack" style={{ gap: 6 }}>
        <strong>1. Google account</strong>
        {reg.google_linked ? <p className="muted">Linked.</p> : ticket ? <p className="muted">Linked: {ticket.email}</p> : <GoogleButton text="continue_with" disabled={busy} onCredential={onGoogle} />}
        {!reg.google_linked && !ticket ? <p className="muted" style={{ fontSize: 14 }}>If you do not see a Google button, Google sign in is not switched on yet. Please try again later.</p> : null}
      </div>
      <div className="stack" style={{ gap: 6 }}>
        <strong>2. Confirm your mobile number</strong>
        {!verify ? (
          <>
            <p className="muted">We send one 6 digit code on WhatsApp to +91 {phone || 'your number'}. It is the only message we send for registration.</p>
            <Button type="button" variant="ghost" block disabled={busy} onClick={sendCode}>{busy ? 'Please wait' : 'Send the code on WhatsApp'}</Button>
            <button type="button" className="link-btn" disabled={busy} onClick={useApp}>My number is not on WhatsApp, use the authenticator app</button>
          </>
        ) : (
          <>
            {verify.method === 'authenticator' ? (
              <>
                <p className="muted">{verify.notice || 'Scan with Google Authenticator. Nothing is sent.'}</p>
                <AuthenticatorQr uri={verify.setup.otpauth_uri} secret={verify.setup.secret} />
              </>
            ) : <p className="muted">Check WhatsApp for the 6 digit code.</p>}
            <Field label={verify.method === 'authenticator' ? '6 digit code from the app' : '6 digit code from WhatsApp'} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
            {verify.method === 'whatsapp' ? <button type="button" className="link-btn" disabled={busy} onClick={sendCode}>Send a new code</button> : null}
          </>
        )}
      </div>
      <div className="stack" style={{ gap: 6 }}>
        <strong>3. Your own password</strong>
        <Field label="New password (8 or more characters)" type="password" autoComplete="new-password" maxLength={72} value={password} onChange={(e) => setPassword(e.target.value)} />
        <Field label="Confirm password" type="password" autoComplete="new-password" maxLength={72} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </div>
      <Button type="submit" block disabled={busy || !googleOk || !verify || code.length !== 6 || password.length < 8 || password !== confirm}>{busy ? 'Please wait' : 'Finish and open my app'}</Button>
      <button type="button" className="link-btn" onClick={onBack}>Cancel</button>
    </form>
  );
}

function Forgot({ initialPhone, onDone, onBack, setError }) {
  const [phone, setPhone] = useState(initialPhone || '');
  const [step, setStep] = useState(1);
  const [method, setMethod] = useState('whatsapp_otp');
  const [alt, setAlt] = useState(false);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const viaApp = method === 'authenticator';

  async function start(e) {
    if (e) e.preventDefault();
    if (phone.length < 10) { setError('Enter your 10 digit mobile number.'); return; }
    setBusy(true); setError('');
    try { const r = await forgotStart(phone); setMethod(r.method); setAlt(r.alternative === 'authenticator'); setStep(2); setCode(''); }
    catch (err) {
      if (err.status === 429) setError('Too many codes were asked for. Please wait a few minutes and try again.');
      else if (err.body && err.body.code === 'no_recovery_method') setError('WhatsApp cannot reach this number. Please ask your host for a new password.');
      else setError(err.message);
    } finally { setBusy(false); }
  }
  async function reset(e) {
    e.preventDefault();
    if (!code.trim()) { setError('Enter the code.'); return; }
    if (password.length < 8) { setError('Choose a password of at least 8 characters.'); return; }
    if (password !== confirm) { setError('The two passwords are not the same.'); return; }
    setBusy(true); setError('');
    try { await forgotReset({ phone, code: code.trim(), password }); onDone('Your password is changed. Sign in with the new password.'); }
    catch (err) { setError(err.status === 429 ? 'Too many wrong codes. Please wait a few minutes.' : err.status === 401 ? 'That code is incorrect or has expired.' : err.message); }
    finally { setBusy(false); }
  }

  if (step === 1) {
    return (
      <form className="stack" onSubmit={start} noValidate>
        <PhoneField value={phone} onChange={setPhone} />
        <Button type="submit" block disabled={busy || phone.length !== 10}>{busy ? 'Please wait' : 'Continue'}{busy ? null : <Icon name="arrowRight" size={20} />}</Button>
        <button type="button" className="link-btn tap-link" onClick={onBack}>Back to sign in</button>
      </form>
    );
  }
  return (
    <form className="stack" onSubmit={reset} noValidate>
      <p className="muted">{viaApp ? 'Open Google Authenticator and type the 6 digit code. Nothing was sent.' : 'If this number is registered, a 6 digit code is on its way on WhatsApp.'}</p>
      <Field label={viaApp ? 'Code from your authenticator app' : 'Code from WhatsApp'} autoComplete="one-time-code" autoCapitalize="characters" maxLength={12} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
      <Field label="New password (8 or more characters)" type="password" autoComplete="new-password" maxLength={72} value={password} onChange={(e) => setPassword(e.target.value)} />
      <Field label="Confirm new password" type="password" autoComplete="new-password" maxLength={72} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      <Button type="submit" block disabled={busy || !code || password.length < 8 || password !== confirm}>{busy ? 'Please wait' : 'Change my password'}</Button>
      {!viaApp && alt ? <button type="button" className="link-btn" onClick={() => { setMethod('authenticator'); setCode(''); setError(''); }}>Use my authenticator app instead</button> : null}
      {!viaApp ? <button type="button" className="link-btn" disabled={busy} onClick={start}>Send a new code</button> : null}
      <button type="button" className="link-btn" onClick={() => { setStep(1); setError(''); }}>Use a different number</button>
    </form>
  );
}
