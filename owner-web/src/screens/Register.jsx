import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { confirmAuthenticator, googleVerify, registerOwner, setupAuthenticator, signupConfirm, signupSendCode, signupUseAuthenticator } from '../api/auth.js';
import { useAuth } from '../state/AuthContext.jsx';
import { PHONE_MESSAGE, normalizePhone, phoneHint } from '../lib/phone.js';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import AuthLayout from '../components/AuthLayout.jsx';
import BackupCodesModal from '../components/BackupCodesModal.jsx';
import AuthenticatorQr from '../components/AuthenticatorQr.jsx';
import GoogleButton, { useAuthConfig } from '../components/GoogleButton.jsx';

const EMPTY = { name: '', business_name: '', phone: '', city: '', expected_properties: '1', accept_terms: false, password: '', confirm: '' };

// Sign up. 1 Google account (mandatory)  2 your details and a password  3 prove the mobile number ONCE: a WhatsApp code, or, if the number is not on
// WhatsApp, the Google Authenticator app  4 signed in, and asked whether to turn on Google Authenticator now (it stays under Integrations if not).
export default function Register() {
  const { token, status, signIn } = useAuth();
  const navigate = useNavigate();
  const cfg = useAuthConfig();
  const [google, setGoogle] = useState(null); // { ticket, email }
  const [form, setForm] = useState(EMPTY);
  const [reg, setReg] = useState(null); // { setup_token }
  const [verify, setVerify] = useState(null); // { method: 'whatsapp_otp' | 'authenticator', setup? }
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Held until the person has finished the last steps: signing in first would leave this page.
  const [finished, setFinished] = useState(null);
  const [offer, setOffer] = useState(null); // null | 'ask' | { setup }
  const [codes, setCodes] = useState(null);

  if (token && status === 'authenticated' && !finished) return <Navigate to="/home" replace />;

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const phoneError = phoneHint(form.phone);
  const googleOn = Boolean(cfg.data && cfg.data.google && cfg.data.google.enabled);
  const step = finished ? 4 : verify ? 3 : google ? 2 : 1;

  async function onGoogle(credential) {
    setBusy(true); setError('');
    try { const r = await googleVerify(credential); setGoogle({ ticket: r.google_ticket, email: r.email }); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  async function startVerify(setupToken) {
    const r = await signupSendCode(setupToken);
    setVerify(r.method === 'authenticator' ? { method: 'authenticator', setup: r, notice: 'This number is not on WhatsApp, so we use the Google Authenticator app instead.' } : { method: 'whatsapp_otp' });
    setCode('');
  }

  async function submitForm(e) {
    e.preventDefault();
    const phone = normalizePhone(form.phone);
    if (!phone) { setError(PHONE_MESSAGE); return; }
    if (form.password.length < 8) { setError('Choose a password of at least 8 characters.'); return; }
    if (form.password !== form.confirm) { setError('The two passwords are not the same.'); return; }
    setBusy(true); setError('');
    try {
      const res = await registerOwner({
        google_ticket: google.ticket, password: form.password, name: form.name, business_name: form.business_name, phone, city: form.city,
        expected_properties: Number(form.expected_properties), accept_terms: form.accept_terms,
      });
      setReg(res);
      await startVerify(res.setup_token);
    } catch (err) {
      if (err.status === 409) setError(/Google/.test(err.message) ? 'This Google account already has an account. Please log in with Google.' : 'This mobile number is already registered. Please log in instead.');
      else if (err.status === 401 && /Google/.test(err.message)) { setGoogle(null); setError('Your Google sign in expired. Please sign in with Google again.'); }
      else if (err.status === 429) setError('Too many attempts. Please wait a few minutes and try again.');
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
      setFinished(res);
      signIn(res);
      if (Array.isArray(res.backup_codes) && res.backup_codes.length > 0) setCodes(res.backup_codes);
      else setOffer(res.next === 'offer_authenticator' ? 'ask' : null);
      if (!(Array.isArray(res.backup_codes) && res.backup_codes.length > 0) && res.next !== 'offer_authenticator') navigate('/home', { replace: true });
    } catch (err) {
      if (err.status === 401 && /expired|start again/.test(err.message)) { setVerify(null); setReg(null); setError('The setup expired. Please fill the form again.'); }
      else if (err.status === 429) setError('Too many wrong codes. Please wait a few minutes and try again.');
      else setError(err.status === 401 ? 'That code is not right. Please try again.' : err.message);
    } finally { setBusy(false); }
  }

  async function yesAuthenticator() {
    setBusy(true); setError('');
    try { setOffer({ setup: await setupAuthenticator() }); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  async function confirmApp(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try { const r = await confirmAuthenticator({ code }); setOffer(null); setCode(''); setCodes(r.backup_codes || []); } catch (err) { setError(err.status === 400 ? 'That code is not right. Check the app and try the new code.' : err.message); } finally { setBusy(false); }
  }

  return (
    <AuthLayout back={{ to: '/login-host', label: 'Back to log in' }} label="Create your account"
      extra={codes && codes.length > 0 ? (
        <BackupCodesModal codes={codes} doneLabel="Open my account" onDone={() => { setCodes(null); navigate('/home', { replace: true }); }} />
      ) : null}>
      <p className="muted" style={{ margin: 0, fontSize: 14 }} aria-label={`Step ${step} of 4`}>Step {step} of 4</p>
      {error ? <div className="inline-error" role="alert">{error}</div> : null}

      {step === 1 ? (
        <div className="stack">
          <div className="card-title"><h1>Sign in with Google</h1><p>Your Google account is how we know it is you. We use its email for your account.</p></div>
          {cfg.isPending ? <p className="muted">Checking sign in options</p> : googleOn ? (
            <GoogleButton text="signup_with" disabled={busy} onCredential={onGoogle} />
          ) : (
            <div className="inline-info" role="status">Sign up needs Google sign in, which is not switched on yet. Please try again soon, or write to support.</div>
          )}
          <p className="muted" style={{ textAlign: 'center' }}>Already registered? <Link to="/login-host" className="tap-link link-pad">Log in</Link></p>
        </div>
      ) : null}

      {step === 2 ? (
        <form className="stack" onSubmit={submitForm} noValidate>
          <div className="card-title"><h1>Your details</h1><p>Signed in with Google as {google.email}</p></div>
          <Field label="Your name" autoComplete="name" maxLength={100} value={form.name} onChange={set('name')} />
          <Field label="PG / property business name" maxLength={150} value={form.business_name} onChange={set('business_name')} />
          <Field label="Mobile number (we confirm it on WhatsApp)" error={phoneError}>
            {(p) => (
              <div className="phone-row">
                <div className="phone-prefix" aria-hidden="true">+91</div>
                <input {...p} className="input" type="tel" inputMode="numeric" autoComplete="tel-national" maxLength={10} placeholder="98765 43210"
                  value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value.replace(/\D/g, '') })} />
              </div>
            )}
          </Field>
          <Field label="City" autoComplete="address-level2" maxLength={100} value={form.city} onChange={set('city')} />
          <Field label="How many properties do you run?" inputMode="numeric" maxLength={5} value={form.expected_properties}
            onChange={(e) => setForm({ ...form, expected_properties: e.target.value.replace(/\D/g, '') })} />
          <Field label="Password (8 or more characters)" type="password" autoComplete="new-password" maxLength={72} value={form.password} onChange={set('password')} />
          <Field label="Confirm password" type="password" autoComplete="new-password" maxLength={72} value={form.confirm} onChange={set('confirm')} />
          <label className="imp-check">
            <input type="checkbox" checked={form.accept_terms} onChange={(e) => setForm({ ...form, accept_terms: e.target.checked })} />
            <span>I agree to the <a href="https://crawlup.in/terms" target="_blank" rel="noopener noreferrer">Terms</a> and <a href="https://crawlup.in/privacy-policy" target="_blank" rel="noopener noreferrer">Privacy Policy</a></span>
          </label>
          <Button type="submit" block disabled={busy || !form.accept_terms || !form.name || !form.business_name || !form.city || form.phone.length !== 10 || form.password.length < 8 || form.password !== form.confirm}>
            {busy ? 'Please wait' : 'Continue'}{busy ? null : <Icon name="arrowRight" size={20} />}
          </Button>
        </form>
      ) : null}

      {step === 3 && verify.method === 'whatsapp_otp' ? (
        <form className="stack" onSubmit={submitCode} noValidate>
          <div className="card-title"><h1>Check WhatsApp</h1><p>We sent a 6 digit code to +91 {form.phone}. It is the only message we send for sign up.</p></div>
          <Field label="6 digit code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          <Button type="submit" block disabled={busy || code.length !== 6}>{busy ? 'Verifying' : 'Verify and continue'}</Button>
          <button type="button" className="link-btn" disabled={busy} onClick={resend}>Send a new code</button>
          <button type="button" className="link-btn" disabled={busy} onClick={useApp}>My number is not on WhatsApp, use the authenticator app</button>
        </form>
      ) : null}

      {step === 3 && verify.method === 'authenticator' ? (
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
        </form>
      ) : null}

      {step === 4 && offer === 'ask' ? (
        <div className="stack">
          <div className="card-title"><h1>Set up Google Authenticator now?</h1><p>An extra code at log in keeps your account safer. You can also do it later under Integrations.</p></div>
          <Button block disabled={busy} onClick={yesAuthenticator}>{busy ? 'Please wait' : 'Yes, set it up'}</Button>
          <Button block variant="ghost" disabled={busy} onClick={() => navigate('/home', { replace: true })}>Not now</Button>
        </div>
      ) : null}

      {step === 4 && offer && offer !== 'ask' ? (
        <form className="stack" onSubmit={confirmApp} noValidate>
          <div className="card-title"><h1>Scan to turn it on</h1><p>Scan with Google Authenticator, then type the code it shows.</p></div>
          <AuthenticatorQr uri={offer.setup.otpauth_uri} secret={offer.setup.secret} />
          <Field label="6 digit code from the app" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          <Button type="submit" block disabled={busy || code.length !== 6}>{busy ? 'Checking' : 'Turn on'}</Button>
          <button type="button" className="link-btn" onClick={() => navigate('/home', { replace: true })}>Skip for now</button>
        </form>
      ) : null}
    </AuthLayout>
  );
}
