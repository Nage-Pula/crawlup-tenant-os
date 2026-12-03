import { useState } from 'react';
import { TENANT_LOGIN_URL } from '../tenantos/config.js';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { googleLogin, loginPassword, secondFactorSend, secondFactorVerify } from '../api/auth.js';
import { useAuth } from '../state/AuthContext.jsx';
import { PHONE_MESSAGE, normalizePhone, phoneHint } from '../lib/phone.js';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import CrawlupLogo from '../components/CrawlupLogo.jsx';
import FloatingWhatsApp from '../components/FloatingWhatsApp.jsx';
import { AUTH_SUPPORT } from '../lib/authSupport.js';
import GoogleButton from '../components/GoogleButton.jsx';
import { isStandalone } from '../lib/pwa.js';
import { useInstall } from '../lib/install.js';
import '../styles/login-classic.css';
import { returnFrom } from '../lib/returnTo.js';

const METHOD_LABEL = { whatsapp_otp: 'A code on WhatsApp', totp: 'My authenticator app' };

// Host sign in. Every login is a password (or Google) and nothing else: no code is sent, so a routine login never costs a WhatsApp message.
// A person who switched a second step on in Integrations is asked for it after the password: the app code, or a one time WhatsApp code they ask for.
export default function Login() {
  const { token, status, signIn, beginSecondFactor, cancelSecondFactor } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [accounts, setAccounts] = useState(null);
  // Which first step is waiting for an account choice: { kind: 'password' } or { kind: 'google', credential }.
  const [pending, setPending] = useState(null);
  // After a right password the second step, when one is on: { challenge, methods }.
  const [second, setSecond] = useState(null);
  const [method, setMethod] = useState('');
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState('');
  const [trust, setTrust] = useState(false);
  const { canInstall, promptInstall } = useInstall();
  const notice = location.state && location.state.notice;
  const from = returnFrom(location);

  if (token && status === 'authenticated') return <Navigate to={from || '/home'} replace />;

  const phoneError = phoneHint(phone);

  function done(res) {
    signIn(res);
    navigate(from || '/home', { replace: true });
  }

  // The answer of a first step: signed in, or a second step to finish.
  function handleFirstStep(res) {
    if (res.second_factor_required) {
      beginSecondFactor();
      setSecond({ challenge: res.challenge, methods: res.methods });
      setMethod(res.methods.length === 1 ? res.methods[0] : '');
      setSent(false); setCode(''); setError('');
      // One method and it is WhatsApp: send the code now, no extra tap.
      if (res.methods.length === 1 && res.methods[0] === 'whatsapp_otp') sendWhatsapp(res.challenge);
      return;
    }
    done(res);
  }

  function handleError(err, retry) {
    if (err.status === 409 && err.body && Array.isArray(err.body.accounts)) { setAccounts(err.body.accounts); setPending(retry); return; }
    if (err.status === 429) setError('Too many attempts. Please wait a few minutes and try again.');
    else if (err.body && err.body.code === 'google_not_linked') setError('This Google account is not linked yet. Log in with your password, then connect Google under Integrations.');
    else if (err.status === 401) setError(retry && retry.kind === 'google' ? 'That Google sign in could not be verified. Please try again.' : 'Incorrect phone number or password.');
    else setError(err.message);
  }

  async function submitPassword(e, ownerAccountPublicId) {
    if (e) e.preventDefault();
    const normalized = normalizePhone(phone);
    if (!normalized) { setError(PHONE_MESSAGE); return; }
    if (!password) { setError('Enter your password.'); return; }
    setBusy(true); setError('');
    try {
      handleFirstStep(await loginPassword({ phone: normalized, password, ownerAccountPublicId }));
    } catch (err) { handleError(err, { kind: 'password' }); } finally { setBusy(false); }
  }

  async function submitGoogle(credential, ownerAccountPublicId) {
    setBusy(true); setError('');
    try {
      handleFirstStep(await googleLogin({ credential, ownerAccountPublicId }));
    } catch (err) { handleError(err, { kind: 'google', credential }); } finally { setBusy(false); }
  }

  function chooseAccount(id) {
    if (pending && pending.kind === 'google') submitGoogle(pending.credential, id);
    else submitPassword(null, id);
  }

  async function sendWhatsapp(challengeId) {
    const challenge = typeof challengeId === 'string' ? challengeId : second.challenge;
    setBusy(true); setError('');
    try {
      const res = await secondFactorSend({ challenge, method: 'whatsapp_otp' });
      if (res.sent === false && res.fallback === 'totp') { setMethod('totp'); setError('WhatsApp cannot reach this number. Use your authenticator app.'); return; }
      setSent(true);
    } catch (err) {
      if (err.status === 429) setError('Too many codes were asked for. Please wait a few minutes.');
      else if (err.status === 401) { cancelSecondFactor(); setSecond(null); setError('That sign in expired. Please start again.'); }
      else setError(err.message);
    } finally { setBusy(false); }
  }

  async function verifySecond(e) {
    e.preventDefault();
    if (!code.trim()) { setError(method === 'totp' ? 'Enter the code from your authenticator app, or a recovery code.' : 'Enter the code from WhatsApp.'); return; }
    setBusy(true); setError('');
    try {
      done(await secondFactorVerify({ challenge: second.challenge, method, code: code.trim(), trustDevice: trust }));
    } catch (err) {
      if (err.status === 429) setError('Too many wrong codes. Please wait a few minutes and try again.');
      else if (err.status === 401 && /expired|start again/.test(err.message) && !/code/.test(err.message)) { cancelSecondFactor(); setSecond(null); setError('That sign in expired. Please start again.'); }
      else if (err.status === 401) setError('That code is incorrect or has expired. Try again.');
      else setError(err.message);
    } finally { setBusy(false); }
  }

  return (
    <div className="login-classic">
      <div className="app-column auth-split">
        <div className="auth-page">
          <header className="auth-hero" data-overlap-ok="the card below is meant to tuck under the rounded hero; the guard still checks the hero content against it">
            {isStandalone() ? null : (
              <Link to="/" className="icon-btn glass auth-back" aria-label="Back to home">
                <Icon name="chevronLeft" />
              </Link>
            )}
            <Link to="/" className="auth-back-link">
              ← Back to Tenant OS
            </Link>
            <div className="logo-box logo-svg">
              <CrawlupLogo variant="tenant" height={40} />
            </div>
            <h1 className="hero-mobile">Host Portal</h1>
            <p className="hero-mobile">Log in with your mobile number</p>
            <div className="brand-copy auth-animate-in">
              <h2>PG and rental management</h2>
              <p>Rooms, beds, tenants and rent in one place, built for hosts &amp; owners in India.</p>
            </div>
            <div className="auth-float-widgets auth-animate-in" aria-hidden="true">
              <div className="auth-widget w-green">
                <span className="widget-dot green" />
                <span>Live Occupancy Pulse • Real-time bed &amp; flat status</span>
              </div>
              <div className="auth-widget w-blue">
                <span className="widget-dot blue" />
                <span>Instant UPI Verification • 12-Digit AI OCR</span>
              </div>
              <div className="auth-widget w-orange">
                <span className="widget-dot orange" />
                <span>WhatsApp Automation • Zero Tenant App Needed</span>
              </div>
            </div>
          </header>

          <section className="auth-card glass-auth-card" aria-label="Log in">
          <div className="auth-mode-tabs" role="tablist" aria-label="Login portal type">
            <span role="tab" aria-selected="true" className="auth-mode-tab on">Host Login</span>
            <a role="tab" aria-selected="false" className="auth-mode-tab" href={TENANT_LOGIN_URL}>Tenant Login</a>
          </div>

          <div key={second ? 'second' : 'host'} className="card-title auth-animate-in">
            <h1>{second ? 'One more step' : 'Host Login'}</h1>
            <p>{second ? 'Confirm it is you to finish logging in.' : 'Log in with your host mobile number and password'}</p>
          </div>

          {notice ? <div className="inline-info" role="status">{notice}</div> : null}
          {error ? <div className="inline-error" role="alert">{error}</div> : null}

          {accounts ? (
            <div className="stack">
              <h2 style={{ fontSize: 18 }}>Choose an account</h2>
              <p className="muted">This phone number belongs to more than one account.</p>
              {accounts.map((a) => (
                <Button key={a.public_id} variant="ghost" block disabled={busy} onClick={() => chooseAccount(a.public_id)}>
                  {a.name}{a.role ? ` (${a.role})` : ''}
                </Button>
              ))}
              <button type="button" className="link-btn" onClick={() => { setAccounts(null); setPending(null); }}>Back</button>
            </div>
          ) : second ? (
            <form className="stack" onSubmit={verifySecond} noValidate>
              {second.methods.length > 1 ? (
                <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
                  <legend className="muted" style={{ marginBottom: 6 }}>How do you want to confirm?</legend>
                  {second.methods.map((m) => (
                    <label key={m} className="imp-check" style={{ alignItems: 'flex-start' }}>
                      <input type="radio" name="second-method" checked={method === m} onChange={() => { setMethod(m); setSent(false); setCode(''); setError(''); }} />
                      <span><strong>{METHOD_LABEL[m]}</strong></span>
                    </label>
                  ))}
                </fieldset>
              ) : null}
              {method === 'whatsapp_otp' && !sent ? (
                <>
                  <p className="muted otp-help">We will send one 6 digit code to your WhatsApp number.</p>
                  <Button type="button" block disabled={busy} onClick={sendWhatsapp}>{busy ? 'Please wait' : 'Send the code'}</Button>
                </>
              ) : null}
              {method === 'totp' || (method === 'whatsapp_otp' && sent) ? (
                <>
                  <Field className="otp-field" label={method === 'totp' ? 'Code from your authenticator app' : 'Code from WhatsApp'} autoComplete="one-time-code" autoCapitalize="characters" maxLength={12}
                    inputMode={method === 'totp' ? 'text' : 'numeric'} placeholder={method === 'totp' ? '123456 or a recovery code' : '123456'} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
                  <label className="imp-check"><input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} /><span>Trust this device for 30 days</span></label>
                  {method === 'totp' ? <p className="muted" style={{ fontSize: 14 }}>Lost your phone? Type one of your 8 recovery codes (like ABCD-EFGH).</p> : null}
                  <Button type="submit" block disabled={busy}>{busy ? 'Please wait' : 'Verify & Sign In'}</Button>
                  {method === 'whatsapp_otp' ? <button type="button" className="link-btn" disabled={busy} onClick={sendWhatsapp}>Send a new code</button> : null}
                </>
              ) : null}
              <button type="button" className="link-btn" onClick={() => { cancelSecondFactor(); setSecond(null); setError(''); setPassword(''); }}>Back</button>
            </form>
          ) : (
            <form className="stack" onSubmit={submitPassword} noValidate>
              <Field label="Mobile number" error={phoneError}>
                {(p) => (
                  <div className="phone-row">
                    <div className="phone-prefix" aria-hidden="true">+91</div>
                    <input {...p} className="input" type="tel" inputMode="numeric" autoComplete="tel-national" maxLength={10} placeholder="98765 43210"
                      value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))} />
                  </div>
                )}
              </Field>
              <Field label="Password">
                {(p) => (
                  <div className="phone-row">
                    <input {...p} className="input" type={showPassword ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                    <button type="button" className="icon-btn" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword((v) => !v)}>
                      <Icon name={showPassword ? 'eyeOff' : 'eye'} />
                    </button>
                  </div>
                )}
              </Field>
              <Button type="submit" block disabled={busy}>
                {busy ? 'Please wait' : 'Log in'}{busy ? null : <Icon name="arrowRight" size={20} />}
              </Button>
              <p style={{ textAlign: 'center', margin: 0 }}><Link to="/forgot-password" className="tap-link link-pad">Forgot password?</Link></p>
              <GoogleButton disabled={busy} onCredential={(credential) => submitGoogle(credential)} />
            </form>
          )}

          {!accounts && !second ? (
            <p className="muted" style={{ textAlign: 'center', marginTop: 12 }}>
              New host? <Link to="/register" className="tap-link link-pad">Create your account</Link>
            </p>
          ) : null}

            {!isStandalone() ? (
              <div className="auth-pwa-pill">
                <span>📲 Install CrawlUP PWA for offline access</span>
                {canInstall ? (
                  <button type="button" className="auth-pwa-btn" onClick={promptInstall}>Install App</button>
                ) : (
                  <span style={{ fontWeight: 700, color: 'var(--blue-700)', whiteSpace: 'nowrap' }}>PWA Ready</span>
                )}
              </div>
            ) : null}
          </section>

          <div className="auth-foot">
            <div className="auth-support">
              <span>Need help?</span>
              <a href={AUTH_SUPPORT.whatsappUrl} target="_blank" rel="noopener noreferrer">WhatsApp {AUTH_SUPPORT.phoneDisplay}</a>
            </div>
            <div className="auth-legal">
              <a href={AUTH_SUPPORT.privacyUrl}>Privacy Policy</a>
              <a href={AUTH_SUPPORT.termsUrl}>Terms of Service</a>
            </div>
            <p style={{ marginTop: '6px' }}>By continuing you agree to the Terms and Privacy Policy</p>
          </div>
        </div>
        <FloatingWhatsApp />
      </div>
    </div>
  );
}
