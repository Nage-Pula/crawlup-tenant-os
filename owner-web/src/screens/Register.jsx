import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { googleVerify, registerOwner, signupConfirm, signupSendCode, signupUseAuthenticator } from '../api/auth.js';
import { useAuth } from '../state/AuthContext.jsx';
import { PHONE_MESSAGE, normalizePhone, phoneHint } from '../lib/phone.js';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import CrawlupLogo from '../components/CrawlupLogo.jsx';
import FloatingWhatsApp from '../components/FloatingWhatsApp.jsx';
import BackupCodesModal from '../components/BackupCodesModal.jsx';
import AuthenticatorQr from '../components/AuthenticatorQr.jsx';
import GoogleButton, { useAuthConfig } from '../components/GoogleButton.jsx';
import { AUTH_SUPPORT } from '../lib/authSupport.js';
import { isStandalone } from '../lib/pwa.js';
import { useInstall } from '../lib/install.js';
import '../styles/login-classic.css';
import '../styles/register.css';

const EMPTY = { name: '', phone: '', business_name: '', email: '', password: '', accept_terms: false };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Host sign up. One card: name, mobile, property (optional), email (optional), password. "Create Account" registers, sends ONE WhatsApp code to the
// mobile number, and the right code signs the host straight in to /home. Google is optional and sits below the form ("Continue with Google" links a
// Google account to the same sign up); when the server has no Google it is hidden and nothing else changes. A number that is not on WhatsApp
// (or a server with no WhatsApp yet) is offered the Google Authenticator app instead, which also proves the number.
export default function Register() {
  const { token, status, signIn } = useAuth();
  const navigate = useNavigate();
  const cfg = useAuthConfig();
  const { canInstall, promptInstall } = useInstall();
  const [form, setForm] = useState(EMPTY);
  const [showPassword, setShowPassword] = useState(false);
  const [google, setGoogle] = useState(null); // { ticket, email }
  const [googleFailed, setGoogleFailed] = useState(false);
  const [reg, setReg] = useState(null); // { setup_token }
  const [verify, setVerify] = useState(null); // { method: 'whatsapp_otp' | 'authenticator', setup?, notice? }
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [finished, setFinished] = useState(false); // signed in, but a modal (recovery codes) is still open on this page
  const [codes, setCodes] = useState(null);

  if (token && status === 'authenticated' && !finished) return <Navigate to="/home" replace />;

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const phoneError = phoneHint(form.phone);
  const emailError = form.email && !EMAIL.test(form.email.trim()) ? 'Enter a valid email address, or leave it empty.' : '';
  const googleOn = Boolean(cfg.data && cfg.data.google && cfg.data.google.enabled) && !googleFailed;
  const ready = form.accept_terms && form.name.trim().length >= 2 && form.phone.length === 10 && form.password.length >= 8 && !emailError;

  async function onGoogle(credential) {
    setBusy(true); setError('');
    try { const r = await googleVerify(credential); setGoogle({ ticket: r.google_ticket, email: r.email }); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  async function startVerify(setupToken) {
    const r = await signupSendCode(setupToken);
    setVerify(r.method === 'authenticator'
      ? { method: 'authenticator', setup: r, notice: 'We could not use WhatsApp for this number, so the Google Authenticator app confirms it instead.' }
      : { method: 'whatsapp_otp' });
    setCode('');
  }

  async function submitForm(e) {
    e.preventDefault();
    const phone = normalizePhone(form.phone);
    if (!phone) { setError(PHONE_MESSAGE); return; }
    if (form.name.trim().length < 2) { setError('Enter your full name.'); return; }
    if (form.password.length < 8) { setError('Choose a password of at least 8 characters.'); return; }
    if (emailError) { setError(emailError); return; }
    setBusy(true); setError('');
    try {
      const body = { name: form.name.trim(), phone, password: form.password, accept_terms: form.accept_terms };
      if (form.business_name.trim().length >= 2) body.business_name = form.business_name.trim();
      if (google) body.google_ticket = google.ticket;
      else if (form.email.trim()) body.email = form.email.trim();
      const res = await registerOwner(body);
      setReg(res);
      await startVerify(res.setup_token);
    } catch (err) {
      if (err.status === 409) setError(/Google/.test(err.message) ? 'This Google account already has an account. Please log in with Google.' : 'This mobile number is already registered. Please log in instead.');
      else if (err.status === 401 && /Google/.test(err.message)) { setGoogle(null); setError('Your Google sign in expired. Please continue with Google again, or sign up without it.'); }
      else if (err.status === 429) setError('Too many attempts. Please wait a few minutes and try again.');
      else if (err.status === 503) setError('We could not send the WhatsApp code. Please try again in a minute.');
      else setError(err.message);
    } finally { setBusy(false); }
  }

  async function useApp() {
    setBusy(true); setError('');
    try { const r = await signupUseAuthenticator(reg.setup_token); setVerify({ method: 'authenticator', setup: r }); setCode(''); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  async function resend() {
    setBusy(true); setError('');
    try { await startVerify(reg.setup_token); } catch (err) { setError(err.status === 429 ? 'Too many codes were asked for. Please wait a few minutes.' : err.message); } finally { setBusy(false); }
  }

  async function submitCode(e) {
    e.preventDefault();
    if (code.length !== 6) { setError('Enter the 6 digit code.'); return; }
    setBusy(true); setError('');
    try {
      const res = await signupConfirm({ setup_token: reg.setup_token, method: verify.method === 'authenticator' ? 'authenticator' : 'whatsapp', code });
      const showCodes = Array.isArray(res.backup_codes) && res.backup_codes.length > 0;
      if (showCodes) { setFinished(true); setCodes(res.backup_codes); }
      signIn(res);
      if (!showCodes) navigate('/home', { replace: true });
    } catch (err) {
      if (err.status === 401 && /expired|start again/.test(err.message)) { setVerify(null); setReg(null); setError('The setup expired. Please fill the form again.'); }
      else if (err.status === 429) setError('Too many wrong codes. Please wait a few minutes and try again.');
      else setError(err.status === 401 ? 'That code is not right. Please try again.' : err.message);
    } finally { setBusy(false); }
  }

  function backToForm() { setVerify(null); setReg(null); setCode(''); setError(''); }

  return (
    <div className="login-classic register-page">
      {codes && codes.length > 0 ? (
        <BackupCodesModal codes={codes} doneLabel="Open my account" onDone={() => { setCodes(null); navigate('/home', { replace: true }); }} />
      ) : null}
      <div className="app-column auth-split">
        <div className="auth-page">
          <header className="auth-hero" data-overlap-ok="the card below is meant to tuck under the rounded hero; the guard still checks the hero content against it">
            <Link to="/login-host" className="auth-back-link">{'←'} Back to log in</Link>
            <div className="logo-box logo-svg"><CrawlupLogo variant="tenant" height={40} /></div>
            <h1 className="hero-mobile">Create your Host Account</h1>
            <p className="hero-mobile">Start your 30 day free trial</p>
            <div className="brand-copy auth-animate-in">
              <h2>Automate your PG or Apartment in 2 minutes</h2>
              <p>Sign up with your mobile number, confirm it on WhatsApp, and start managing rooms, tenants and rent today.</p>
            </div>
            <div className="auth-float-widgets auth-animate-in" aria-hidden="true">
              <div className="auth-widget w-green"><span className="widget-dot green" /><span>Instant WhatsApp Receipts &amp; Reminders</span></div>
              <div className="auth-widget w-blue"><span className="widget-dot blue" /><span>Live Room Bus, Key Sync &amp; Sub-Meter OCR</span></div>
              <div className="auth-widget w-orange"><span className="widget-dot orange" /><span>Zero-Hassle Tenant Onboarding Forms</span></div>
            </div>
          </header>

          <section className="auth-card glass-auth-card" aria-label="Create your Host Account">
            {error ? <div className="inline-error" role="alert">{error}</div> : null}

            {!verify ? (
              <>
                <div className="card-title auth-animate-in">
                  <h1>Create your Host Account</h1>
                  <p>Free for 30 days. No card needed.</p>
                </div>
                <form className="stack" onSubmit={submitForm} noValidate>
                  <Field label="Full name" autoComplete="name" maxLength={100} value={form.name} onChange={set('name')} />
                  <Field label="Mobile number (we confirm it on WhatsApp)" error={phoneError}>
                    {(p) => (
                      <div className="phone-row">
                        <div className="phone-prefix" aria-hidden="true">+91</div>
                        <input {...p} className="input" type="tel" inputMode="numeric" autoComplete="tel-national" maxLength={10} placeholder="98765 43210"
                          value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value.replace(/\D/g, '') })} />
                      </div>
                    )}
                  </Field>
                  <Field label="Property or building name (optional)" maxLength={150} value={form.business_name} onChange={set('business_name')} />
                  {google ? (
                    <div className="register-google-linked" role="status">
                      <span>Google linked: <strong>{google.email}</strong></span>
                      <button type="button" className="link-btn" onClick={() => setGoogle(null)}>Remove</button>
                    </div>
                  ) : (
                    <Field label="Email address (optional)" type="email" autoComplete="email" maxLength={190} error={emailError} value={form.email} onChange={set('email')} />
                  )}
                  <Field label="Create password (8 or more characters)">
                    {(p) => (
                      <div className="phone-row">
                        <input {...p} className="input" type={showPassword ? 'text' : 'password'} autoComplete="new-password" maxLength={72} value={form.password} onChange={set('password')} />
                        <button type="button" className="icon-btn" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword((v) => !v)}>
                          <Icon name={showPassword ? 'eyeOff' : 'eye'} />
                        </button>
                      </div>
                    )}
                  </Field>
                  <label className="imp-check">
                    <input type="checkbox" checked={form.accept_terms} onChange={(e) => setForm({ ...form, accept_terms: e.target.checked })} />
                    <span>I agree to the <a href={AUTH_SUPPORT.termsUrl} target="_blank" rel="noopener noreferrer">Terms</a> and <a href={AUTH_SUPPORT.privacyUrl} target="_blank" rel="noopener noreferrer">Privacy Policy</a></span>
                  </label>
                  <Button type="submit" block disabled={busy || !ready}>
                    {busy ? 'Please wait' : 'Create Account'}{busy ? null : <Icon name="arrowRight" size={20} />}
                  </Button>
                </form>

                {googleOn ? (
                  <div className="register-google">
                    <div className="register-or" aria-hidden="true"><span>OR</span></div>
                    <GoogleButton text="continue_with" disabled={busy} onCredential={onGoogle} onFailed={() => setGoogleFailed(true)} />
                  </div>
                ) : null}
              </>
            ) : verify.method === 'whatsapp_otp' ? (
              <form className="stack" onSubmit={submitCode} noValidate>
                <div className="card-title"><h1>Check WhatsApp</h1><p>We sent a 6 digit code to +91 {form.phone}. It is the only message we send for sign up.</p></div>
                <Field label="6 digit code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
                <Button type="submit" block disabled={busy || code.length !== 6}>{busy ? 'Verifying' : 'Verify and open my account'}</Button>
                <button type="button" className="link-btn" disabled={busy} onClick={resend}>Send a new code</button>
                <button type="button" className="link-btn" disabled={busy} onClick={useApp}>My number is not on WhatsApp, use the authenticator app</button>
                <button type="button" className="link-btn" disabled={busy} onClick={backToForm}>Change my details</button>
              </form>
            ) : (
              <form className="stack" onSubmit={submitCode} noValidate>
                <div className="card-title"><h1>Scan with Google Authenticator</h1><p>{verify.notice || 'The app proves your number. Nothing is sent.'}</p></div>
                <ol className="muted" style={{ paddingLeft: 18, margin: 0, fontSize: 14, display: 'grid', gap: 4 }}>
                  <li>Install Google Authenticator, Microsoft Authenticator or Authy.</li>
                  <li>Add an account and scan this QR code.</li>
                  <li>Type the 6 digit code the app shows.</li>
                </ol>
                <AuthenticatorQr uri={verify.setup.otpauth_uri} secret={verify.setup.secret} />
                <Field label="6 digit code from the app" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
                <Button type="submit" block disabled={busy || code.length !== 6}>{busy ? 'Verifying' : 'Verify and open my account'}</Button>
                <p className="muted" style={{ fontSize: 14 }}>Keep the app: it is also how you get back in if you forget your password.</p>
                <button type="button" className="link-btn" disabled={busy} onClick={backToForm}>Change my details</button>
              </form>
            )}

            {!verify ? (
              <p className="muted" style={{ textAlign: 'center', marginTop: 4 }}>
                Already registered? <Link to="/login-host" className="tap-link link-pad">Log in</Link>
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
